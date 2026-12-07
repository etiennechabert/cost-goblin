import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import {
  launchAppWithCoverage,
  finishCoverage,
  clickNavButton,
  assertNoReactCrash,
  expectCloudSandboxed,
  ROOT,
} from './helpers.js';

/**
 * Layer 4 for the `focus` provider: a folder of FOCUS 1.2 files added to a
 * running workspace and synced, in a real Electron process.
 *
 * The wizard, the query engine's read of the folder and the sync worker's
 * rewrite all run as they do for a user: a folder needs no cloud, so there is
 * nothing to stub. The folder is a downloaded Azure Cost Management export,
 * laid out the way Azure writes one.
 */

let app: ElectronApplication;
let page: Page;
let exportDir = '';

test.beforeAll(async () => {
  exportDir = mkdtempSync(join(tmpdir(), 'cg-e2e-focus-folder-'));
  const runDir = join(exportDir, 'costgoblin', '20260501-20260531', 'run-1');
  mkdirSync(runDir, { recursive: true });
  copyFileSync(join(ROOT, 'packages', 'core', 'src', '__fixtures__', 'focus-1-2', 'samples', 'azure.csv'), join(runDir, 'part_0_0001.csv'));
  ({ app, page } = await launchAppWithCoverage());
});

test.afterAll(async () => {
  try {
    await finishCoverage(app, page, 'focus-folder');
  } finally {
    if (exportDir !== '') rmSync(exportDir, { recursive: true, force: true });
  }
});

test.describe('a folder of FOCUS files', () => {
  test('runs with cloud credential discovery sandboxed', async () => {
    // What "no cloud at all" below rests on.
    await expectCloudSandboxed(app);
  });

  test('joins as a provider and syncs with no cloud at all', async () => {
    await clickNavButton(page, 'Sync');
    await page.getByRole('button', { name: 'Add Provider' }).click();
    const wizard = page.getByRole('dialog', { name: 'Add provider' });
    await wizard.getByLabel('Set up from Azure').click();
    await wizard.getByLabel('Folder').fill(exportDir);
    await wizard.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(wizard.getByText('1 billing period (2026-05), 116 rows in 1 file')).toBeVisible({ timeout: 15_000 });
    // The sample is billed in euros, which a folder's amounts stay in.
    await expect(wizard.getByText(/These files are billed in EUR/)).toBeVisible();
    await expect(wizard.getByLabel('Provider name')).toHaveValue('azure-main');
    await wizard.getByRole('button', { name: 'Complete Setup' }).click();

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
