import { writeFile } from 'node:fs/promises';
import { app as electronApp, dialog, ipcMain, shell } from 'electron';
import {
  assertValidGcsBucketName,
  classifyGcsFolder,
  createGcsStorage,
  dimensionsConfigToYaml,
  logger,
  isStringRecord,
  HOSTED_EXPORTS_TEMPLATE_BASE_URL,
  hostedTemplateUrlForBuild,
  parseBackfillRequest,
  parseExportsStackDefaults,
  renderExportsStackYaml,
} from '@costgoblin/core';
import type { BackfillCaseResult, ExportConfigBundleResult, FocusFolderCheck, GcpIdentityResult, GcpProject, GcsBrowseResult, GcsDownloadCheckResult } from '@costgoblin/core';
import { loadSharedConfigFiles } from '@smithy/shared-ini-file-loader';
import { awsProfileNames } from '../aws-profiles.js';
import { upsertWizardProvider } from '../config-upsert.js';
import { buildConfigTemplate, buildDimensionsTemplate, PROVIDER_ABSENT_DIMENSIONS } from '../config-templates.js';
import { desktopSourceNamed } from '../sources/registry.js';
import { runGcloudCapture } from '../gcloud-capture.js';
import { createGcpIdentityResolver, defaultIdentityDeps, gcpIdentitiesFor } from '../gcp-identity.js';
import type { GcpIdentityResolver } from '../gcp-identity.js';
import { parseDimensionsSavePayload } from './dimensions-payload.js';
import { collectGcsPrefixes, gcloudProjectsOutcome, gcsNextPageToken, listGcsBucketsAs, parseWizardReader, verifyGcsDownloadAs, wizardGcsErrorMessage, wizardWriteReader } from '../setup-gcp.js';
import { browseS3, listS3Buckets, testS3Connection } from '../setup-s3.js';
import { focusFolderReadOptions } from '../focus-folder-store.js';
import { checkFocusFolder } from '../setup-focus.js';
import { confirmAndFileBackfillCase } from '../aws-support.js';
import type { ConfirmFiling } from '../aws-support.js';
import type { AppContext } from './context.js';
import { DEFAULT_BUILT_INS } from './dimensions-merge.js';
import { replaceFile } from '../atomic-file.js';
import { errnoCode, isEnoent } from '../fs-errors.js';

/** Ceiling on `gcloud projects list`. The CLI can sit on a re-auth prompt it
 *  will never receive input for (stdin is ignored here), and an unbounded wait
 *  leaves the wizard's spinner running forever with no way back. */
const GCLOUD_PROJECTS_TIMEOUT_MS = 20_000;

/** Page size for a browse listing. `maxResults` bounds `items[] + prefixes[]`
 *  COMBINED in the GCS JSON API, so a folder that also holds loose objects can
 *  spend a whole page on them and return no folders at all — which is why the
 *  browse paginates rather than taking a single page. */
const GCS_BROWSE_PAGE_SIZE = 200;

/** Hard cap on pages walked per browse, so a bucket with a pathological number
 *  of children cannot hang the wizard. Hitting it sets `truncated`. */
const GCS_BROWSE_MAX_PAGES = 12;

/** Normalize a browsed prefix to the form the GCS delimiter listing needs:
 *  either empty (bucket root) or ending in the delimiter, so child names
 *  slice off cleanly. */
function normalizeGcsPrefix(prefix: string): string {
  if (prefix.length === 0) return '';
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

/** A built-in's default description, so the wizard words a dimension the way
 *  the load-time defaults do (a stored copy of an old one is rewritten there). */
function defaultDescription(name: string): { description?: string } {
  const description = DEFAULT_BUILT_INS.find(d => d.name === name)?.description;
  return description === undefined ? {} : { description };
}

/** One-shot CLI flag the setup wizard's relaunch adds (see update.ts) so the
 *  next launch knows to resume on the data-sync screen rather than the dashboard.
 *  It lives only for that process; a normal restart never carries it. */
export const POST_SETUP_FLAG = '--post-setup';

// Consumed on the FIRST setup:status of the process so an in-process renderer
// reload (e.g. config import calls location.reload) can't re-fire the redirect —
// the CLI flag stays in argv for the whole session, so argv alone isn't one-shot.
let postSetupConsumed = false;

/** The wizard's tag choices reduced to the fields it collects, for the
 *  dimensions validator. Anything that is not an array of objects passes
 *  through untouched, so the validator rejects it with its own message. */
function wizardTagsPayload(tags: unknown): unknown {
  if (tags === undefined) return [];
  if (!Array.isArray(tags)) return tags;
  return Array.from(tags, (t: unknown) => {
    if (!isStringRecord(t)) return t;
    const concept = t['concept'];
    return { tagName: t['tagName'], label: t['label'], ...(concept === undefined ? {} : { concept }) };
  });
}

export function registerSetupHandlers(app: AppContext): void {
  const { ctx, invalidateConfig, invalidateDimensions } = app;

  ipcMain.handle('setup:status', async (): Promise<{ configured: boolean; postSetup: boolean }> => {
    const fs = await import('node:fs/promises');
    const postSetup = !postSetupConsumed && process.argv.includes(POST_SETUP_FLAG);
    if (postSetup) postSetupConsumed = true;
    try {
      await fs.access(ctx.configPath);
      return { configured: true, postSetup };
    } catch {
      return { configured: false, postSetup };
    }
  });

  ipcMain.handle('setup:test-connection', (_event, params: { profile: string; bucket: string }) => testS3Connection(params));

  // The SDK's own loader, never a hand read of ~/.aws: see awsProfileNames.
  // ignoreCache because the loader memoises each file for the process
  // lifetime and a profile added since the last listing must show up. It
  // resolves to empty maps for a missing or unreadable file, never rejects.
  ipcMain.handle('setup:list-profiles', async (): Promise<string[]> =>
    awsProfileNames(await loadSharedConfigFiles({ ignoreCache: true })));

  ipcMain.handle('setup:list-buckets', (_event, profile: string) => listS3Buckets(profile));

  ipcMain.handle('setup:browse-s3', (_event, params: { profile: string; bucket: string; prefix: string }) => browseS3(params));

  // The one-click AWS setup's template (docs/aws-one-click-setup-design.md),
  // saved for the user to upload in CloudFormation. The answers are parsed:
  // they arrive from the renderer and end up in a template run in their account.
  ipcMain.handle('setup:save-exports-template', async (_event, payload: unknown): Promise<ExportConfigBundleResult> => {
    const defaults = parseExportsStackDefaults(payload);
    if (defaults === null) return { status: 'error', message: 'Invalid template settings.' };
    try {
      const result = await dialog.showSaveDialog({
        title: 'Save the CloudFormation template',
        defaultPath: 'costgoblin-exports.yaml',
        filters: [{ name: 'CloudFormation template', extensions: ['yaml', 'yml'] }],
      });
      if (result.canceled || result.filePath.length === 0) return { status: 'canceled' };
      await writeFile(result.filePath, renderExportsStackYaml(defaults), 'utf-8');
      logger.info('Saved the billing exports CloudFormation template', { path: result.filePath });
      return { status: 'saved', path: result.filePath };
    } catch (err: unknown) {
      return { status: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('setup:hosted-exports-template-url', (): string | null =>
    hostedTemplateUrlForBuild(HOSTED_EXPORTS_TEMPLATE_BASE_URL, { packaged: electronApp.isPackaged, version: electronApp.getVersion() }));

  // Files a case in the user's AWS account: the renderer only names the
  // profile and the exports; the case's text is built here (backfillCase),
  // and a native dialog shows it for the user to confirm before anything goes.
  const confirmFiling: ConfirmFiling = async ({ profile, caseText }) => {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['File the case', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: 'File an AWS support case',
      message: 'File this support case in your AWS account?',
      detail: `CostGoblin files it with the "${profile}" profile, which needs support:CreateCase in the account that owns `
        + `the exports. Filing through the API needs a Business, Enterprise On-Ramp or Enterprise support plan.\n\n${caseText}`,
    });
    return response === 0;
  };
  ipcMain.handle('setup:file-backfill-case', async (_event, payload: unknown): Promise<BackfillCaseResult> => {
    const request = parseBackfillRequest(payload);
    if (request === null) return { status: 'error', message: 'Invalid backfill request.' };
    const result = await confirmAndFileBackfillCase(request, confirmFiling);
    logger.info('Backfill support case', { status: result.status, profile: request.profile });
    return result;
  });

  // ---- GCP: the browse-and-pick counterpart of the three S3 handlers above.
  //
  // The asymmetry that remains is the project step. S3's ListBuckets is a
  // parameter-less, account-wide call; `storage.getBuckets()` is scoped to a
  // project, and Application Default Credentials frequently carry none (hence
  // the `Unable to detect a Project Id` case in `isGcpCredentialError`). The
  // list comes from the gcloud CLI rather than the Resource Manager API
  // because the CLI is already a hard requirement of the GCP download path,
  // so it costs no new dependency and no extra API to enable.

  ipcMain.handle('setup:list-gcp-projects', async (): Promise<{ projects: readonly GcpProject[]; error?: string | undefined }> => {
    // Shared capture helper: trusted binary, gcloudSpawnShape, trusted-first
    // child PATH, stdin ignored so a re-auth prompt fails on the timeout.
    const result = await runGcloudCapture(['projects', 'list', '--format=json'], GCLOUD_PROJECTS_TIMEOUT_MS);
    const outcome = gcloudProjectsOutcome(result);
    if (result.kind === 'exited' && outcome.error !== undefined) {
      logger.info('setup:list-gcp-projects failed', { error: outcome.error });
    }
    return outcome;
  });

  // Read-only: who the listing SDK and the gcloud CLI run as, for the
  // "Signed in as" panel. Lives with the wizard's GCP handlers because the
  // wizard is its first caller; Data Management passes a provider name so
  // that provider's `impersonateServiceAccount` / `keyFile` apply. One
  // resolver for the process, created on first use, so the panels Data
  // Management mounts together share a single gcloud read.
  let identityResolver: GcpIdentityResolver | null = null;
  ipcMain.handle('data:gcp-identities', (_event, rawProvider: unknown): Promise<GcpIdentityResult> => gcpIdentitiesFor(
    rawProvider,
    () => app.getConfig().catch(() => null),
    () => (identityResolver ??= createGcpIdentityResolver(defaultIdentityDeps())),
  ));

  // Both GCS handlers build their client through `createGcsStorage` — the
  // sync's own constructor — so the wizard browses as exactly the identity the
  // provider will sync as: the user's ADC login, or the reader it names.
  ipcMain.handle('setup:list-gcs-buckets', (_event, projectId: string, rawReader?: unknown) =>
    listGcsBucketsAs(projectId, rawReader, createGcsStorage));

  ipcMain.handle('setup:browse-gcs', async (_event, params: { projectId: string; bucket: string; prefix: string; impersonateServiceAccount?: unknown }): Promise<GcsBrowseResult> => {
    const prefix = normalizeGcsPrefix(params.prefix);
    const parsed = parseWizardReader(params.impersonateServiceAccount);
    if (!parsed.ok) return { prefixes: [], folder: { kind: 'unknown' }, hasParquet: false, truncated: false, error: parsed.error };
    try {
      // Before storage.bucket(): the SDK puts the name in its request URL
      // unencoded. Thrown inside the try so the wizard shows it inline.
      assertValidGcsBucketName(params.bucket);
      const storage = await createGcsStorage({ projectId: params.projectId, impersonateServiceAccount: parsed.reader });
      const bucket = storage.bucket(params.bucket);

      // PAGINATED, because `maxResults` bounds `items[] + prefixes[]`
      // COMBINED. A single 200-entry page of a bucket that also holds loose
      // objects at this level can be all objects and no folders, which
      // rendered as "No subfolders found" for a bucket that plainly contains
      // the export. The walk/dedupe/cap live in `collectGcsPrefixes` (tested);
      // this callback is just the SDK-specific page fetch.
      const { prefixes, truncated } = await collectGcsPrefixes(prefix, GCS_BROWSE_MAX_PAGES, async (pageToken) => {
        // The common prefixes live only on the raw `apiResponse` — the SDK
        // types it `unknown`, so `extractGcsPrefixNames` guards every step.
        const [, nextQuery, apiResponse] = await bucket.getFiles({
          prefix,
          delimiter: '/',
          maxResults: GCS_BROWSE_PAGE_SIZE,
          autoPaginate: false,
          ...(pageToken === undefined ? {} : { pageToken }),
        });
        return { apiResponse, nextPageToken: gcsNextPageToken(nextQuery) };
      });

      const folder = classifyGcsFolder(prefixes);

      // Stand-in for the AWS side's manifest read: confirm a period partition
      // actually holds shards, so the wizard can't hand the sync a partition
      // the exporter created and never filled.
      //
      // The NEWEST period, not the oldest: `classifyGcsFolder` sorts ascending,
      // and the oldest partition is the one a lifecycle rule or the exporter
      // README's documented `gcloud storage rm --recursive` cleanup will have
      // emptied, leaving a folder placeholder. Probing it reported a healthy,
      // actively-running export as empty and hard-disabled the button.
      let hasParquet = false;
      if (folder.kind === 'export') {
        const newestPeriod = folder.periods[folder.periods.length - 1];
        if (newestPeriod !== undefined) {
          try {
            const [periodFiles] = await bucket.getFiles({
              // Well above a page of `_SUCCESS` / `.tmp…` / placeholder
              // objects, all of which sort BEFORE `shard-` lexicographically
              // and used to crowd `.parquet` out of a 10-key sample.
              prefix: `${prefix}billing_period=${newestPeriod}/`,
              maxResults: 200,
              autoPaginate: false,
            });
            hasParquet = periodFiles.some(f => f.name.endsWith('.parquet'));
          } catch {
            // Inner catch, mirroring `setup:browse-s3`'s manifest read: a probe
            // that fails (transient 5xx, or an IAM condition that grants the
            // tier prefix but not the period prefix) must degrade the shard
            // check, NOT discard a folder listing we already have.
            hasParquet = false;
          }
        }
      }

      return { prefixes, folder, hasParquet, truncated };
    } catch (err: unknown) {
      const message = wizardGcsErrorMessage(err, parsed.reader);
      logger.info('setup:browse-gcs failed', { error: message });
      // As in `setup:browse-s3`, the message is carried back rather than
      // swallowed into an empty listing: a GCP browse fails mostly on
      // credentials, and the wizard turns that into an inline sign-in button.
      return { prefixes: [], folder: { kind: 'unknown' }, hasParquet: false, truncated: false, error: message };
    }
  });

  // The other half of "browse as the identity the sync uses": listing and
  // browsing above run through the Storage SDK, but the provider's downloads
  // run through `gcloud storage rsync` as gcloud's own active account. A
  // folder the wizard browsed can still refuse the download (403 on
  // storage.objects.get), so the Confirm step asks gcloud itself — through
  // the rsync's binary resolution, spawn shape and child PATH — before saving.
  ipcMain.handle('setup:verify-gcs-download', (_event, rawParams: unknown): Promise<GcsDownloadCheckResult> =>
    verifyGcsDownloadAs(rawParams, {
      run: runGcloudCapture,
      keyFileOf: async (name) => {
        const config = await app.getConfig().catch(() => null);
        const provider = config?.providers.find(p => String(p.name) === name);
        return provider?.type === 'gcp' ? provider.keyFile : undefined;
      },
    }));

  // A `focus` provider reads a folder on this computer. The picker is the
  // system's own, so the path it returns is one the user chose; a typed path
  // goes through the same check before anything is saved.
  ipcMain.handle('setup:pick-focus-folder', async (): Promise<string | null> => {
    const result = await dialog.showOpenDialog({
      title: 'Choose the folder holding your FOCUS files',
      properties: ['openDirectory'],
    });
    const folder = result.filePaths[0];
    return result.canceled || folder === undefined ? null : folder;
  });

  ipcMain.handle('setup:check-focus-folder', (_event, rawFolder: unknown): Promise<FocusFolderCheck> =>
    checkFocusFolder(rawFolder, focusFolderReadOptions(ctx.db)));

  ipcMain.handle('setup:write-config', async (_event, wizardConfig: {
    providerName: string;
    type?: 'aws' | 'gcp' | 'focus' | undefined;
    profile: string;
    keyFile?: string | undefined;
    impersonateServiceAccount?: unknown;
    dailyBucket: string;
    retentionDays?: number | undefined;
    hourlyRetentionDays?: number | undefined;
    costOptRetentionDays?: number | undefined;
    hourlyBucket?: string | undefined;
    costOptBucket?: string | undefined;
    tags?: unknown;
  }): Promise<void> => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const { stringify, parse: parseYaml } = await import('yaml');

    // The payload arrives over IPC: a type no source defines is refused
    // before anything is written.
    const source = desktopSourceNamed(wizardConfig.type ?? 'aws');
    if (source === undefined) throw new Error(`Unknown provider type "${String(wizardConfig.type)}"`);
    const builtInDimensions = [
      {
        name: 'account',
        // A GCP sub-account is a project, as in the scaffolded template.
        label: source.accountLabel,
        field: 'account_id',
        displayField: 'account_name',
        ...defaultDescription('account'),
        useOrgAccounts: true,
      },
      { name: 'region', label: 'Region', field: 'region', ...defaultDescription('region') },
      { name: 'service', label: 'Service', field: 'service', ...defaultDescription('service') },
      { name: 'service_category', label: 'Service Category', field: 'service_category', ...defaultDescription('service_category') },
      { name: 'charge_category', label: 'Charge Category', field: 'charge_category', ...defaultDescription('charge_category') },
      { name: 'sku_meter', label: 'SKU Meter', field: 'sku_meter', ...defaultDescription('sku_meter') },
      { name: 'operation', label: 'Operation', field: 'operation', ...defaultDescription('operation'), enabled: false },
    ];

    // GCP's FOCUS export has no ServiceCategory, and the canonicalizer
    // NULL-fills x_Operation and fills SkuMeter with opaque SKU ids — so
    // scaffolding them for a gcp provider produces dimensions with nothing to
    // group by. `buildDimensionsTemplate('gcp')` already drops them, and the
    // default-dimension merge (dimensions-merge.ts) drops them on load; all
    // three read the same PROVIDER_ABSENT_DIMENSIONS map so the routes cannot
    // disagree.
    const absentDims = PROVIDER_ABSENT_DIMENSIONS[source.type];
    // `tags` comes from the renderer: validated with the built-ins before
    // either file is written, like every other dimensions config about to be
    // persisted, so an entry the next load would reject (a quote or NUL in a
    // tagName, a missing label) fails the save instead of replacing a working
    // dimensions.yaml with one that makes the app unloadable.
    const dimensions = parseDimensionsSavePayload({
      builtIn: builtInDimensions.filter(d => !absentDims.has(d.name)),
      tags: wizardTagsPayload(wizardConfig.tags),
    });

    const configDir = path.dirname(ctx.configPath);
    await fs.mkdir(configDir, { recursive: true });

    // Only a missing file is no config yet. One that is there but can't be
    // read (EACCES) rejects the save: the rename below needs no access to the
    // file it replaces, so taking it for empty would replace it with this
    // provider alone and drop every other provider and key it holds.
    const raw = await fs.readFile(ctx.configPath, 'utf-8').catch((err: unknown) => {
      if (isEnoent(err)) return null;
      throw err;
    });
    let existing: Readonly<Record<string, unknown>> = {};
    try {
      const parsed: unknown = raw === null ? null : parseYaml(raw);
      if (isStringRecord(parsed)) {
        existing = parsed;
      }
    } catch {
      // not YAML: the wizard starts the file over
    }

    // UPSERT by provider name: replace the matching entry in place, add it to
    // a config that lists none, refuse a second source (a workspace holds
    // one); other providers and unknown top-level keys are preserved verbatim.
    // Throws ProviderNameError (friendly message, surfaced to the wizard) on
    // an invalid name.
    const impersonateServiceAccount = wizardWriteReader(wizardConfig.impersonateServiceAccount);
    const costgoblinYaml = upsertWizardProvider(existing, { ...wizardConfig, impersonateServiceAccount });

    await replaceFile(ctx.configPath, stringify(costgoblinYaml), { inPlaceFallback: false });
    // Right away, so a failed dimensions.yaml write below doesn't leave the
    // app serving the old providers from its cache.
    invalidateConfig();

    // Only (re)write dimensions.yaml when the wizard actually collected tag
    // choices or no file exists yet (true first run). A re-run that skipped
    // the tag step (per-tier Configure) must not wipe the
    // user's curated dimensions with the defaults.
    const dimensionsExist = await fs.access(ctx.dimensionsPath).then(() => true, () => false);
    if (!dimensionsExist || wizardConfig.tags !== undefined) {
      await replaceFile(ctx.dimensionsPath, stringify(dimensionsConfigToYaml(dimensions)), { inPlaceFallback: false });
    }

    invalidateDimensions();
    logger.info('Setup wizard wrote config files');
  });

  ipcMain.handle('setup:scaffold-config', async (_event, providerType: unknown): Promise<void> => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const configDir = path.dirname(ctx.configPath);
    await fs.mkdir(configDir, { recursive: true });

    // Anything other than the explicit 'gcp' string keeps the historical AWS
    // template — the argument arrives over IPC and pre-#517 callers send none.
    const templateType = providerType === 'gcp' ? 'gcp' : 'aws';
    const configTemplate = buildConfigTemplate(templateType);
    const dimensionsTemplate = buildDimensionsTemplate(templateType);

    // Each template only where no file is: 'wx' fails on one that exists,
    // which is then kept as it is.
    const writeIfAbsent = (filePath: string, contents: string): Promise<void> =>
      fs.writeFile(filePath, contents, { encoding: 'utf-8', flag: 'wx' }).catch((err: unknown) => {
        if (errnoCode(err) !== 'EEXIST') throw err;
      });
    await writeIfAbsent(ctx.configPath, configTemplate);
    await writeIfAbsent(ctx.dimensionsPath, dimensionsTemplate);

    await shell.openPath(configDir);
    logger.info('Scaffolded template config files');
  });
}
