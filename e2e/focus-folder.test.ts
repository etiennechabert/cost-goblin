import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import {
  launchAppWithCoverage,
  finishCoverage,
  clickNavButton,
  analysisNavButton,
  ensureViewMode,
  assertNoReactCrash,
  copyOfConfigDir,
  expectCloudSandboxed,
  ROOT,
} from './helpers.js';

/**
 * Layer 4 for the `focus` provider: a workspace reading a folder of FOCUS 1.2
 * files, set up in the wizard and synced, in a real Electron process. A
 * workspace reads one source, so this one reads the folder alone.
 *
 * The wizard, the query engine's read of the folder and the sync worker's
 * rewrite all run as they do for a user: a folder needs no cloud, so there is
 * nothing to stub. The folder is a downloaded Azure Cost Management export,
 * laid out the way Azure writes one.
 */

let app: ElectronApplication;
let page: Page;
let exportDir = '';
let configDir = '';

test.beforeAll(async () => {
  exportDir = mkdtempSync(join(tmpdir(), 'cg-e2e-focus-folder-'));
  const runDir = join(exportDir, 'costgoblin', '20260501-20260531', 'run-1');
  mkdirSync(runDir, { recursive: true });
  copyFileSync(join(ROOT, 'packages', 'core', 'src', '__fixtures__', 'focus-1-2', 'samples', 'azure.csv'), join(runDir, 'part_0_0001.csv'));
  // The fixture workspace's config, with the folder as its one source. The
  // wizard below re-checks and saves it, as it does for a folder just set up.
  configDir = copyOfConfigDir();
  writeFileSync(join(configDir, 'costgoblin.yaml'), [
    'providers:',
    '  - name: azure-main',
    '    type: focus',
    '    sync:',
    '      daily:',
    `        bucket: ${JSON.stringify(exportDir)}`,
    '        retentionDays: 365',
    '      intervalMinutes: 60',
    'defaults:',
    '  periodDays: 30',
    '  costMetric: unblended_cost',
    '  lagDays: 1',
    '',
  ].join('\n'));
  ({ app, page } = await launchAppWithCoverage({ configDir }));
});

test.afterAll(async () => {
  try {
    await finishCoverage(app, page, 'focus-folder');
  } finally {
    if (exportDir !== '') rmSync(exportDir, { recursive: true, force: true });
    if (configDir !== '') rmSync(configDir, { recursive: true, force: true });
  }
});

test.describe('a folder of FOCUS files', () => {
  test('runs with cloud credential discovery sandboxed', async () => {
    // What "no cloud at all" below rests on.
    await expectCloudSandboxed(app);
  });

  test('is checked in the wizard and syncs with no cloud at all', async () => {
    await clickNavButton(page, 'Sync');
    await expect(page.getByRole('button', { name: 'Add Source' })).toBeVisible();
    await page.getByLabel('Provider azure-main').getByRole('button', { name: 'Configure daily' }).click();
    const wizard = page.getByRole('dialog', { name: 'Configure daily data source for azure-main' });
    await expect(wizard.getByLabel('Folder')).toHaveValue(exportDir);
    await expect(wizard.getByText('1 billing period (2026-05), 116 rows in 1 file')).toBeVisible({ timeout: 15_000 });
    // The sample is billed in euros, which a folder's amounts stay in.
    await expect(wizard.getByText(/These files are billed in EUR/)).toBeVisible();
    await wizard.getByRole('button', { name: 'Complete Setup' }).click();
    await expect(wizard).toHaveCount(0);

    const section = page.getByLabel('Provider azure-main');
    await expect(section).toBeVisible({ timeout: 15_000 });
    await expect(section.getByText('folder on this computer')).toBeVisible();
    await expect(section.getByText('Hourly')).toHaveCount(0);
    // The folder's one period is offered, already selected.
    await section.getByRole('button', { name: /^Read 1 / }).click({ timeout: 15_000 });
    await expect(section.getByText('Synced 1 files')).toBeVisible({ timeout: 30_000 });

    const dataDir = await app.evaluate(() => process.env['COSTGOBLIN_DATA_DIR'] ?? '');
    expect(readdirSync(join(dataDir, 'azure-main', 'raw', 'daily-2026-05'))).toEqual(['part-0.parquet']);
    await assertNoReactCrash(page);
  });

  test('leaves Findings out of the nav, saying why in Settings › Plugins, and keeps Commitments', async () => {
    // A FOCUS folder has no recommendations export (no Cost Optimization Hub)
    // and does carry commitment lines (CommitmentDiscount* are FOCUS columns).
    await ensureViewMode(page);
    await expect(analysisNavButton(page, 'Findings')).toHaveCount(0);
    await clickNavButton(page, 'Commitments');
    await expect(page.getByText('What your reservations and savings plans cover, what they save, and what goes unused.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Not available for this source')).toHaveCount(0);
    await clickNavButton(page, 'Plugins');
    await expect(page.getByRole('switch', { name: 'Findings' })).toBeDisabled();
    await expect(page.getByText(/this workspace's billing source has no such export/)).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Commitments' })).toBeEnabled();
    await assertNoReactCrash(page);
  });

  // Last: it takes the folder away from the provider synced above.
  test('says so when the folder goes missing, and keeps what was synced', async () => {
    rmSync(exportDir, { recursive: true, force: true });
    await clickNavButton(page, 'Trends');
    await clickNavButton(page, 'Sync');
    const section = page.getByLabel('Provider azure-main');
    await expect(section.getByRole('alert').getByText(/does not exist\. If it is on an external or network drive/)).toBeVisible({ timeout: 15_000 });
    await expect(section.getByText('May 2026')).toBeVisible();
    await expect(section.getByRole('button', { name: 'Configure daily' })).toBeVisible();
  });
});
