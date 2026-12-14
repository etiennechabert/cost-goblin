import { mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  launchAppWithCoverage,
  finishCoverage,
  clickNavButton,
  analysisNavButton,
  ensureViewMode,
  selectDatePreset,
  waitForQuerySettle,
  assertNoReactCrash,
  expectCloudSandboxed,
  screenshot,
  FIXTURE_CONFIG_DIR,
  FIXTURE_DATA_DIR,
} from './helpers.js';

/**
 * Layer 4 for #517: the app booted against a workspace whose source is a
 * Google Cloud export.
 *
 * Every other suite runs the AWS baseline config, so nothing below the API
 * boundary had ever seen a `type: gcp` entry survive config load → provider
 * listing → sync-id routing → query → render. The unit and DuckDB layers
 * cover the pieces; this covers them wired together in a real Electron
 * process.
 *
 * The config is the baseline's with its AWS source swapped for `gcp-main`,
 * which reads the synthetic tree's `gcp-main/` folder.
 */

const GCP_SOURCE = {
  name: 'gcp-main',
  type: 'gcp',
  sync: {
    daily: { bucket: 'gs://test-focus-export/focus/daily/', retentionDays: 365 },
    hourly: { bucket: 'gs://test-focus-export/focus/hourly/', retentionDays: 14 },
    intervalMinutes: 60,
  },
};

let app: ElectronApplication;
let page: Page;
let configDir: string;

/** Each test navigates for itself. Playwright shares one page across a
 *  describe block, so leaning on the previous test's position makes a failure
 *  anywhere cascade into unrelated ones. */
async function openDataSync(): Promise<void> {
  await clickNavButton(page, 'Sync');
  await expect(page.getByLabel('Provider gcp-main')).toBeVisible();
}

test.beforeAll(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'cg-e2e-gcp-config-'));
  cpSync(FIXTURE_CONFIG_DIR, configDir, { recursive: true });
  const configPath = join(configDir, 'costgoblin.yaml');
  const baseline: unknown = parseYaml(readFileSync(configPath, 'utf-8'));
  if (typeof baseline !== 'object' || baseline === null) throw new Error('the baseline costgoblin.yaml is not a mapping');
  writeFileSync(configPath, stringifyYaml({ ...baseline, providers: [GCP_SOURCE] }));
  ({ app, page } = await launchAppWithCoverage({ configDir, dataDir: FIXTURE_DATA_DIR }));
});

test.afterAll(async () => {
  await finishCoverage(app, page, 'gcp-provider');
  rmSync(configDir, { recursive: true, force: true });
});

test.describe('Google Cloud workspace', () => {
  test('boots and renders without a crash', async () => {
    // The settle only waits on widget slots already in the DOM, so it would
    // pass vacuously before the dashboard has rendered any.
    await expect(page.getByRole('heading', { name: 'Cost Overview' })).toBeVisible({ timeout: 15_000 });
    await waitForQuerySettle(page); // ends with assertNoReactCrash
    await screenshot(page, 'gcp-dashboard');
  });

  test('runs with cloud credential discovery sandboxed', async () => {
    // This suite is where the leak showed: launched with the runner's env, a
    // developer's real ADC let the app query `gs://test-focus-export` as them,
    // and the GCP card sat on "Checking Cloud Storage for available data..."
    // while it did. CI holds no credentials to leak, so this check is what
    // keeps a developer's run as credential-free as CI's.
    await expectCloudSandboxed(app);
  });

  test('Data & Sync shows the GCP source reading gs:// via ADC and offering hourly but not Cost Optimization', async () => {
    await openDataSync();
    const gcp = page.getByLabel('Provider gcp-main');
    await expect(gcp).toBeVisible();
    // No keyFile in the fixture config, so it must report Application Default
    // Credentials rather than an AWS profile name.
    await expect(gcp.getByText('application default credentials')).toBeVisible();
    await expect(gcp.getByText(/gs:\/\/test-focus-export/).first()).toBeVisible();

    // The exporter publishes an hourly grain, so that panel is real for GCP.
    // Cost Optimization has no GCP analogue and resolveBucketPath refuses that
    // tier, so offering the panel would be a button that can only error.
    await expect(gcp.getByText('Hourly', { exact: true })).toBeVisible();
    await expect(gcp.getByText('Cost Optimization', { exact: true })).toHaveCount(0);
  });

  test('shows who listing and downloads run as, finding credentials only in the sandbox', async () => {
    // Two gcloud reads (the visit, then Re-check), each allowed the panel's
    // full 15 s ceiling (GCLOUD_CONFIG_TIMEOUT_MS) on a slow runner.
    test.setTimeout(60_000);
    // The "Signed in as" panel reads the ADC location the Cloud Storage SDK
    // reads and runs `gcloud config list`. Sandboxed, that location is the
    // pinned, absent file — a panel naming anyone, or pointing anywhere but
    // the sandbox, would mean it read the developer's real credentials.
    await openDataSync();
    const panel = page.getByRole('region', { name: 'Signed in as (gcp-main)' });
    await expect(panel.getByText('Not signed in')).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText(/No file at .*cloud-sandbox/)).toBeVisible();
    // gcloud may or may not sit in a trusted location on the runner; when it
    // does, its config dir is the sandbox's empty one, so it has no account —
    // never one from the developer's gcloud.
    const gcloudAnswer = panel.getByText(/No active gcloud account|The gcloud CLI is not installed/);
    // A cold gcloud on a CI runner usually answers in 2-4 s but has run past
    // the panel's 15 s ceiling (this test failed at 20 s on 2026-10-12 and
    // 2026-10-15). Tolerate that once: the warm Re-check below must answer, so
    // a gcloud that hangs on every read still fails. The message is the
    // desktop's (gcp-identity.ts, 'timeout' case).
    await expect(gcloudAnswer.or(panel.getByText('Timed out waiting for gcloud.'))).toBeVisible();
    await expect(panel.getByText('Checking Google Cloud credentials…')).toHaveCount(0);

    await panel.getByRole('button', { name: 'Re-check' }).click();
    await expect(gcloudAnswer).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText('Not signed in')).toBeVisible();
    // Running gcloud against the sandbox config must not have minted a
    // credential store there.
    await expectCloudSandboxed(app);
  });

  test('reads the GCP source\'s spend', async () => {
    await clickNavButton(page, 'Explorer');
    // The synthetic fixture is Jan–Feb 2026; the default 30-day window is well
    // past it, so without widening the range everything reads $0.00 and the
    // assertion below would pass for the wrong reason.
    await selectDatePreset(page, 'Last 365 days');
    await waitForQuerySettle(page);

    await page.getByRole('button', { name: 'Service', exact: true }).first().click();
    await waitForQuerySettle(page);

    await expect(page.getByText('Compute Engine').first()).toBeVisible({ timeout: 15_000 });
    await assertNoReactCrash(page);
    await screenshot(page, 'gcp-explorer');
  });

  test('leaves Commitments and Findings out of the nav, saying why in Settings › Plugins', async () => {
    await ensureViewMode(page);
    await expect(analysisNavButton(page, 'Commitments')).toHaveCount(0);
    await expect(analysisNavButton(page, 'Findings')).toHaveCount(0);
    await clickNavButton(page, 'Plugins');
    await expect(page.getByRole('switch', { name: 'Commitments' })).toBeDisabled();
    await expect(page.getByText(/Google Cloud reports committed use discounts as credits/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('switch', { name: 'Findings' })).toBeDisabled();
    await ensureViewMode(page);
    await assertNoReactCrash(page);
  });

  // Last on purpose: Complete Setup rewrites this launch's costgoblin.yaml.
  test('re-running setup goes straight from daily to Confirm and keeps the tuned hourly retention', async () => {
    // The wizard's GCS discovery and its pre-save download check need
    // credentials, and this launch has none by design (see
    // expectCloudSandboxed). Stub just those channels in the main process;
    // everything after them — the Confirm step, the real setup:write-config
    // handler and the YAML it writes — runs as is. The check records what it
    // was asked, so the test can see it ran per tier as the right identity.
    await app.evaluate(({ ipcMain }) => {
      const checks: unknown[] = [];
      Reflect.set(globalThis, '__gcsDownloadChecks', checks);
      ipcMain.removeHandler('setup:verify-gcs-download');
      ipcMain.handle('setup:verify-gcs-download', (_event, params: unknown) => {
        checks.push(params);
        return { ok: true };
      });
      ipcMain.removeHandler('setup:list-gcs-buckets');
      ipcMain.handle('setup:list-gcs-buckets', () => ({ buckets: [{ name: 'test-focus-export' }] }));
      ipcMain.removeHandler('setup:browse-gcs');
      ipcMain.handle('setup:browse-gcs', (_event, params: { prefix: string }) => {
        const prefix = params.prefix.replace(/\/+$/, '');
        if (prefix === 'focus') {
          return { prefixes: ['daily', 'hourly'], folder: { kind: 'tier-parent', tiers: ['daily', 'hourly'] }, hasParquet: false, truncated: false };
        }
        if (prefix === '') return { prefixes: ['focus'], folder: { kind: 'unknown' }, hasParquet: false, truncated: false };
        return { prefixes: ['billing_period=2026-01'], folder: { kind: 'export', periods: ['2026-01'] }, hasParquet: true, truncated: false };
      });
    });

    const pickTier = async (tier: 'daily' | 'hourly'): Promise<void> => {
      await page.getByText('test-focus-export', { exact: true }).click();
      await page.getByLabel(/^Open folder focus\/?$/).click();
      await page.getByLabel(new RegExp(`^Open folder ${tier}\\/?$`)).click();
      await page.getByRole('button', { name: 'Use this location' }).click();
    };
    const confirm = page.getByRole('heading', { name: 'Confirm Setup' });
    const dailyRetention = page.getByRole('group', { name: 'Daily FOCUS export retention' });
    const hourlyRetention = page.getByRole('group', { name: 'Hourly FOCUS export retention' });

    await clickNavButton(page, 'General');
    await page.getByRole('button', { name: 'Run setup again' }).click();
    await page.getByLabel('Set up from Google Cloud').click();
    // gcp-main already exists and has no reader: re-running setup keeps it
    // reading as the user, rather than prefilling the default reader.
    await expect(page.locator('#gcp-reader')).toHaveValue('');
    await page.getByLabel('Google Cloud project').fill('test-project');
    await page.getByLabel('Google Cloud project').press('Enter');

    // Daily lands straight on Confirm, as on AWS — hourly is optional.
    await pickTier('daily');
    await expect(confirm).toBeVisible();
    await expect(hourlyRetention).toHaveCount(0);

    // ← Back is the way to the optional hourly tier. The fixture's gcp-main
    // keeps 14 days of it; the pickers used to start on the 30-day default.
    await dailyRetention.getByRole('button', { name: '2 years' }).click();
    await page.getByRole('button', { name: '← Back' }).click();
    await pickTier('hourly');
    await expect(confirm).toBeVisible();
    await expect(hourlyRetention.getByRole('button', { name: '14 days' })).toHaveAttribute('aria-pressed', 'true');
    // The daily pick survived the round trip.
    await expect(dailyRetention.getByRole('button', { name: '2 years' })).toHaveAttribute('aria-pressed', 'true');
    // Both tiers were checked for download as gcloud's own account before
    // Complete Setup unlocked.
    await expect(page.getByText('gcloud can download the export as your gcloud account')).toBeVisible();
    const checks = await app.evaluate((): unknown => {
      const recorded: unknown = Reflect.get(globalThis, '__gcsDownloadChecks');
      return recorded;
    });
    expect(checks).toEqual(expect.arrayContaining([
      { bucketPath: 'gs://test-focus-export/focus/daily/' },
      { bucketPath: 'gs://test-focus-export/focus/hourly/' },
    ]));
    await screenshot(page, 'gcp-rerun-confirm');
    await page.getByRole('button', { name: 'Complete Setup' }).click();
    await expect(confirm).toBeHidden();

    const runConfigDir = await app.evaluate(() => process.env['COSTGOBLIN_CONFIG_DIR'] ?? '');
    const written: unknown = parseYaml(readFileSync(join(runConfigDir, 'costgoblin.yaml'), 'utf-8'));
    expect(written).toMatchObject({
      providers: [
        {
          name: 'gcp-main',
          type: 'gcp',
          sync: {
            daily: { bucket: 'gs://test-focus-export/focus/daily/', retentionDays: 730 },
            hourly: { bucket: 'gs://test-focus-export/focus/hourly/', retentionDays: 14 },
          },
        },
      ],
    });
    await assertNoReactCrash(page);
  });
});
