import type { GcpSplitAccounts, GcsDownloadCheckResult, ProviderConfig } from '@costgoblin/core/browser';
import { DEFAULT_READER_ACCOUNT_ID, DEFAULT_RETENTION_DAYS, exportsStackPath, isGcpImpersonationError, isValidWorkspaceName, resolveReaderInput } from '@costgoblin/core/browser';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCostApi } from '../hooks/use-cost-api.js';
import { sharedBucketRoot } from '../lib/bucket-paths.js';
import { cn } from '../lib/utils.js';
import { Card, CardContent } from '../components/ui/card.js';
import { Button } from '../components/ui/button.js';
import { ImportConfigDialog } from '../components/config-sharing.js';
import { GcpIdentityPanel } from '../components/gcp-identity-panel.js';
import { AzureMark, FocusFolderStep } from './setup-focus-folder.js';
import type { FocusVendor } from './setup-focus-folder.js';
import { firstFreeProviderName, providerNameError } from './setup-provider-name.js';
import { SOURCE_LABELS, CARD_LABEL, GRID_LABEL } from './setup-wizard-shared.js';
import type { DataSource, GcpSource, GcpProjectChoice, BackfillFilingState, TemplateSaveState, WizardStep } from './setup-wizard-shared.js';
import { AwsMark, BeaconStep, ProfileStep, BucketStep, backfillTiers, proposedBucketName, CreateExportsStep, BrowseStep } from './setup-aws.js';
import type { CreateExportsAnswers } from './setup-aws.js';
import { GcpMark, GcpIntroStep, GcpProjectStep, GcpBucketStep, GcpBrowseStep, gcpDownloadIdentity, GcpAccessCard } from './setup-gcp.js';
import type { DownloadCheck } from './setup-gcp.js';

/** One retention window per tier. Each tier needs its own: a year of daily is
 *  small, a year of hourly is ~24x that, so a single shared picker either
 *  over-keeps hourly or under-keeps daily. */
const RETENTION_OPTIONS: Readonly<Record<DataSource, readonly { days: number; label: string }[]>> = {
  daily: [
    { days: 90, label: '3 months' },
    { days: 180, label: '6 months' },
    { days: 365, label: '12 months' },
    { days: 730, label: '2 years' },
  ],
  hourly: [
    { days: 7, label: '7 days' },
    { days: 14, label: '14 days' },
    { days: 30, label: '30 days' },
    { days: 90, label: '90 days' },
  ],
  costOptimization: [
    { days: 30, label: '30 days' },
    { days: 90, label: '90 days' },
    { days: 180, label: '6 months' },
  ],
};

/** No tier collected yet. Shared safely: every writer spreads a copy first. */
const EMPTY_PATHS: { readonly daily: string; readonly hourly: string; readonly costOpt: string } = { daily: '', hourly: '', costOpt: '' };

/** The steps that touch Google credentials, where the "Signed in as" panel
 *  shows. */
function isGcpStep(wizard: WizardStep): boolean {
  return wizard.step === 'gcp' || wizard.step === 'gcp-project' || wizard.step === 'gcp-bucket' || wizard.step === 'gcp-browse';
}

export interface SetupWizardProps {
  /** Called when setup finishes. Carries the workspace name the user chose on
   *  the Welcome step when it differs from the initial one (first run only). */
  onComplete: (result?: { workspaceName?: string }) => void;
  source?: DataSource | undefined;
  profile?: string | undefined;
  /** The provider being reconfigured (source mode). writeConfig is an UPSERT
   *  by name, so per-tier Configure must target the provider it came from —
   *  the name renders read-only. Omitted in source mode, the first
   *  configured provider is targeted. */
  providerName?: string | undefined;
  /** Source mode for a GCP provider: the bucket holding its exports and the
   *  folder to open (the daily export's parent, where the exporter writes
   *  `hourly/` beside `daily/`). The GCP config records no project and
   *  browsing a bucket needs none, so the wizard opens straight in it —
   *  the same per-tier Configure the AWS tiers get. `profile` is not used. */
  /** `impersonateServiceAccount`: the provider's reader, so a per-tier
   *  Configure browses — and keeps writing — the identity the sync uses. */
  gcpSource?: { readonly bucket: string; readonly prefix: string; readonly impersonateServiceAccount?: string | undefined } | undefined;
  /** Source mode for a `focus` provider: the folder it reads. The wizard
   *  opens on the folder step, where it can be changed. */
  focusSource?: { readonly folder: string } | undefined;
  /** 'add' opens the wizard to create an ADDITIONAL provider: the name field
   *  starts empty, is required, and must not collide with an existing
   *  provider (the upsert would silently overwrite it). Default: first-run
   *  behavior (name prefilled with 'aws-main', editable). */
  mode?: 'add' | undefined;
  /** Rendered inside a modal over the app (Data Management's Add provider and
   *  per-tier Configure) rather than as the standalone onboarding screen: no
   *  full-window backdrop and no window drag region — the modal dims the page
   *  and scrolls a tall card, and a drag region inside it would swallow the
   *  clicks meant for its controls. Opt-out, so a new standalone host keeps
   *  the onboarding drag region (#317) by default. */
  hosted?: boolean | undefined;
  /** Present only on the true first run of a fresh install: shows the naming
   *  step first (prefilled with the current name) before the get-started hub. */
  workspaceNaming?: { initialName: string } | undefined;
  /** Active workspace name shown on the get-started hub when the workspace was
   *  already named before this boot (e.g. created via Settings → New workspace).
   *  Ignored when `workspaceNaming` is present — the typed name shows instead. */
  workspaceLabel?: string | undefined;
  /** Other configured workspaces the user can jump back into instead of
   *  setting this one up (switch & restart). */
  otherWorkspaces?: readonly string[] | undefined;
}

interface WelcomeNaming {
  readonly value: string;
  readonly onChange: (value: string) => void;
}

interface JumpBackProps {
  readonly names: readonly string[];
  readonly onSwitch: (name: string) => void;
  readonly switchingTo: string | null;
  readonly error: string;
}

/** "Jump back into an existing workspace" section — an escape hatch out of the
 *  wizard when this boot landed in an unconfigured workspace but configured
 *  ones exist. Switching restarts the app. */
function JumpBackList({ jumpBack }: Readonly<{ jumpBack: JumpBackProps | undefined }>) {
  if (jumpBack === undefined || jumpBack.names.length === 0) return null;
  return (
    <div className="flex w-full max-w-xs flex-col gap-2">
      <div className="flex items-center gap-3 text-xs text-text-muted">
        <span className="h-px flex-1 bg-border" />
        <span>or</span>
        <span className="h-px flex-1 bg-border" />
      </div>
      <p className="text-text-muted text-xs">Jump back into an existing workspace:</p>
      <div className="flex flex-wrap justify-center gap-2">
        {jumpBack.names.map((name) => (
          <Button
            key={name}
            variant="outline"
            size="sm"
            disabled={jumpBack.switchingTo !== null}
            onClick={() => { jumpBack.onSwitch(name); }}
          >
            {jumpBack.switchingTo === name ? 'Switching…' : name}
          </Button>
        ))}
      </div>
      {jumpBack.error !== '' && <p className="text-xs text-negative">{jumpBack.error}</p>}
    </div>
  );
}

/** Step 1 (first run only): name the workspace before choosing a path. */
function WelcomeStep({ onNext, naming, jumpBack }: Readonly<{ onNext: () => void; naming: WelcomeNaming; jumpBack: JumpBackProps | undefined }>) {
  const nameInvalid = !isValidWorkspaceName(naming.value);
  return (
    <div className="flex flex-col items-center gap-6 text-center">
      <div className="flex flex-col items-center gap-2">
        <span className="text-4xl font-bold text-accent tracking-wider">CostGoblin</span>
        <p className="text-text-secondary text-lg">Cloud cost visibility for your team</p>
      </div>
      <p className="text-text-muted text-sm max-w-md">
        Your costs live in a workspace — config, data, and preferences bundled together. Give this one a name to get going.
      </p>
      <div className="flex w-full max-w-xs flex-col gap-1 text-left">
        <label htmlFor="workspace-name" className="text-xs font-medium text-text-secondary">Workspace name</label>
        <input
          id="workspace-name"
          value={naming.value}
          onChange={(e) => { naming.onChange(e.target.value); }}
          spellCheck={false}
          className="rounded-md border border-border bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
        {nameInvalid ? (
          <p className="text-xs text-negative">Use letters, digits, - or _, starting with a letter or digit (64 characters max).</p>
        ) : (
          <p className="text-xs text-text-muted">Keep &quot;default&quot;, or name it after a client or environment — more workspaces can be added later.</p>
        )}
      </div>
      <div className="flex w-full max-w-xs flex-col gap-3">
        <Button
          onClick={onNext}
          disabled={nameInvalid}
          className="bg-accent hover:bg-accent-hover text-white"
        >
          Continue
        </Button>
      </div>
      <JumpBackList jumpBack={jumpBack} />
    </div>
  );
}

/** One cloud in the provider row. Disabled tiles stay visible on purpose —
 *  "Azure is coming" is information; a missing tile just looks like a product
 *  that never considered it. */
function ProviderTile({ label, note, mark, onClick, disabled }: Readonly<{
  label: string;
  note: string;
  mark: React.JSX.Element;
  onClick?: (() => void) | undefined;
  disabled?: boolean | undefined;
}>) {
  const isDisabled = disabled === true;
  return (
    <button
      type="button"
      onClick={isDisabled ? undefined : onClick}
      disabled={isDisabled}
      aria-label={`Set up from ${label}`}
      className={[
        'flex flex-1 flex-col items-center gap-2 rounded-lg border px-3 py-4 transition-colors',
        isDisabled
          ? 'cursor-not-allowed border-border/60 opacity-40'
          : 'border-border hover:border-accent hover:bg-bg-secondary cursor-pointer',
      ].join(' ')}
    >
      {mark}
      <span className="text-sm font-medium text-text-primary">{label}</span>
      <span className="text-[11px] leading-tight text-text-muted">{note}</span>
    </button>
  );
}

/** Step 2 — the get-started hub: pick a cloud, or import a teammate's bundle. */
function StartStep({ workspaceLabel, onSetup, onGcp, onFocus, onImport, onBack, jumpBack }: Readonly<{
  workspaceLabel: string | undefined;
  onSetup: () => void;
  onGcp: () => void;
  onFocus: (vendor: FocusVendor) => void;
  onImport: () => void;
  onBack?: (() => void) | undefined;
  jumpBack: JumpBackProps | undefined;
}>) {
  return (
    <div className="flex flex-col items-center gap-6 text-center">
      <div className="flex flex-col items-center gap-2">
        <span className="text-4xl font-bold text-accent tracking-wider">CostGoblin</span>
        {workspaceLabel !== undefined && (
          <p className="text-text-secondary text-sm">
            Workspace: <span className="font-medium text-text-primary">{workspaceLabel}</span>
          </p>
        )}
      </div>
      <p className="text-text-secondary text-lg">Which cloud are you billing on?</p>
      <div className="flex w-full max-w-md gap-3">
        <ProviderTile
          label="AWS"
          note="FOCUS 1.2 Data Export in S3"
          mark={<AwsMark />}
          onClick={onSetup}
        />
        <ProviderTile
          label="Google Cloud"
          note="FOCUS BigQuery export via GCS"
          mark={<GcpMark />}
          onClick={onGcp}
        />
        <ProviderTile
          label="Azure"
          note="Downloaded FOCUS export"
          mark={<AzureMark />}
          onClick={() => { onFocus('azure'); }}
        />
      </div>
      <p className="text-text-muted text-xs">
        {'Another vendor? '}
        <button
          type="button"
          onClick={() => { onFocus('other'); }}
          className="text-accent underline underline-offset-2 hover:text-accent-hover"
        >
          Open a folder of FOCUS 1.2 files
        </button>
      </p>
      <div className="flex w-full max-w-xs flex-col gap-2">
        <Button variant="outline" onClick={onImport}>
          Import from a teammate
        </Button>
        <p className="text-text-muted text-xs">
          Pull config and data from a teammate — a bundle file, from S3, or straight over your network. No cloud access needed.
        </p>
      </div>
      <JumpBackList jumpBack={jumpBack} />
      <p className="text-text-muted text-xs">
        {"Don't have an export yet? Create a FOCUS 1.2 Data Export in "}
        <a
          href="https://us-east-1.console.aws.amazon.com/costmanagement/home#/bcm-data-exports"
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent underline underline-offset-2 hover:text-accent-hover"
        >
          Billing and Cost Management &rarr; Data Exports
        </a>
      </p>
      {onBack !== undefined && (
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">
          ← Change workspace name
        </button>
      )}
    </div>
  );
}

function defaultProviderName(cloud: 'aws' | 'gcp'): string {
  return cloud === 'gcp' ? 'gcp-main' : 'aws-main';
}

/** The cloud's default name, numbered past any provider that already has it
 *  (`gcp-main`, `gcp-main-2`, …). Add mode proposes it instead of an empty
 *  field — and never an `aws-` name for a GCP provider. */
function freeProviderName(cloud: 'aws' | 'gcp', taken: readonly string[]): string {
  return firstFreeProviderName(defaultProviderName(cloud), taken);
}

interface ProviderNaming {
  readonly value: string;
  readonly fixed: boolean;
  readonly checkTaken: boolean;
  readonly takenNames: readonly string[];
  readonly onChange: (value: string) => void;
}

/** The Confirm step's retention picks. Held by the wizard, not the step, so
 *  ← Back (to add an optional tier) and forward again keeps them. Only tiers
 *  the user clicked are present: an untouched tier shows, and writes, the
 *  provider's current window. */
interface RetentionChoices {
  readonly picks: Readonly<Partial<Record<DataSource, number>>>;
  readonly onPick: (tier: DataSource, days: number) => void;
}

const OPTIONAL_TIER_ADD_LABEL: Readonly<Record<DataSource, string>> = {
  daily: 'Add daily export',
  hourly: 'Add hourly export',
  costOptimization: 'Add Cost Optimization data',
};

/** A tier this run has not collected, offered on Confirm as an optional add. */
interface OptionalTier {
  readonly tier: DataSource;
  readonly onAdd: () => void;
}

function ConfirmStep({ state, providerNaming, existing, retention, optionalTiers, onComplete, onBack }: Readonly<{
  state: Extract<WizardStep, { step: 'confirm' }>;
  providerNaming: ProviderNaming;
  /** The configured provider this run will replace (same name and cloud),
   *  whose retention windows seed the pickers. */
  existing: ProviderConfig | undefined;
  retention: RetentionChoices;
  /** Empty in per-tier Configure, which came for one tier. */
  optionalTiers: readonly OptionalTier[];
  onComplete: () => void;
  onBack: () => void;
}>) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const api = useCostApi();

  const nameError = providerNaming.fixed
    ? null
    : providerNameError(providerNaming.value, providerNaming.checkTaken, providerNaming.takenNames);

  // What each tier will keep: the user's pick, else what the provider being
  // replaced already has (a re-run must not quietly reset a tuned window),
  // else the shared default the prune paths also use.
  function tierRetention(tier: DataSource): number {
    return retention.picks[tier] ?? existing?.sync[tier]?.retentionDays ?? DEFAULT_RETENTION_DAYS[tier];
  }

  const reader = state.cloud === 'gcp' ? state.reader : '';

  // Primitives, so the check below re-runs only when what it checks changes.
  const identity = state.cloud === 'gcp' ? gcpDownloadIdentity(state, existing) : null;
  const checkReader = identity?.reader;
  const checkKeyFileProvider = identity?.keyFileProvider;
  const checksDownload = state.cloud === 'gcp';
  const dailyPath = state.s3Path;
  const hourlyPath = state.hourlyPath;
  const readsAs = checkReader ?? (checkKeyFileProvider === undefined ? 'your gcloud account' : 'the provider\u2019s service account key');
  const [check, setCheck] = useState<DownloadCheck>(() => checksDownload ? { status: 'checking' } : { status: 'not-needed' });
  const [checkRun, setCheckRun] = useState(0);
  // Token-guarded like the wizard's step loaders: a gcloud answer for an
  // earlier identity or path — or one landing after ← Back — must not
  // overwrite the current check.
  const checkTokenRef = useRef(0);
  useEffect(() => {
    if (!checksDownload) return;
    const token = ++checkTokenRef.current;
    setCheck({ status: 'checking' });
    const targets: { tier: DataSource; path: string }[] = [];
    if (dailyPath.length > 0) targets.push({ tier: 'daily', path: dailyPath });
    if (hourlyPath.length > 0) targets.push({ tier: 'hourly', path: hourlyPath });
    // One tier at a time, stopping at the first refusal: each is a gcloud
    // spawn, and one failure already blocks the save.
    const run = async (): Promise<DownloadCheck> => {
      for (const { tier, path } of targets) {
        let result: GcsDownloadCheckResult;
        try {
          result = await api.verifyGcsDownload({
            bucketPath: path,
            ...(checkReader === undefined ? {} : { impersonateServiceAccount: checkReader }),
            ...(checkKeyFileProvider === undefined ? {} : { keyFileProvider: checkKeyFileProvider }),
          });
        } catch (err: unknown) {
          result = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        if (!result.ok) return { status: 'failed', tier, error: result.error };
      }
      return { status: 'ok' };
    };
    void run().then(next => {
      if (checkTokenRef.current === token) setCheck(next);
    });
    return () => { checkTokenRef.current += 1; };
  }, [api, checksDownload, dailyPath, hourlyPath, checkReader, checkKeyFileProvider, checkRun]);
  const checkBlocksSave = check.status === 'checking' || check.status === 'failed';

  function handleSave() {
    if (nameError !== null || saving) return;
    setSaving(true);
    setSaveError(null);
    api.writeConfig({
      providerName: providerNaming.value,
      type: state.cloud,
      // GCP authenticates through Application Default Credentials, which the
      // config expresses by omitting a credential field entirely. The empty
      // string keeps the payload's shape while the gcp arm of
      // `upsertWizardProvider` ignores it.
      profile: state.cloud === 'gcp' ? '' : state.profile,
      // The reader the GCP chain browsed as becomes the provider's
      // `impersonateServiceAccount`. '' (clear) only when the user emptied a
      // reader the wizard showed them; otherwise blank is omitted, so an
      // existing entry's reader is carried (see `goToGcpConfirm`).
      ...(state.cloud === 'gcp' && (reader !== '' || state.clearsReader) ? { impersonateServiceAccount: reader } : {}),
      dailyBucket: state.s3Path,
      // Each collected tier with the retention its picker shows.
      ...(state.s3Path.length > 0 ? { retentionDays: tierRetention('daily') } : {}),
      ...(state.hourlyPath.length > 0 ? { hourlyBucket: state.hourlyPath, hourlyRetentionDays: tierRetention('hourly') } : {}),
      // GCP has no Cost Optimization Hub analogue and `validateGcpSync`
      // rejects the key, so it is never collected — but never sent, either.
      ...(state.cloud !== 'gcp' && state.costOptPath.length > 0
        ? { costOptBucket: state.costOptPath, costOptRetentionDays: tierRetention('costOptimization') }
        : {}),
    }).then(() => {
      onComplete();
    }).catch((err: unknown) => {
      // Surface the failure instead of silently resetting the button — a
      // writeConfig error (e.g. an invalid provider name reaching the YAML
      // upsert, or a disk/permission failure) otherwise left the user pressing
      // Complete Setup with nothing happening and no path forward.
      setSaving(false);
      setSaveError(err instanceof Error ? err.message : String(err));
    });
  }

  const paths: { value: string; tier: DataSource }[] = [];
  if (state.s3Path.length > 0) paths.push({ value: state.s3Path, tier: 'daily' });
  if (state.hourlyPath.length > 0) paths.push({ value: state.hourlyPath, tier: 'hourly' });
  if (state.costOptPath.length > 0) paths.push({ value: state.costOptPath, tier: 'costOptimization' });
  const bucketRoot = sharedBucketRoot(paths.map(p => p.value));

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">Confirm Setup</h2>
        <p className="text-sm text-text-secondary mt-1">Review your configuration</p>
      </div>

      <div className="flex flex-col gap-3">
        {/* Label/value rows in one card, as GcpAccessCard lays out the GCP
            access facts. */}
        <div className="rounded-lg border border-border bg-bg-tertiary/20 px-4 py-3">
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2">
            <dt className={GRID_LABEL}>Provider name</dt>
            <dd className="m-0 min-w-0">
              {providerNaming.fixed ? (
                <span className="text-sm font-mono text-text-primary break-all">{providerNaming.value}</span>
              ) : (
                <>
                  <input
                    id="provider-name"
                    aria-label="Provider name"
                    value={providerNaming.value}
                    onChange={(e) => { providerNaming.onChange(e.target.value); }}
                    placeholder={`e.g. ${defaultProviderName(state.cloud)}`}
                    spellCheck={false}
                    className="w-full rounded-md border border-border bg-bg-primary px-2.5 py-1 text-sm font-mono text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  />
                  {nameError !== null && providerNaming.value.length > 0 ? (
                    <p className="text-xs text-negative mt-1">{nameError}</p>
                  ) : (
                    <p className="text-xs text-text-muted mt-1">Names this billing source — it becomes the data folder and the Provider dimension value.</p>
                  )}
                </>
              )}
            </dd>
            {state.cloud === 'aws' && (
              <>
                <dt className={GRID_LABEL}>AWS Profile</dt>
                <dd className="m-0 text-sm font-mono text-text-primary break-all">{state.profile}</dd>
              </>
            )}
          </dl>
        </div>

        {state.cloud === 'gcp' && (
          <GcpAccessCard
            project={state.project?.id}
            reader={reader}
            check={check}
            readsAs={readsAs}
            onRecheck={() => { setCheckRun(n => n + 1); }}
          />
        )}

        {/* Every collected tier in one card. When they share a bucket it is
            printed once and each tier shows only its folder. */}
        {paths.length > 0 && (
          <div className="rounded-lg border border-border bg-bg-tertiary/20 divide-y divide-border">
            {bucketRoot !== null && (
              <div className="px-4 py-2.5">
                <p className={CARD_LABEL}>Bucket</p>
                <p className="text-sm font-mono text-text-primary mt-0.5 break-all">{bucketRoot}</p>
              </div>
            )}
            {paths.map(({ value, tier }) => {
              const label = SOURCE_LABELS[tier].title;
              const selected = tierRetention(tier);
              // A hand-tuned window that isn't one of the presets still shows,
              // pressed, so keeping it is the default rather than impossible.
              const options = RETENTION_OPTIONS[tier].some(opt => opt.days === selected)
                ? RETENTION_OPTIONS[tier]
                : [...RETENTION_OPTIONS[tier], { days: selected, label: `${String(selected)} days` }].sort((x, y) => x.days - y.days);
              return (
                <div key={tier} className="px-4 py-2.5">
                  <p className={CARD_LABEL}>{label}</p>
                  <p className="text-sm font-mono text-text-primary mt-0.5 break-all" title={bucketRoot === null ? undefined : value}>
                    {bucketRoot === null ? value : value.slice(bucketRoot.length)}
                  </p>
                  <fieldset aria-label={`${label} retention`} className="m-0 min-w-0 border-0 p-0 flex flex-wrap items-center gap-1 mt-1.5">
                    <span aria-hidden="true" className="mr-1 text-xs text-text-muted">Keep</span>
                    {options.map(opt => (
                      <button
                        key={opt.days}
                        type="button"
                        aria-pressed={selected === opt.days}
                        onClick={() => { retention.onPick(tier, opt.days); }}
                        className={[
                          'rounded-md px-2 py-0.5 text-xs font-medium transition-colors',
                          selected === opt.days
                            ? 'bg-accent text-bg-primary'
                            : 'bg-bg-tertiary/50 text-text-secondary hover:text-text-primary',
                        ].join(' ')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </fieldset>
                </div>
              );
            })}
          </div>
        )}

        {optionalTiers.map(({ tier, onAdd }) => {
          const { title, description } = SOURCE_LABELS[tier];
          // A tier this run did not touch but the provider already has: the
          // writer keeps it, so say so rather than inviting a duplicate add.
          const kept = existing?.sync[tier]?.bucket;
          return (
            <div key={tier} className="rounded-lg border border-dashed border-border px-4 py-3">
              <div className="flex items-center gap-2">
                <p className={CARD_LABEL}>{title}</p>
                <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-text-muted">Optional</span>
              </div>
              {kept === undefined
                ? <p className="text-xs text-text-muted mt-1">{description}. Skip it now and add it any time from Data &amp; Sync.</p>
                : <p className="text-xs text-text-muted mt-1">Kept as configured: <span className="font-mono text-text-secondary">{String(kept)}</span></p>}
              <Button variant="outline" size="sm" onClick={onAdd} className="mt-2.5">
                {kept === undefined ? OPTIONAL_TIER_ADD_LABEL[tier] : 'Change'}
              </Button>
            </div>
          );
        })}
      </div>

      {saveError !== null && (
        <div className="rounded-lg border border-negative bg-negative-muted px-4 py-3" role="alert">
          <p className="text-sm font-medium text-negative">Couldn&apos;t save your configuration</p>
          <p className="text-xs text-text-secondary mt-0.5 break-words">{saveError}</p>
        </div>
      )}

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        <div className="flex items-center gap-3">
          {/* Only after a refusal, and deliberately small: for a setup that is
              genuinely offline now, or a check that misreads a working grant. */}
          {check.status === 'failed' && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || nameError !== null}
              className="text-xs text-text-muted underline underline-offset-2 hover:text-text-secondary disabled:opacity-50"
            >
              Save anyway
            </button>
          )}
          <Button
            onClick={handleSave}
            disabled={saving || nameError !== null || checkBlocksSave}
            className="bg-accent hover:bg-accent-hover text-white px-8"
          >
            {saving ? 'Saving...' : 'Complete Setup'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** How per-tier Configure from Data & Sync opened the wizard, if it did: a
 *  GCP provider on its own bucket (no cost-optimization tier there), an AWS
 *  one on its profile. Null for every other run. */
type SourceMode =
  | { readonly kind: 'focus'; readonly folder: string }
  | { readonly kind: 'gcp'; readonly tier: GcpSource; readonly bucket: string; readonly prefix: string }
  | { readonly kind: 'aws'; readonly tier: DataSource; readonly profile: string }
  | null;

function resolveSourceMode(
  source: DataSource | undefined,
  profile: string | undefined,
  gcpSource: SetupWizardProps['gcpSource'],
  focusSource: SetupWizardProps['focusSource'],
): SourceMode {
  if (source === undefined) return null;
  if (focusSource !== undefined) return { kind: 'focus', folder: focusSource.folder };
  if (gcpSource !== undefined) {
    return source === 'costOptimization' ? null : { kind: 'gcp', tier: source, bucket: gcpSource.bucket, prefix: gcpSource.prefix };
  }
  return profile === undefined ? null : { kind: 'aws', tier: source, profile };
}

function initialWizardStep(sourceMode: SourceMode, firstRun: boolean): WizardStep {
  // The vendor only words the step's intro; a configured folder needs none.
  if (sourceMode?.kind === 'focus') return { step: 'focus', vendor: 'other' };
  if (sourceMode?.kind === 'gcp') {
    const { tier, bucket, prefix } = sourceMode;
    return { step: 'gcp-browse', project: null, source: tier, bucket, prefix, prefixes: [], loading: true, folder: { kind: 'unknown' }, hasParquet: false, truncated: false, error: '', path: prefix.split('/').filter(s => s.length > 0) };
  }
  if (sourceMode?.kind === 'aws') {
    return { step: 'bucket', profile: sourceMode.profile, source: sourceMode.tier, buckets: [], loading: true, selected: '', error: '' };
  }
  // Naming comes first on a true first run; otherwise (workspace already
  // named, e.g. created via Settings → New workspace) start at the hub.
  return firstRun ? { step: 'welcome' } : { step: 'start' };
}

/** The cloud a step belongs to. Steps before a cloud is chosen count as AWS,
 *  the wizard's historical default. */
function wizardCloudOf(wizard: WizardStep): 'aws' | 'gcp' {
  if (wizard.step === 'confirm') return wizard.cloud;
  return isGcpStep(wizard) ? 'gcp' : 'aws';
}

/** The name this run writes under until the user types one: the cloud's
 *  default, or in add mode the first one no provider has yet. A re-run of
 *  setup on a workspace that reads a source of this cloud names that source,
 *  so it is reconfigured rather than refused as a second one. */
function derivedProviderName(cloud: 'aws' | 'gcp', addMode: boolean, taken: readonly string[], rerun: ProviderConfig | undefined): string {
  if (rerun?.type === cloud) return String(rerun.name);
  return addMode ? freeProviderName(cloud, taken) : defaultProviderName(cloud);
}

/** The optional tiers a Confirm step offers to add: those this run has not
 *  collected. GCP has hourly only — no Cost Optimization Hub analogue. */
function optionalTiersFor(
  state: Extract<WizardStep, { step: 'confirm' }>,
  add: { readonly gcpHourly: (project: GcpProjectChoice | null) => void; readonly awsTier: (profile: string, tier: DataSource) => void },
): OptionalTier[] {
  if (state.cloud === 'gcp') {
    const { project } = state;
    return state.hourlyPath.length === 0 ? [{ tier: 'hourly', onAdd: () => { add.gcpHourly(project); } }] : [];
  }
  const { profile } = state;
  const missing: DataSource[] = [];
  if (state.hourlyPath.length === 0) missing.push('hourly');
  if (state.costOptPath.length === 0) missing.push('costOptimization');
  return missing.map(tier => ({ tier, onAdd: () => { add.awsTier(profile, tier); } }));
}

export function SetupWizard({ onComplete, source: initialSource, profile: initialProfile, providerName: initialProviderName, gcpSource, focusSource, mode, hosted = false, workspaceNaming, workspaceLabel, otherWorkspaces }: Readonly<SetupWizardProps>): React.JSX.Element {
  const api = useCostApi();
  // Resolved once: the props that set it do not change for the wizard's
  // lifetime, and a stable object keeps the start effect from re-running
  // whenever the parent passes a fresh `gcpSource`.
  const [sourceMode] = useState(() => resolveSourceMode(initialSource, initialProfile, gcpSource, focusSource));
  const gcpSourceMode = sourceMode?.kind === 'gcp' ? sourceMode : undefined;
  const isSourceMode = sourceMode !== null;
  // The name typed on the naming step; null until the user edits the field.
  // Until then the field shows `workspaceNaming.initialName`, derived rather
  // than written into state: the prop may arrive after mount, and an effect
  // seeding it could run after the user's first keystroke and undo it.
  const [typedWorkspaceName, setTypedWorkspaceName] = useState<string | null>(null);
  const workspaceName = typedWorkspaceName ?? workspaceNaming?.initialName ?? '';
  // Provider identity: fixed when reconfiguring an existing provider (source
  // mode), free-text when adding one, prefilled 'aws-main' on first run.
  const [providerName, setProviderName] = useState(initialProviderName ?? (mode === 'add' ? '' : 'aws-main'));
  // The configured providers: their names guard add mode, and the one this
  // run replaces seeds the Confirm step's retention windows.
  const [existingConfigs, setExistingConfigs] = useState<readonly ProviderConfig[]>([]);
  const existingProviders = existingConfigs.map(p => String(p.name));
  // Confirm-step retention picks. Wizard-level, like `providerName`, so ← Back
  // and forward again keeps them; cleared when a cloud chain starts over.
  const [retentionPicks, setRetentionPicks] = useState<Partial<Record<DataSource, number>>>({});
  // Each configured GCP provider's reader, to prefill the field when the run
  // reconfigures that provider — so it browses as what the sync will use.
  const existingGcpReaders = useMemo<ReadonlyMap<string, string>>(() => new Map(existingConfigs.flatMap(p =>
    p.type === 'gcp' && p.impersonateServiceAccount !== undefined ? [[String(p.name), p.impersonateServiceAccount]] : [])), [existingConfigs]);
  // Whether the user has typed a name. Until they do, the default is DERIVED
  // from the cloud they picked rather than written into state on entry — a
  // one-way `setProviderName('gcp-main')` survived backing out of the GCP
  // chain and named an AWS provider "gcp-main".
  const [providerNameEdited, setProviderNameEdited] = useState(false);
  // Re-reads the "Signed in as" panel when a GCP step's Retry runs.
  const [gcpIdentityRefresh, setGcpIdentityRefresh] = useState(0);
  // What that panel found when listing and downloads are two different
  // accounts: the refusals name the account the listing ran as.
  const [gcpSplit, setGcpSplit] = useState<GcpSplitAccounts | null>(null);
  useEffect(() => {
    api.getConfig().then(config => {
      const names = config.providers.map(p => String(p.name));
      setExistingConfigs(config.providers);
      // Source mode without an explicit target: writeConfig upserts by name,
      // so per-tier Configure must land on the provider it came from — the
      // first configured one, matching the page that opened us.
      if (initialProviderName === undefined && isSourceMode && names[0] !== undefined) {
        setProviderName(names[0]);
      }
    }).catch(() => { /* onboarding: no config yet */ });
  }, [api, initialProviderName, isSourceMode]);
  const providerNameFixed = initialProviderName !== undefined || isSourceMode;
  // "Run setup again" on a configured workspace: the source it reads. A
  // workspace holds one, so the run reconfigures it; a source of another
  // cloud belongs in a workspace of its own, which the writer says.
  const rerunProvider = !isSourceMode && mode !== 'add' && existingConfigs.length === 1 ? existingConfigs[0] : undefined;
  const rerunFocusProvider = rerunProvider?.type === 'focus' ? rerunProvider : undefined;
  const rerunFocusName = rerunFocusProvider === undefined ? undefined : String(rerunFocusProvider.name);
  const focusFixedName = providerNameFixed ? providerName : rerunFocusName;
  const [wizard, setWizard] = useState<WizardStep>(() => initialWizardStep(sourceMode, workspaceNaming !== undefined));
  const [collectedPaths, setCollectedPaths] = useState(EMPTY_PATHS);
  // The GCP chain's optional reader, as typed: a full address, or a bare
  // account name (the default, `costgoblin-reader`) completed with the project
  // the user picks — see `gcpReaderFor`. Every bucket listing and browse below
  // runs as it, and it is written as the provider's `impersonateServiceAccount`
  // — so the wizard sees exactly what the sync will. '' means the ADC login.
  // Seeded from a per-tier Configure's provider, which never passes the intro.
  const [gcpReader, setGcpReader] = useState(gcpSource?.impersonateServiceAccount ?? '');
  // The reader the field was prefilled with, so emptying it reads as a
  // decision to clear rather than "nothing known".
  const [gcpReaderSeed, setGcpReaderSeed] = useState(gcpSource?.impersonateServiceAccount ?? '');
  /** The reader's full address once `project` completes a bare name; undefined
   *  for none (the ADC login). A per-tier Configure (no project) is seeded
   *  with the provider's full address, so it resolves without one. */
  function gcpReaderFor(project: GcpProjectChoice | null): string | undefined {
    const resolved = resolveReaderInput(gcpReader, project?.id);
    return resolved.kind === 'address' ? resolved.address : undefined;
  }
  // Monotonic token for every step loader, AWS and GCP alike. Each resolver
  // rebuilds a whole step object from captured args, so without this a slow
  // response (a cold ADC token refresh, gcloud sitting on a re-auth prompt
  // until the 20s timeout, or the AWS SDK retrying against a dead SSO session)
  // would land AFTER the user navigated away and teleport them back.
  // `handleBeaconApply` already guards the same way via a functional update.
  const stepRequestRef = useRef(0);
  // The create step's two requests, each with a token of its own: a template
  // save started while a backfill case is being filed (or the other way round)
  // must not drop the other's answer, which left it on "filing" or "saving"
  // for good. Leaving the step still drops both, through `stepRequestRef`.
  const saveRequestRef = useRef(0);
  const backfillRequestRef = useRef(0);
  const [sourceStarted, setSourceStarted] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState('');

  function handleJumpBack(name: string) {
    setSwitchingTo(name);
    setSwitchError('');
    // Switching relaunches the app into the chosen workspace — on success
    // this process quits, so there is no follow-up state to manage.
    api.switchWorkspace(name).catch((err: unknown) => {
      setSwitchingTo(null);
      setSwitchError(err instanceof Error ? err.message : String(err));
    });
  }

  const jumpBack: JumpBackProps | undefined =
    otherWorkspaces !== undefined && otherWorkspaces.length > 0
      ? { names: otherWorkspaces, onSwitch: handleJumpBack, switchingTo, error: switchError }
      : undefined;

  // Single completion funnel: every finish path reports the chosen workspace
  // name (when the user changed it to something valid) so the host can claim
  // it as part of the completion relaunch.
  function finish(): void {
    if (workspaceNaming !== undefined && workspaceName !== workspaceNaming.initialName && isValidWorkspaceName(workspaceName)) {
      onComplete({ workspaceName });
      return;
    }
    onComplete();
  }

  /** Write the GCP-shaped template (only where the file is absent) and reveal
   *  the folder. Re-runnable: the button becomes "open the folder again", and
   *  a second press must not clobber a config the user has already edited —
   *  the handler only writes files that do not exist. */
  function handleGcpScaffold(): void {
    const token = ++stepRequestRef.current;
    api.scaffoldConfig('gcp').then(() => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp', scaffolded: true, error: '' });
    }).catch((err: unknown) => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp', scaffolded: false, error: err instanceof Error ? err.message : String(err) });
    });
  }

  /** Back to the GCP intro from inside the chain. Bumps the step token like
   *  `handleBack` does: a `gcloud projects list` still running against
   *  thousands of projects would otherwise land later and drag the user back
   *  to the project step, discarding whatever they had started on the intro. */
  function goToGcpIntro(): void {
    ++stepRequestRef.current;
    setWizard({ step: 'gcp', scaffolded: false, error: '' });
  }

  /** Enter the GCP browse flow through the project listing. */
  function goToGcpProjectStep(): void {
    // See `goToProfileStep`: the two chains share `collectedPaths`.
    setCollectedPaths(EMPTY_PATHS);
    setRetentionPicks({});
    reloadGcpProjects();
  }

  /** Before a listing as bucket access: while the panel shows a split, the
   *  user may just have run the sign-in it suggests. Re-read it, so a refusal
   *  never names the account signed in before. */
  function rereadGcpSplit(): void {
    if (gcpSplit !== null) setGcpIdentityRefresh(n => n + 1);
  }

  /** Enter the GCP browse flow with a typed project ID, never running
   *  `gcloud projects list`. The bucket listing runs while the intro is still
   *  on screen, so a reader that can't be read as is reported there — beside
   *  the field to fix — instead of one step later. Any other outcome (buckets,
   *  a listing denial, a sign-in) is the bucket step's to show. */
  function startGcpFromTypedProject(projectId: string): void {
    rereadGcpSplit();
    // A chain start like `goToGcpProjectStep`: without this, the windows
    // picked on an abandoned run showed, and were written, for this provider.
    setCollectedPaths(EMPTY_PATHS);
    setRetentionPicks({});
    const project: GcpProjectChoice = { id: projectId, typed: true };
    const reader = gcpReaderFor(project);
    const token = ++stepRequestRef.current;
    const toBucketStep = (buckets: readonly { name: string }[], error: string): void => {
      setWizard({ step: 'gcp-bucket', project, source: 'daily', buckets, loading: false, selected: '', error });
    };
    setWizard(prev => prev.step === 'gcp' ? { ...prev, check: { status: 'checking' } } : prev);
    api.listGcsBuckets(projectId, reader).then(result => {
      if (stepRequestRef.current !== token) return;
      const error = result.error ?? '';
      if (reader !== undefined && isGcpImpersonationError(new Error(error))) {
        setWizard(prev => prev.step === 'gcp'
          ? { ...prev, check: { status: 'denied', reader, project: projectId, message: error } }
          : prev);
        return;
      }
      toBucketStep(result.buckets, error);
    }).catch((err: unknown) => {
      if (stepRequestRef.current !== token) return;
      toBucketStep([], err instanceof Error ? err.message : String(err));
    });
  }

  /** The listing half of `goToGcpProjectStep`, without the `collectedPaths`
   *  reset — so the step's own Retry re-runs `gcloud projects list` after a
   *  sign-in without discarding anything the user has already picked. */
  function reloadGcpProjects(): void {
    const token = ++stepRequestRef.current;
    setWizard({ step: 'gcp-project', projects: [], loading: true, selected: '', error: '' });
    api.listGcpProjects().then(result => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp-project', projects: result.projects, loading: false, selected: '', error: result.error ?? '' });
    }).catch((err: unknown) => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp-project', projects: [], loading: false, selected: '', error: err instanceof Error ? err.message : String(err) });
    });
  }

  function startGcpBucketStep(project: GcpProjectChoice | null, source: GcpSource): void {
    const token = ++stepRequestRef.current;
    // Per-tier Configure knows the bucket but not the project, and listing
    // buckets needs one: offer the typed entry instead of an error.
    if (project === null) {
      setWizard({ step: 'gcp-bucket', project, source, buckets: [], loading: false, selected: '', error: '' });
      return;
    }
    rereadGcpSplit();
    setWizard({ step: 'gcp-bucket', project, source, buckets: [], loading: true, selected: '', error: '' });
    api.listGcsBuckets(project.id, gcpReaderFor(project)).then(result => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp-bucket', project, source, buckets: result.buckets, loading: false, selected: '', error: result.error ?? '' });
    }).catch((err: unknown) => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp-bucket', project, source, buckets: [], loading: false, selected: '', error: err instanceof Error ? err.message : String(err) });
    });
  }

  function gcpBrowseTo(project: GcpProjectChoice | null, source: GcpSource, bucket: string, prefix: string): void {
    const path = prefix.split('/').filter(s => s.length > 0);
    const token = ++stepRequestRef.current;
    setWizard({ step: 'gcp-browse', project, source, bucket, prefix, prefixes: [], loading: true, folder: { kind: 'unknown' }, hasParquet: false, truncated: false, error: '', path });
    // Listing a bucket's objects needs no project; '' leaves the SDK to skip it.
    api.browseGcs({ projectId: project?.id ?? '', bucket, prefix, impersonateServiceAccount: gcpReaderFor(project) }).then(result => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp-browse', project, source, bucket, prefix, prefixes: result.prefixes, loading: false, folder: result.folder, hasParquet: result.hasParquet, truncated: result.truncated, error: result.error ?? '', path });
    }).catch((err: unknown) => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'gcp-browse', project, source, bucket, prefix, prefixes: [], loading: false, folder: { kind: 'unknown' }, hasParquet: false, truncated: false, error: err instanceof Error ? err.message : String(err), path });
    });
  }

  function handleGcpBrowseConfirm(): void {
    if (wizard.step !== 'gcp-browse') return;
    const { project, source, bucket, prefix } = wizard;
    const gcsPath = `gs://${bucket}/${prefix}`;
    const updated = { ...collectedPaths };

    // Daily straight to Confirm, exactly as the AWS chain does: hourly is
    // optional (the exporter publishes it only when deployed with
    // TIERS=daily,hourly), so it sits one ← Back away on Confirm rather than
    // being a step every user has to skip.
    if (source === 'daily') {
      updated.daily = gcsPath;
    } else {
      updated.hourly = gcsPath;
    }
    setCollectedPaths(updated);
    goToGcpConfirm(project, updated);
  }

  /** Leave the GCP browse chain for the Confirm screen, keeping whatever
   *  tiers were collected so far. */
  function handleGcpSkip(): void {
    if (wizard.step !== 'gcp-browse' && wizard.step !== 'gcp-bucket') return;
    goToGcpConfirm(wizard.project);
  }

  function goToGcpConfirm(project: GcpProjectChoice | null, paths?: { daily: string; hourly: string; costOpt: string }): void {
    // Skip is offered while the hourly bucket step is still loading; without
    // this its late listing would pull the user back from Confirm.
    ++stepRequestRef.current;
    const p = paths ?? collectedPaths;
    setWizard({
      step: 'confirm',
      cloud: 'gcp',
      project,
      // The full address, completed with the chosen project — what the
      // sync will read as, and what Confirm shows and verifies.
      reader: gcpReaderFor(project) ?? '',
      // Clearing is only ever sent for a reader the user saw and removed. A
      // blank field with nothing prefilled is ambiguous — config not loaded
      // yet, or a rename at Confirm onto an existing provider — so the
      // upsert carries that entry's reader instead of dropping it.
      clearsReader: gcpReader.trim() === '' && gcpReaderSeed !== '',
      s3Path: p.daily,
      hourlyPath: p.hourly,
      // GCP never collects a cost-optimization path; carrying one here would
      // put a key in the config that `validateGcpSync` refuses to load.
      costOptPath: '',
    });
  }


  // Goes through `startBucketStep` rather than repeating its body, so the
  // token guard and the error path stay in one place.
  useEffect(() => {
    if (sourceStarted || sourceMode === null) return;
    setSourceStarted(true);
    if (sourceMode.kind === 'gcp') {
      gcpBrowseTo(null, sourceMode.tier, sourceMode.bucket, sourceMode.prefix);
    } else if (sourceMode.kind === 'aws') {
      startBucketStep(sourceMode.profile, sourceMode.tier);
    }
    // A `focus` provider's step loads nothing here: it checks its own folder.
  }, [sourceStarted, api, sourceMode]);

  function goToProfileStep() {
    // `collectedPaths` is shared by both chains, so entering one must clear
    // what the other collected. Without this, an s3:// hourly path picked on
    // the AWS leg survived a ← Back to the hub and was written into a gcp
    // provider, whose loader then refuses the config on the next launch.
    setCollectedPaths(EMPTY_PATHS);
    setRetentionPicks({});
    // Token-guarded like the other step loaders: a slow profile listing landing
    // after the user navigated on would otherwise teleport them back here.
    const token = ++stepRequestRef.current;
    setWizard({ step: 'profile', profiles: [], loading: true, selected: '' });
    api.listAwsProfiles().then(profiles => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'profile', profiles, loading: false, selected: '' });
    }).catch(() => {
      if (stepRequestRef.current !== token) return;
      // Leave the spinner-free empty picker rather than hanging on "loading".
      setWizard({ step: 'profile', profiles: [], loading: false, selected: '' });
    });
  }

  function handleWelcomeNext() {
    setWizard({ step: 'start' });
  }

  function handleReturnToStart() {
    // Invalidate any in-flight step loader: the ✕ is reachable from a bucket/
    // browse/beacon/project step whose loader is mid-flight, and its late
    // response would otherwise teleport the user back into that step.
    stepRequestRef.current += 1;
    setCollectedPaths(EMPTY_PATHS);
    // The ✕ abandons the whole configuration, so the typed name goes with the
    // collected paths. Left set, a name entered for an abandoned GCP provider
    // prefilled the next AWS run — the same wrong-cloud-name failure the
    // derived default exists to prevent, just reached by a different route.
    //
    // Deliberately NOT reset in `goToProfileStep` / `goToGcpProjectStep`:
    // those are also reached by ← Back mid-flow, where clearing a name the
    // user has already typed would be the more surprising behaviour.
    setProviderNameEdited(false);
    setGcpReader(DEFAULT_READER_ACCOUNT_ID);
    setGcpReaderSeed(DEFAULT_READER_ACCOUNT_ID);
    setWizard({ step: 'start' });
  }

  /** Enter the GCP chain, seeding the reader from the provider this run would
   *  write — its fixed or typed name, else the GCP default. A provider that
   *  already exists keeps its own reader, or its lack of one (re-running setup
   *  must not quietly switch who it downloads as); a new one starts on the
   *  account the setup guide creates, completed with the project picked next. */
  function enterGcp(): void {
    const name = providerNameFixed || providerNameEdited || mode === 'add' ? providerName : derivedProviderName('gcp', false, existingProviders, rerunProvider);
    const existingGcp = existingConfigs.some(p => p.type === 'gcp' && String(p.name) === name);
    const seed = existingGcp ? existingGcpReaders.get(name) ?? '' : DEFAULT_READER_ACCOUNT_ID;
    setGcpReader(seed);
    setGcpReaderSeed(seed);
    setWizard({ step: 'gcp', scaffolded: false, error: '' });
  }

  function handleProfileSelect(profile: string) {
    startBucketStep(profile, 'daily');
  }

  function handleCreateExports() {
    if (wizard.step !== 'bucket') return;
    // A bucket listing or beacon probe still in flight must not pull the user back.
    ++stepRequestRef.current;
    setWizard({
      step: 'aws-create', profile: wizard.profile, bucketName: proposedBucketName(),
      hourly: false, costOptimization: false, serviceRoleExists: false, save: { status: 'idle' }, backfill: { status: 'idle' },
      hostedTemplateUrl: null, quickCreateOpened: false,
    });
    // A release whose template is hosted gets a prefilled quick-create link.
    // Asked after the step shows: without an answer it simply isn't offered.
    // Not token-guarded: the answer is fixed for the build, so it is right for
    // this step whenever it lands, even on a later visit to it.
    api.getHostedExportsTemplateUrl().then(hostedTemplateUrl => {
      if (hostedTemplateUrl === null) return;
      setWizard(prev => prev.step === 'aws-create' ? { ...prev, hostedTemplateUrl } : prev);
    }).catch(() => { /* no link then: save and upload still works */ });
  }

  function handleCreateExportsChange(answers: Partial<CreateExportsAnswers>) {
    setWizard(prev => {
      if (prev.step !== 'aws-create') return prev;
      // A saved template no longer matches changed answers: ask for a new
      // save. A filed backfill stands unless the exports it names changed.
      const backfillCovers = answers.hourly === undefined || answers.hourly === prev.hourly;
      return {
        ...prev, ...answers, save: { status: 'idle' }, quickCreateOpened: false,
        backfill: backfillCovers ? prev.backfill : { status: 'idle' },
      };
    });
  }

  function handleSaveExportsTemplate() {
    if (wizard.step !== 'aws-create') return;
    const stepToken = stepRequestRef.current;
    const token = ++saveRequestRef.current;
    const { bucketName, hourly, costOptimization, serviceRoleExists } = wizard;
    setWizard(prev => prev.step === 'aws-create' ? { ...prev, save: { status: 'saving' } } : prev);
    const settle = (save: TemplateSaveState) => {
      if (stepRequestRef.current !== stepToken || saveRequestRef.current !== token) return;
      setWizard(prev => prev.step === 'aws-create' ? { ...prev, save } : prev);
    };
    api.saveExportsTemplate({ bucketName, hourly, costOptimization, serviceRole: !serviceRoleExists }).then(result => {
      if (result.status === 'saved') settle({ status: 'saved', path: result.path });
      else if (result.status === 'canceled') settle({ status: 'idle' });
      else settle({ status: 'error', message: result.message });
    }).catch((err: unknown) => {
      settle({ status: 'error', message: err instanceof Error ? err.message : String(err) });
    });
  }

  function handleFileBackfill() {
    if (wizard.step !== 'aws-create') return;
    const stepToken = stepRequestRef.current;
    const token = ++backfillRequestRef.current;
    const request = { profile: wizard.profile, tiers: backfillTiers(wizard.hourly) };
    setWizard(prev => prev.step === 'aws-create' ? { ...prev, backfill: { status: 'filing' } } : prev);
    const settle = (backfill: BackfillFilingState) => {
      if (stepRequestRef.current !== stepToken || backfillRequestRef.current !== token) return;
      setWizard(prev => prev.step === 'aws-create' ? { ...prev, backfill } : prev);
    };
    api.fileBackfillCase(request).then(result => {
      if (result.status === 'filed') settle({ status: 'filed', caseId: result.caseId });
      else if (result.status === 'subscription-required') settle({ status: 'subscription-required' });
      else if (result.status === 'canceled') settle({ status: 'idle' });
      else settle({ status: 'error', message: result.message });
    }).catch((err: unknown) => {
      settle({ status: 'error', message: err instanceof Error ? err.message : String(err) });
    });
  }

  function handleCreateExportsDone() {
    if (wizard.step !== 'aws-create') return;
    const { profile, bucketName, hourly, costOptimization } = wizard;
    const paths = {
      daily: exportsStackPath(bucketName, 'daily'),
      hourly: hourly ? exportsStackPath(bucketName, 'hourly') : '',
      costOpt: costOptimization ? exportsStackPath(bucketName, 'costOptimization') : '',
    };
    setCollectedPaths(paths);
    goToConfirm(profile, paths);
  }

  function startBucketStep(profile: string, source: DataSource) {
    // Token-guarded like the GCP loaders (see `stepRequestRef`): the Retry
    // button makes a slow listing routine — the user leaves for a browser —
    // so a response landing after ← Back would teleport them into this step.
    const token = ++stepRequestRef.current;
    setWizard({ step: 'bucket', profile, source, buckets: [], loading: true, selected: '', error: '' });
    api.listS3Buckets(profile).then(result => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'bucket', profile, source, buckets: result.buckets, loading: false, selected: '', error: result.error ?? '' });
    }).catch((err: unknown) => {
      // Surfaced rather than swallowed. The empty catch pinned the step on
      // "Loading buckets…" forever — no message, and (since the panel is what
      // hosts them) no sign-in and no Retry.
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'bucket', profile, source, buckets: [], loading: false, selected: '', error: err instanceof Error ? err.message : String(err) });
    });
  }

  function handleBucketSelect(bucket: string) {
    if (wizard.step !== 'bucket') return;
    const { profile, source } = wizard;
    // On the first pass of initial setup, look for a team configuration
    // published at the bucket's beacon key before walking prefixes by hand.
    // Skipped in source mode (adding hourly/cost-opt to an existing setup).
    if (source === 'daily' && !isSourceMode) {
      // Token-guarded: the beacon probe is an S3 GetObject that can sit in SDK
      // retries for seconds on a dying SSO session. Without the guard a late
      // 'found' response yanked the user out of a step they had since left
      // (including out of the GCP flow) into an AWS beacon screen.
      const token = ++stepRequestRef.current;
      setWizard({ ...wizard, selected: bucket, loading: true });
      api.checkConfigBeacon({ profile, bucket }).then(result => {
        if (stepRequestRef.current !== token) return;
        if (result.status === 'found') {
          setWizard({ step: 'beacon', profile, source, bucket, content: result.content, summary: result.summary, applying: false, error: '' });
        } else {
          browseTo(profile, source, bucket, '');
        }
      }).catch(() => {
        if (stepRequestRef.current !== token) return;
        browseTo(profile, source, bucket, '');
      });
      return;
    }
    browseTo(profile, source, bucket, '');
  }

  function handleBeaconApply() {
    if (wizard.step !== 'beacon') return;
    const { content, profile } = wizard;
    setWizard({ ...wizard, applying: true, error: '' });
    api.applyConfigBundle({ content, credentialsProfile: profile }).then(result => {
      if (result.status === 'applied') {
        finish();
      } else {
        setWizard(prev => prev.step === 'beacon' ? { ...prev, applying: false, error: result.message } : prev);
      }
    }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      setWizard(prev => prev.step === 'beacon' ? { ...prev, applying: false, error: message } : prev);
    });
  }

  function browseTo(profile: string, source: DataSource, bucket: string, prefix: string) {
    const path = prefix.split('/').filter(s => s.length > 0);
    // Token-guarded like the GCP browse leg: a slow ListObjects response (a
    // dying SSO session sits in SDK retries for seconds) must not land after
    // the user navigated away and overwrite the current step.
    const token = ++stepRequestRef.current;
    setWizard({ step: 'browse', profile, source, bucket, prefix, prefixes: [], loading: true, isBillingExport: false, detectedType: 'unknown', missingColumns: [], fileVersioning: 'unknown', path, error: '' });
    api.browseS3({ profile, bucket, prefix }).then(result => {
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'browse', profile, source, bucket, prefix, prefixes: result.prefixes, loading: false, isBillingExport: result.isBillingExport, detectedType: result.detectedType, missingColumns: result.missingColumns, fileVersioning: result.fileVersioning, path, error: result.error ?? '' });
    }).catch((err: unknown) => {
      // Surfaced rather than swallowed. The empty catch (and the handler's
      // swallow-to-empty) rendered an expired token / AccessDenied as "No
      // subfolders found" — the browse-step dead end #539/#542 exist to remove.
      if (stepRequestRef.current !== token) return;
      setWizard({ step: 'browse', profile, source, bucket, prefix, prefixes: [], loading: false, isBillingExport: false, detectedType: 'unknown', missingColumns: [], fileVersioning: 'unknown', path, error: err instanceof Error ? err.message : String(err) });
    });
  }

  function handleNavigate(prefix: string) {
    if (wizard.step !== 'browse') return;
    browseTo(wizard.profile, wizard.source, wizard.bucket, prefix);
  }

  function handleBrowseConfirm() {
    if (wizard.step !== 'browse') return;
    const s3Path = `s3://${wizard.bucket}/${wizard.prefix}`;
    const profile = wizard.profile;
    const source = wizard.source;

    const updated = { ...collectedPaths };
    if (source === 'daily') {
      updated.daily = s3Path;
    } else if (source === 'hourly') {
      updated.hourly = s3Path;
    } else {
      updated.costOpt = s3Path;
    }
    setCollectedPaths(updated);
    goToConfirm(profile, updated);
  }

  function handleBrowseSkip() {
    if (wizard.step !== 'browse' && wizard.step !== 'bucket') return;
    // Optional tiers are offered one by one on Confirm, so skipping one goes
    // back there rather than on to the next tier.
    goToConfirm(wizard.profile);
  }



  function goToConfirm(profile: string, paths?: { daily: string; hourly: string; costOpt: string }) {
    // See `goToGcpConfirm`: Skip can leave a loader in flight.
    ++stepRequestRef.current;
    const p = paths ?? collectedPaths;
    setWizard({
      step: 'confirm',
      cloud: 'aws',
      profile,
      s3Path: p.daily,
      hourlyPath: p.hourly,
      costOptPath: p.costOpt,
    });
  }

  function handleBack() {
    // Invalidate any in-flight loader before navigating away. Branches that
    // re-enter a guarded loader (startBucketStep, goToProfileStep, browseTo…)
    // bump the token again, so this only affects the direct setWizard exits.
    stepRequestRef.current += 1;
    if (wizard.step === 'profile') {
      setWizard({ step: 'start' });
    } else if (wizard.step === 'beacon') {
      startBucketStep(wizard.profile, wizard.source);
    } else if (wizard.step === 'aws-create') {
      startBucketStep(wizard.profile, 'daily');
    } else if (wizard.step === 'bucket') {
      if (wizard.source === 'daily') {
        goToProfileStep();
      } else if (wizard.source === 'hourly') {
        startBucketStep(wizard.profile, 'daily');
      } else {
        startBucketStep(wizard.profile, 'hourly');
      }
    } else if (wizard.step === 'browse') {
      startBucketStep(wizard.profile, wizard.source);
    } else if (wizard.step === 'gcp-project') {
      setWizard({ step: 'gcp', scaffolded: false, error: '' });
    } else if (wizard.step === 'gcp-bucket') {
      if (wizard.source === 'daily') {
        // A typed ID returns to the intro, which holds the typed entry; only a
        // project picked from the listing goes back to the listing. No project
        // (per-tier Configure) has no listing to return to either.
        if (wizard.project === null || wizard.project.typed) {
          setWizard({ step: 'gcp', scaffolded: false, error: '' });
        } else {
          goToGcpProjectStep();
        }
      } else {
        startGcpBucketStep(wizard.project, 'daily');
      }
    } else if (wizard.step === 'gcp-browse') {
      startGcpBucketStep(wizard.project, wizard.source);
    } else if (wizard.step === 'confirm') {
      if (wizard.cloud === 'gcp' && gcpSourceMode !== undefined) {
        // Per-tier Configure: back to the folder it opened on, not a bucket
        // step that cannot list without a project.
        gcpBrowseTo(wizard.project, gcpSourceMode.tier, gcpSourceMode.bucket, gcpSourceMode.prefix);
      } else if (wizard.cloud === 'gcp') {
        startGcpBucketStep(wizard.project, 'hourly');
      } else if (sourceMode?.kind === 'aws') {
        // Per-tier Configure: back to the tier it came for, not the Cost
        // Optimization step the optional tiers end on.
        startBucketStep(wizard.profile, sourceMode.tier);
      } else {
        startBucketStep(wizard.profile, 'costOptimization');
      }
    }
  }

  // The name this run will write under, and so the configured provider it
  // replaces: that provider's other tier guards the overlap check, and its
  // windows seed the Confirm step's retention pickers.
  const wizardCloud = wizardCloudOf(wizard);
  const targetProviderName = providerNameFixed || providerNameEdited
    ? providerName
    : derivedProviderName(wizardCloud, mode === 'add', existingProviders, rerunProvider);
  const targetProvider = existingConfigs.find(c => String(c.name) === targetProviderName && c.type === wizardCloud);

  // Standalone onboarding renders without the app header — the window's only
  // macOS drag region (titleBarStyle: hiddenInset means no native title bar) —
  // so the backdrop doubles as one and the card opts back out to stay
  // clickable. Hosted in a modal over the normal app chrome, the wizard is
  // just its card: no full-window backdrop, no drag region. Source mode only
  // ever runs in that modal, so it never carries the drag region either. (#317)
  return (
    <div className={cn('flex items-center justify-center', !hosted && 'min-h-screen bg-bg-primary p-4', !hosted && !isSourceMode && '[-webkit-app-region:drag]')}>
      <Card className="relative w-full max-w-lg border-border bg-bg-secondary [-webkit-app-region:no-drag]">
        {!isSourceMode && wizard.step !== 'welcome' && wizard.step !== 'start' && (
          <button
            type="button"
            onClick={handleReturnToStart}
            className="absolute right-3 top-3 z-10 rounded-md px-2 py-1 text-sm text-text-muted hover:text-text-primary hover:bg-bg-tertiary transition-colors"
            aria-label="Back to start"
          >
            ✕
          </button>
        )}
        <CardContent className="p-8">
          <div className="flex justify-center mb-6">
            <img src="goblin.png" alt="CostGoblin" className="h-16 w-auto" />
          </div>
          {wizard.step === 'welcome' && workspaceNaming !== undefined && (
            <WelcomeStep
              onNext={handleWelcomeNext}
              naming={{ value: workspaceName, onChange: setTypedWorkspaceName }}
              jumpBack={jumpBack}
            />
          )}
          {wizard.step === 'start' && (
            <StartStep
              workspaceLabel={workspaceNaming !== undefined ? workspaceName : workspaceLabel}
              onSetup={goToProfileStep}
              onGcp={enterGcp}
              onFocus={(vendor) => { ++stepRequestRef.current; setWizard({ step: 'focus', vendor }); }}
              onImport={() => { setImportOpen(true); }}
              onBack={workspaceNaming !== undefined ? () => { setWizard({ step: 'welcome' }); } : undefined}
              jumpBack={jumpBack}
            />
          )}
          {wizard.step === 'focus' && (
            <FocusFolderStep
              vendor={wizard.vendor}
              initialFolder={sourceMode?.kind === 'focus' ? sourceMode.folder : undefined}
              fixedName={focusFixedName}
              checkTaken={mode === 'add'}
              takenNames={existingProviders}
              existingRetentionDays={providerNameFixed
                ? existingConfigs.find(c => String(c.name) === providerName && c.type === 'focus')?.sync.daily.retentionDays
                : rerunFocusProvider?.sync.daily.retentionDays}
              retentionOptions={RETENTION_OPTIONS.daily}
              onDone={finish}
              onBack={isSourceMode ? undefined : () => { setWizard({ step: 'start' }); }}
            />
          )}
          {wizard.step === 'gcp' && (
            <GcpIntroStep
              state={wizard}
              reader={gcpReader}
              listingAccount={gcpSplit?.listingAccount}
              onReaderChange={setGcpReader}
              onBrowse={goToGcpProjectStep}
              onProjectId={startGcpFromTypedProject}
              onScaffold={handleGcpScaffold}
              onDone={finish}
              onBack={() => { ++stepRequestRef.current; setWizard({ step: 'start' }); }}
            />
          )}
          {wizard.step === 'gcp-project' && (
            <GcpProjectStep
              state={wizard}
              onSelect={(projectId) => { startGcpBucketStep({ id: projectId, typed: false }, 'daily'); }}
              onTyped={(projectId) => { startGcpBucketStep({ id: projectId, typed: true }, 'daily'); }}
              onManual={goToGcpIntro}
              onBack={handleBack}
              onRetry={() => { setGcpIdentityRefresh(n => n + 1); reloadGcpProjects(); }}
            />
          )}
          {wizard.step === 'gcp-bucket' && (
            <GcpBucketStep
              state={wizard}
              reader={gcpReaderFor(wizard.project)}
              listingAccount={gcpSplit?.listingAccount}
              onSelect={(bucket) => { gcpBrowseTo(wizard.project, wizard.source, bucket, ''); }}
              // Per-tier Configure came for this one tier; ✕ is the way out.
              onSkip={wizard.source === 'daily' || gcpSourceMode !== undefined ? undefined : handleGcpSkip}
              onBack={handleBack}
              onRetry={() => { setGcpIdentityRefresh(n => n + 1); startGcpBucketStep(wizard.project, wizard.source); }}
            />
          )}
          {wizard.step === 'gcp-browse' && (
            <GcpBrowseStep
              state={wizard}
              // Both legs: Back-navigation lets the user re-pick daily after
              // hourly is already collected, and validateGcpSync rejects the
              // overlap in either direction.
              conflictsWith={(wizard.source === 'hourly' ? collectedPaths.daily : collectedPaths.hourly)
                || (targetProvider?.sync[wizard.source === 'hourly' ? 'daily' : 'hourly']?.bucket ?? '')}
              onNavigate={(prefix) => { gcpBrowseTo(wizard.project, wizard.source, wizard.bucket, prefix); }}
              onRetry={() => { setGcpIdentityRefresh(n => n + 1); gcpBrowseTo(wizard.project, wizard.source, wizard.bucket, wizard.prefix); }}
              onConfirm={handleGcpBrowseConfirm}
              // Per-tier Configure came for this one tier; ✕ is the way out.
              onSkip={wizard.source === 'daily' || gcpSourceMode !== undefined ? undefined : handleGcpSkip}
              onBack={handleBack}
            />
          )}
          {wizard.step === 'profile' && <ProfileStep state={wizard} onSelect={handleProfileSelect} onSkip={finish} onBack={handleBack} />}
          {wizard.step === 'beacon' && (
            <BeaconStep
              state={wizard}
              onApply={handleBeaconApply}
              onSkip={() => { browseTo(wizard.profile, wizard.source, wizard.bucket, ''); }}
              onBack={handleBack}
            />
          )}
          {wizard.step === 'bucket' && (
            <BucketStep
              state={wizard}
              onSelect={handleBucketSelect}
              onSkip={wizard.source === 'daily' ? undefined : handleBrowseSkip}
              onBack={handleBack}
              onRetry={() => { startBucketStep(wizard.profile, wizard.source); }}
              onCreateExports={wizard.source === 'daily' && !isSourceMode ? handleCreateExports : undefined}
            />
          )}
          {wizard.step === 'aws-create' && (
            <CreateExportsStep
              state={wizard}
              onChange={handleCreateExportsChange}
              onSave={handleSaveExportsTemplate}
              onQuickCreateOpened={() => { setWizard(prev => prev.step === 'aws-create' ? { ...prev, quickCreateOpened: true } : prev); }}
              onFileBackfill={handleFileBackfill}
              onDone={handleCreateExportsDone}
              onBack={handleBack}
            />
          )}
          {wizard.step === 'browse' && (
            <BrowseStep
              state={wizard}
              onNavigate={handleNavigate}
              onConfirm={handleBrowseConfirm}
              onSkip={wizard.source === 'daily' ? undefined : handleBrowseSkip}
              onBack={handleBack}
              onRetry={() => { browseTo(wizard.profile, wizard.source, wizard.bucket, wizard.prefix); }}
            />
          )}
          {wizard.step === 'confirm' && (
            <ConfirmStep
              state={wizard}
              providerNaming={{
                value: targetProviderName,
                fixed: providerNameFixed,
                checkTaken: mode === 'add',
                takenNames: existingProviders,
                onChange: (value) => { setProviderNameEdited(true); setProviderName(value); },
              }}
              // Only a same-cloud entry: a different-cloud one is refused by
              // the writer, so its values must not seed anything.
              existing={targetProvider}
              retention={{
                picks: retentionPicks,
                onPick: (tier, days) => { setRetentionPicks(prev => ({ ...prev, [tier]: days })); },
              }}
              optionalTiers={isSourceMode ? [] : optionalTiersFor(wizard, {
                gcpHourly: (project) => { startGcpBucketStep(project, 'hourly'); },
                awsTier: startBucketStep,
              })}
              onComplete={finish}
              onBack={handleBack}
            />
          )}
          {/* One panel for the whole GCP chain, in a fixed slot so it survives
              step changes instead of re-running gcloud on every click. The
              steps' Retry buttons bump it: the usual reason to retry is a
              sign-in that just changed who these identities are.
              Per-tier Configure names its provider, whose
              `impersonateServiceAccount` decides who downloads; any other GCP
              run creates or replaces one by a name not yet final, so it asks
              without one. */}
          {isGcpStep(wizard) && (
            <div className="mt-5">
              <GcpIdentityPanel
                context="wizard"
                refreshKey={gcpIdentityRefresh}
                providerName={gcpSourceMode === undefined ? undefined : initialProviderName}
                onSplitAccounts={setGcpSplit}
              />
            </div>
          )}
        </CardContent>
      </Card>
      {importOpen && (
        <ImportConfigDialog
          onClose={() => { setImportOpen(false); }}
          onApplied={finish}
        />
      )}
    </div>
  );
}
