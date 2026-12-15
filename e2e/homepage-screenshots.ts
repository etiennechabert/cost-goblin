/**
 * Takes screenshots for the homepage (docs/screenshots/).
 * Run: npm run build --workspace=packages/desktop && npx tsx e2e/homepage-screenshots.ts
 *
 * COSTGOBLIN_SHOTS_DIR writes them somewhere else, to look at a run without
 * touching the committed images. COSTGOBLIN_SHOTS_ONLY=views or =budgets runs
 * one of the two launches.
 */
import { join } from 'node:path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { setup } from '../packages/core/src/__fixtures__/setup.js';
import { clickNavButton, closeApp, copyOfConfigDir, launchApp, ROOT } from './helpers.js';

const OUTPUT_DIR = process.env['COSTGOBLIN_SHOTS_DIR'] ?? join(ROOT, 'docs', 'screenshots');
mkdirSync(OUTPUT_DIR, { recursive: true });

const WIDTH = 1440;
const HEIGHT = 900;

/** "Today" for the budget shots: a day in the middle of the fixture's
 *  February, so the month is still running and the pages draw a forecast.
 *  The other shots keep launchApp's own clock, the day after the fixture
 *  window, where "Last month" is a whole month of data. */
const MID_MONTH_NOW = '2026-02-19T12:00:00Z';

async function settle(page: Page): Promise<void> {
  try {
    const loading = page.getByText('Loading', { exact: false }).first();
    await loading.waitFor({ state: 'hidden', timeout: 5000 });
  } catch { /* may never appear */ }
  await page.waitForTimeout(500);
}

/** `height` cuts the shot below a page that leaves the rest of the window
 *  empty. Only for a shot the landing page opens from a link: an `<img>`
 *  there declares 1440 by 900. */
async function shoot(page: Page, name: string, height = HEIGHT): Promise<void> {
  await page.screenshot({ path: join(OUTPUT_DIR, `${name}.png`), clip: { x: 0, y: 0, width: WIDTH, height } });
  console.log(`✓ ${name}.png`);
}

/** Off the charts and the rows: a pointer resting on one highlights it. */
async function parkPointer(page: Page): Promise<void> {
  await page.mouse.move(WIDTH / 2, 46);
  await page.waitForTimeout(300);
}

function leftNav(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Dashboards and analysis' });
}

async function openPage(page: Page, label: string): Promise<void> {
  await leftNav(page).getByRole('button', { name: label, exact: true }).click();
  await settle(page);
}

/** The fixture config, as a new user's workspace would look: no views.yaml,
 *  so the launch seeds the built-in dashboards, and the `system` tag under a
 *  label of its own (the fixture calls it "Service", like the built-in
 *  dimension, and the two would sit side by side in every filter bar). */
function screenshotConfigDir(): string {
  const dir = copyOfConfigDir(['views.yaml']);
  const dimensions = join(dir, 'dimensions.yaml');
  const text = readFileSync(dimensions, 'utf8');
  const relabelled = text.replace(/(tagName: system\n\s+label: )Service/, '$1Product');
  if (relabelled === text) throw new Error('dimensions.yaml: the system tag is no longer labelled "Service"');
  writeFileSync(dimensions, relabelled);
  return dir;
}

interface Session {
  readonly app: ElectronApplication;
  readonly page: Page;
  close(): Promise<void>;
}

async function openApp(env: Readonly<Record<string, string>> = {}): Promise<Session> {
  const configDir = screenshotConfigDir();
  let launched: ElectronApplication | undefined;
  try {
    // launchApp copies the config and data dirs to a temp root, so nothing a
    // shot clicks reaches the committed fixtures.
    const app = await launchApp({
      configDir,
      env,
      // Unpinned, the dashboards sidebar leaves the charts the whole width.
      stateFiles: { 'ui-preferences.json': JSON.stringify({ dashboardsSidebarPinned: false }) },
    });
    launched = app;
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.getByText('CostGoblin', { exact: true }).waitFor({ timeout: 10_000 });
    // An unpackaged build writes its git branch, or the branch's pull request,
    // under the app's name, where a release shows its version.
    await page.addStyleTag({ content: 'span[title^="Running from git branch"], a[title$=" — open on GitHub"] { display: none !important; }' });
    // Generous viewport so screenshots are crisp in the landing page.
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    return {
      app,
      page,
      async close() {
        await closeApp(app);
        rmSync(configDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    // No session for withApp to close: a launch that never showed its window
    // would stay open, and its copies of the fixtures would stay in $TMPDIR.
    await closeApp(launched);
    rmSync(configDir, { recursive: true, force: true });
    throw err;
  }
}

async function shootViews(session: Session): Promise<void> {
  const { page } = session;

  async function selectPreset(label: string) {
    const trigger = page.locator('button:has(svg.lucide-calendar)');
    await trigger.click();
    // The trigger may already display the preset label; the popover option is the last match.
    await page.getByText(label, { exact: true }).last().click();
    await settle(page);
  }

  async function openSettingsTab(label: string) {
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    if ((await gear.getAttribute('aria-expanded').catch(() => null)) !== 'true') await gear.click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: label, exact: true }).click();
    await page.waitForTimeout(150);
  }

  async function exitSettings() {
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    if ((await gear.getAttribute('aria-expanded').catch(() => null)) === 'true') await gear.click();
    await page.waitForTimeout(150);
  }

  // --- Cost Overview (default landing view, also used for hero) ---
  // App boots into the default custom view ("Cost Overview"). Wait for it to render,
  // then narrow the time range so the dashboard shows interesting data.
  await openPage(page, 'Home');
  await selectPreset('Last month');
  await parkPointer(page);
  await shoot(page, 'cost-overview');
  // The hero is the same view. Not with a service hovered: its legend row
  // grows by two lines and pushes the last row half out of the card.
  await shoot(page, 'hero-final-service');

  // --- Two more built-in dashboards, which open the hero gallery: what the
  // widgets can do beyond the overview's stacked bar and pies ---
  for (const [dashboard, name] of [
    ['Where the money goes', 'dashboard-money'],
    ['What changed', 'dashboard-what-changed'],
  ] as const) {
    await clickNavButton(page, dashboard);
    await page.getByRole('heading', { name: dashboard, exact: true }).first().waitFor({ timeout: 5000 });
    await settle(page);
    await page.waitForTimeout(800);
    await parkPointer(page);
    await shoot(page, name);
  }

  // --- Digest ---
  // The last whole week, against the one before: unusual days and movers.
  await openPage(page, 'Digest');
  await page.getByRole('button', { name: 'Previous week', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'W8 2026', exact: true }).waitFor({ timeout: 5000 });
  await settle(page);
  await parkPointer(page);
  await shoot(page, 'digest');

  // --- Views (dashboard builder) ---
  await openSettingsTab('Dashboards');
  await page.getByRole('heading', { name: 'Views', exact: true }).waitFor({ timeout: 5000 });
  await settle(page);
  await shoot(page, 'views');
  await exitSettings();

  // --- Trends ---
  await openPage(page, 'Trends');
  await page.getByText('Period-over-period comparison', { exact: false }).waitFor({ timeout: 5000 });
  await selectPreset('Last month');
  // Switch to the Service dimension for more data points
  await page.getByRole('button', { name: 'Service', exact: true }).click();
  await settle(page);
  // Lower thresholds to show more data
  const minDollar = page.locator('input[type="number"]').first();
  await minDollar.fill('1');
  await settle(page);
  const minPct = page.locator('input[type="number"]').nth(1);
  await minPct.fill('0');
  await minPct.blur();
  await settle(page);
  await parkPointer(page);
  await shoot(page, 'trends');

  // --- Commitments ---
  await openPage(page, 'Commitments');
  await page.getByText('What your reservations and savings plans cover', { exact: false }).waitFor({ timeout: 5000 });
  await selectPreset('Last month');
  await page.getByRole('group', { name: 'Effective savings rate' }).waitFor({ timeout: 10_000 });
  await settle(page);
  await parkPointer(page);
  await shoot(page, 'commitments');

  // --- Tags (Missing) ---
  await openPage(page, 'Tags');
  await page.getByText('without the selected allocation tag', { exact: false }).waitFor({ timeout: 5000 });
  await selectPreset('Last month');
  await parkPointer(page);
  await shoot(page, 'tags-missing');

  // --- Cost Optimization (Findings) ---
  await openPage(page, 'Findings');
  await page.getByText('cost optimization recommendations', { exact: false }).waitFor({ timeout: 5000 });
  await settle(page);
  await parkPointer(page);
  await shoot(page, 'cost-optimization');

  // --- Explorer ---
  await openPage(page, 'Explorer');
  await selectPreset('Last month');
  await parkPointer(page);
  await shoot(page, 'explorer');

  // --- Dimensions ---
  await openSettingsTab('Dimensions');
  await page.getByRole('heading', { name: 'Dimensions', exact: true }).waitFor({ timeout: 5000 });
  await settle(page);
  await shoot(page, 'dimensions');

}

async function shootBudgets(session: Session): Promise<void> {
  const { page } = session;

  await openPage(page, 'Budgets');
  await page.getByRole('heading', { name: 'Budgets', exact: true }).waitFor({ timeout: 5000 });

  // --- Suggest budgets: one per costliest service, from the last whole month ---
  await page.getByRole('button', { name: 'Suggest budgets', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Suggest budgets' });
  // Service is picked when the dialog opens.
  await dialog.getByText(/^From /).first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(300);
  await shoot(page, 'budgets-suggest');
  await dialog.getByRole('button', { name: /^Create \d+ budgets$/ }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
  await settle(page);
  await parkPointer(page);
  await shoot(page, 'budgets');

  // --- A budget as a chart: the month's spend, its forecast and the budget line ---
  await page.getByRole('button', { name: 'Chart Amazon Elastic Compute Cloud', exact: true }).click();
  await settle(page);
  await page.waitForTimeout(800);
  await parkPointer(page);
  // Full height: the landing page's hero and the Budgets plugin page show it
  // next to 1440 by 900 shots.
  await shoot(page, 'budgets-pacing');
}

/** One launch, closed whether its shots went through or not: a script that
 *  dies with the app open leaves a hidden Electron running. openApp closes a
 *  launch that fails before it has a session to hand over. */
async function withApp(env: Readonly<Record<string, string>>, shots: (session: Session) => Promise<void>): Promise<void> {
  const session = await openApp(env);
  try {
    await shots(session);
  } finally {
    await session.close();
  }
}

async function main() {
  console.log('Generating fixture data...');
  await setup();
  const only = process.env['COSTGOBLIN_SHOTS_ONLY'];
  // launchApp's own clock is the day after the fixture window (2026-03-02),
  // so presets align with the data (Jan–Feb 2026).
  if (only !== 'budgets') await withApp({}, shootViews);
  if (only !== 'views') await withApp({ COSTGOBLIN_NOW: MID_MONTH_NOW }, shootBudgets);
  console.log(`\nDone — screenshots saved to ${OUTPUT_DIR}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
