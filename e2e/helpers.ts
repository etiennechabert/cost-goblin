import { expect, _electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import {
  cloudSandboxCredentialStores,
  cloudSandboxDirs,
  cloudSandboxEnv,
  cloudSandboxViolations,
} from '../packages/core/src/e2e-harness/cloud-sandbox.js';

export const ROOT = join(import.meta.dirname, '..');
// Not exported: launchElectron is the only thing that may start the app.
const DESKTOP_DIR = join(ROOT, 'packages', 'desktop');
export const SCREENSHOT_DIR = join(tmpdir(), 'costgoblin-e2e');
export const V8_DIR = join(tmpdir(), 'costgoblin-e2e-v8');
/** Where every launch's main process writes its V8 coverage. launchElectron
 *  sets NODE_V8_COVERAGE to it, so Node measures the main bundle from its
 *  first line and writes `coverage-<pid>-<time>-<thread>.json` as the app
 *  exits — no attach step, so none of attachCoverage's ordering applies.
 *  closeApp also flushes a dump just before quitting (flushMainCoverage), so
 *  a launch it has to SIGKILL keeps its coverage. A subdirectory, so the
 *  dumps can't be mistaken for the renderer shards `coverage-<shard>.json`
 *  beside it; globalSetup empties both. collect-coverage.ts converts them
 *  next to the renderer shards. */
export const MAIN_V8_DIR = join(V8_DIR, 'main');
/** Debug screenshots from {@link screenshot} are opt-in. Nothing reads them:
 *  CI doesn't upload SCREENSHOT_DIR, and the homepage images come from
 *  homepage-screenshots.ts, which takes its own. Taking them on every run
 *  cost a capture per call (~50 calls across the suites). */
const SCREENSHOTS = process.env['COSTGOBLIN_E2E_SCREENSHOTS'] === '1';
if (SCREENSHOTS) mkdirSync(SCREENSHOT_DIR, { recursive: true });
mkdirSync(V8_DIR, { recursive: true });

export const LOAD_TIMEOUT = 5_000;

/** The name main gives the DuckDB process, as `app.getAppMetrics()` lists it:
 *  QUERY_ENGINE_PROCESS_NAME in packages/desktop/src/main/duckdb-utility-process.ts.
 *  A copy, because that module imports Electron. */
export const QUERY_ENGINE_PROCESS_NAME = 'CostGoblin query engine';

export const FIXTURE_DATA_DIR = join(ROOT, 'packages', 'core', 'src', '__fixtures__', 'synthetic');
export const FIXTURE_CONFIG_DIR = join(ROOT, 'packages', 'core', 'src', '__fixtures__', 'config');

/** A throwaway copy of the active config dir, without the files in `skip`.
 *  Dimensions + data come from the active config, so widgets still populate.
 *  Leaving out `views.yaml` makes the launch seed the built-in dashboards.
 *  The caller removes the directory. */
export function copyOfConfigDir(skip: readonly string[] = []): string {
  const srcConfig = process.env['COSTGOBLIN_CONFIG_DIR'] ?? FIXTURE_CONFIG_DIR;
  const tmpConfig = mkdtempSync(join(tmpdir(), 'cg-seed-config-'));
  for (const entry of readdirSync(srcConfig)) {
    if (skip.includes(entry)) continue;
    const p = join(srcConfig, entry);
    if (statSync(p).isFile()) copyFileSync(p, join(tmpConfig, entry));
  }
  return tmpConfig;
}

/** Launch the Electron window hidden (`show: false`, see main.ts) unless the
 *  caller opts out with `COSTGOBLIN_HEADLESS=0`. A visible window steals focus
 *  from whatever the developer is doing and can be clicked or closed by
 *  accident mid-run, which corrupts the very interactions the suite is
 *  asserting on. Nothing needs it on screen: Playwright drives the renderer
 *  over CDP, `toBeVisible()` is DOM-based, and `page.screenshot()` captures a
 *  hidden window just fine.
 *
 *  Normalized rather than forwarded raw, because main.ts tests `=== '1'` and
 *  so treats every other value as "show". Passing the env through verbatim
 *  would make an empty string — what a YAML `env:` entry fed by an unset input
 *  produces — and the natural guesses `true`/`yes` all silently show the
 *  window, the opposite of what they read like. Only an explicit '0' opts out.
 *
 *  CI opts out (ci.yml sets '0'), because hiding costs a lot there and buys
 *  nothing. On Linux a never-shown window gets ~1-5 compositor frames per
 *  second, so requestAnimationFrame starves. Playwright's actionability checks
 *  wait on animation frames, so every click took 1-2s, and the suites ran ~8x
 *  slower than with the window shown on xvfb's virtual display, which nobody
 *  can see or click anyway. macOS keeps rendering a hidden window at full rate,
 *  so the hidden default stays fast for local runs. On a Linux desktop, run
 *  under `xvfb-run` with '0' rather than hidden.
 *
 *  See CLAUDE.md's Layer 4 section for the developer-facing version. */
export const HEADLESS = process.env['COSTGOBLIN_HEADLESS'] === '0' ? '0' : '1';

/** "Today" for every app launched by `launchApp`: the day after the fixture
 *  window (generate.ts pins 2026-01-01..2026-03-01), so relative presets like
 *  "Last 30 days" resolve to dates that actually hold fixture data. The app
 *  honours it via COSTGOBLIN_NOW in both processes: the renderer's Date is
 *  patched (packages/desktop/src/renderer/fake-clock.ts) and the main process
 *  hands handlers a pinned clock (IpcContext.now), so main-computed windows
 *  (tag discovery, baselines, retention) hold it too. */
export const FIXTURE_NOW = '2026-03-02T12:00:00Z';

// Per-launch temp root, keyed by the app it was created for, so closeApp can
// delete the throwaway fixture copy and cloud sandbox on teardown.
const RUN_ROOTS = new WeakMap<ElectronApplication, string>();

function cloudSandboxDir(runRoot: string): string {
  return join(runRoot, 'cloud-sandbox');
}

/** Best-effort removal for failure paths: an error here (EBUSY/EPERM while a
 *  killed process still holds files) must not replace the one being thrown. */
function removeQuietly(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    console.warn(`[e2e] could not remove ${dir}: ${String(err)}`);
  }
}

/** Spawn the app. This is the only `_electron` use in e2e/ — launchApp, the
 *  workspace suite and the diagnostics all come through here, and the policy
 *  test in packages/core/src/__tests__/e2e-cloud-sandbox.test.ts fails on any
 *  other. The env starts from `cloudSandboxEnv` (see cloud-sandbox.ts for why
 *  each variable is pinned), never from a bare `process.env`.
 *
 *  `inherited` is the env to sanitize, the runner's by default; the workspace
 *  suite passes a copy without the pinned-mode vars. `env` is the suite's own
 *  settings, layered on top — and the merged result is checked before the
 *  spawn, so an `env` that re-adds a cloud variable or blanks a pin throws here
 *  instead of silently reaching the app. The sandbox lives in `runRoot` (a
 *  fresh temp dir when omitted), which closeApp deletes: tear down with
 *  closeApp / finishCoverage. */
export async function launchElectron(options: {
  env: Readonly<Record<string, string>>;
  inherited?: Readonly<Record<string, string | undefined>>;
  runRoot?: string;
}): Promise<ElectronApplication> {
  const runRoot = options.runRoot ?? mkdtempSync(join(tmpdir(), 'costgoblin-e2e-run-'));
  try {
    const sandboxDir = cloudSandboxDir(runRoot);
    // Empty dirs (gcloud's config dir): the CLI finds no account in them. The
    // credential FILES the sandbox points at are deliberately never created.
    for (const dir of cloudSandboxDirs(sandboxDir)) mkdirSync(dir, { recursive: true });
    const env = {
      ...cloudSandboxEnv(options.inherited ?? process.env, sandboxDir),
      // Main-process coverage: Node records it from the bundle's first line
      // and writes the dump as the app exits — see MAIN_V8_DIR.
      NODE_V8_COVERAGE: MAIN_V8_DIR,
      ...options.env,
    };
    const violations = cloudSandboxViolations(env, sandboxDir);
    if (violations.length > 0) {
      throw new Error(`launchElectron: refusing to start the app with cloud credentials reachable:\n${violations.join('\n')}`);
    }
    const app = await _electron.launch({ args: [join(DESKTOP_DIR, 'out', 'main', 'main.js')], env });
    RUN_ROOTS.set(app, runRoot);
    return app;
  } catch (err) {
    // No app to hand closeApp, so nothing else would ever delete the root.
    removeQuietly(runRoot);
    throw err;
  }
}

/** Assert the running app can find no cloud credentials but the sandbox's
 *  (absent) ones. Reads the main process's live env — what every SDK call and
 *  every gcloud child inherits — rather than trusting what launchElectron
 *  passed, and checks that no credential store has appeared in the sandbox
 *  since (a sign-in completed mid-run would land there). */
export async function expectCloudSandboxed(app: ElectronApplication): Promise<void> {
  const runRoot = RUN_ROOTS.get(app);
  if (runRoot === undefined) throw new Error('expectCloudSandboxed: app was not started by launchElectron, or is already closed');
  const sandboxDir = cloudSandboxDir(runRoot);
  // Copied into a plain object: process.env is an exotic host object.
  const env = await app.evaluate(() => Object.fromEntries(Object.entries(process.env)));
  expect(cloudSandboxViolations(env, sandboxDir)).toEqual([]);
  expect(cloudSandboxCredentialStores(readdirSync(sandboxDir, { recursive: true, encoding: 'utf-8' }))).toEqual([]);
}

/** For the diagnostics in e2e/diag: the app on the developer's REAL local data
 *  and config (the pre-workspace macOS layout they were written against),
 *  still through launchElectron so ambient cloud credentials stay out. A
 *  credential that config names itself — a GCP `keyFile` — still applies.
 *  `env` is added to the launch (e.g. perf mode). */
export function launchLocalDataApp(env: Readonly<Record<string, string>> = {}): Promise<ElectronApplication> {
  const appSupport = join(homedir(), 'Library', 'Application Support', '@costgoblin', 'desktop');
  return launchElectron({
    env: {
      NODE_ENV: 'production',
      COSTGOBLIN_DATA_DIR: join(appSupport, 'data'),
      COSTGOBLIN_CONFIG_DIR: join(appSupport, 'config'),
      ...env,
    },
  });
}

export async function launchApp(overrides?: {
  configDir?: string;
  dataDir?: string;
  /** Extra env for this launch only (e.g. COSTGOBLIN_USER_DATA_DIR / COSTGOBLIN_MCP_PORT). */
  env?: Readonly<Record<string, string>>;
  /** Files to write into this launch's state dir before the app starts, keyed
   *  by file name (e.g. a `ui-preferences.json` carrying a saved setting). In
   *  pinned mode the state dir is the per-launch run root created below. */
  stateFiles?: Readonly<Record<string, string>>;
}): Promise<ElectronApplication> {
  const dataDir = overrides?.dataDir ?? process.env['COSTGOBLIN_DATA_DIR'] ?? FIXTURE_DATA_DIR;
  const configDir = overrides?.configDir ?? process.env['COSTGOBLIN_CONFIG_DIR'] ?? FIXTURE_CONFIG_DIR;
  // Pinned mode writes app state NEXT TO the data dir (stateDir =
  // dirname(dataDir), see desktop's workspace-env.ts) and edits config in
  // place, so launching straight against the committed fixtures dirties the
  // repo — that's how __fixtures__/explorer-preferences.json ended up
  // committed. Copy both dirs into a throwaway root per launch: state lands
  // there, and no test click ("Delete All Data", the config editors) can
  // reach the committed files.
  const runRoot = mkdtempSync(join(tmpdir(), 'costgoblin-e2e-run-'));
  const runDataDir = join(runRoot, 'data');
  const runConfigDir = join(runRoot, 'config');
  try {
    cpSync(dataDir, runDataDir, { recursive: true });
    cpSync(configDir, runConfigDir, { recursive: true });
    for (const [name, content] of Object.entries(overrides?.stateFiles ?? {})) {
      writeFileSync(join(runRoot, name), content);
    }
  } catch (err) {
    removeQuietly(runRoot);
    throw err;
  }
  return launchElectron({
    runRoot,
    env: {
      NODE_ENV: 'production',
      COSTGOBLIN_E2E: '1',
      COSTGOBLIN_HEADLESS: HEADLESS,
      COSTGOBLIN_NOW: process.env['COSTGOBLIN_NOW'] ?? FIXTURE_NOW,
      COSTGOBLIN_DATA_DIR: runDataDir,
      COSTGOBLIN_CONFIG_DIR: runConfigDir,
      ...overrides?.env,
    },
  });
}

/** Write the main process's coverage so far into MAIN_V8_DIR, before the
 *  quit that might wedge. Node writes the NODE_V8_COVERAGE dump only as the
 *  process exits, so a launch closeApp has to SIGKILL would otherwise lose
 *  all of its main-process coverage — and a verification shard, which
 *  harvests no renderer coverage, would upload nothing and fail CI's
 *  fail-closed merge on a quit flake. `takeCoverage` writes a dump now and
 *  restarts the counters, so the exit dump holds only the quit itself; the
 *  collector merges the two. Best-effort: a failure costs coverage, never the
 *  suite. */
async function flushMainCoverage(app: ElectronApplication): Promise<void> {
  // A test that quit the app itself already got its exit dump. Playwright
  // throws from process() once it has seen the app close, so that counts too.
  let exited: boolean;
  try {
    const child = app.process();
    exited = child.exitCode !== null || child.signalCode !== null;
  } catch {
    exited = true;
  }
  if (exited) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      app.evaluate(() => {
        process.getBuiltinModule('node:v8').takeCoverage();
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error('timed out after 5s')); }, 5_000);
      }),
    ]);
  } catch (err) {
    console.warn(`[coverage] could not flush main-process coverage before closing: ${String(err)}`);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Close, but never let a stalled Electron exit fail a suite. Under system
 *  load the process occasionally wedges on quit behind boot-time DuckDB work
 *  (a known flake); after 15s give up and SIGKILL. Per-launch state is a
 *  throwaway temp dir, and the main-process coverage was flushed before the
 *  quit, so a hard kill loses nothing. Never call a bare app.close()
 *  instead, so the guard covers the DuckDB-heavy shards too, and so the
 *  per-launch fixture copy is removed rather than leaked into $TMPDIR.
 *  Covered suites get this for free via {@link finishCoverage}. */
export async function closeApp(app: ElectronApplication | undefined): Promise<void> {
  // Tolerate undefined: a suite whose beforeAll threw before assigning still
  // runs afterAll, and a TypeError from teardown would replace the real error.
  if (app === undefined) return;
  await flushMainCoverage(app);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closed = await Promise.race([
    app.close().then(() => true, () => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(false); }, 15_000); }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (!closed) app.process().kill('SIGKILL');
  const runRoot = RUN_ROOTS.get(app);
  if (runRoot !== undefined) {
    RUN_ROOTS.delete(app);
    rmSync(runRoot, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// V8 coverage
// ---------------------------------------------------------------------------

/** Harvested V8 records per covered page, so no suite has to hand-carry an
 *  `allCoverage` array between its attach, collect and write calls. */
interface CoverageSession {
  entries: unknown[];
  collected: boolean;
}
const COVERAGE = new WeakMap<Page, CoverageSession>();

/**
 * Attach V8 coverage to a freshly opened window.
 *
 * **Call this immediately after `app.firstWindow()`, before any other await.**
 * That ordering is load-bearing, and getting it wrong fails loudly nowhere —
 * it silently skews the shard instead:
 *
 * CDP's `Profiler.startPreciseCoverage` only counts execution after it takes
 * effect, so every await in the gap is a window in which the renderer's
 * deferred module bundle can run. Functions that ran pre-attach are ABSENT
 * from V8's report, not reported as zero — and v8-to-istanbul is subtractive,
 * starting every line at "covered" and zeroing it only when a count-0 range
 * says so. A file V8 never mentioned therefore came out at 100%. Since Sonar
 * unions the shards, one lost race lifted the whole project number: this is
 * what made main's coverage saw-tooth between ~66% and ~82% (#556). The
 * `toHaveTitle('CostGoblin')` check was the specific culprit — the title is
 * static HTML, so it can resolve before the bundle executes. The published
 * report now comes from ast-v8-to-istanbul, which gives code missing from
 * V8's report the count of the range around it — 0 when nothing around it is
 * reported either — rather than 1; the collector still converts with
 * v8-to-istanbul too, for the audit that catches the inflation.
 *
 * Returning the page lets the invariant be expressed as a single expression
 * with no room for an await in the gap:
 *
 * ```ts
 * page = await attachCoverage(await app.firstWindow());
 * ```
 *
 * Prefer {@link launchAppWithCoverage}, which does the whole dance. Reach for
 * this only when the suite must make its own {@link launchElectron} call (see
 * workspaces.test.ts, which deliberately launches without the pinned-mode env
 * vars). Do not add a bare `startJSCoverage` call site — the ordering lived as
 * a hand-copied comment in six suites and three of them drifted.
 *
 * Be honest about how much this enforces. Taking a `Page` means
 * `firstWindow()` → something slow → `attachCoverage(page)` still type-checks
 * and still skews the shard; the helpers make the right order the easy one,
 * they do not make the wrong one unwriteable. Nor does any signature close the
 * residual race — `startJSCoverage` is itself an async CDP round-trip against
 * the renderer's `loadFile`. Genuinely retiring the invariant means gating the
 * renderer (defer `loadFile` behind a `COSTGOBLIN_E2E` handshake) or asserting
 * at runtime that the bundle has not executed yet. Until then the backstop is
 * the fail-closed guard in collect-coverage.ts, which catches gross inflation
 * but not a partial one.
 */
export async function attachCoverage(page: Page): Promise<Page> {
  // `app.firstWindow()` returns the same Page object every time, so a second
  // attach would reset the session and silently discard whatever a mid-test
  // collectCoverage had already harvested. Refuse instead.
  if (COVERAGE.has(page)) {
    console.warn('[coverage] attachCoverage called twice for one page — keeping the existing session');
    return page;
  }
  // Register before awaiting, so collect/write still find a (possibly empty)
  // session if the attach itself fails.
  COVERAGE.set(page, { entries: [], collected: false });
  try {
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
  } catch (err) {
    // Coverage must never fail a suite, but a silent miss hides a broken
    // pipeline for the whole shard — leave a trace in the runner log.
    console.warn(`[coverage] startJSCoverage unavailable: ${String(err)}`);
  }
  return page;
}

/** Launch the app, attach coverage in the one correct order, and confirm the
 *  window is really the app. The standard suite opening — see
 *  {@link attachCoverage} for why the ordering inside cannot be rearranged. */
export async function launchAppWithCoverage(
  overrides?: { configDir?: string; dataDir?: string; stateFiles?: Readonly<Record<string, string>> },
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp(overrides);
  // Everything past this point can throw (firstWindow times out, the title
  // assert fails) — and callers assign via destructuring, so a throw leaves
  // them holding `undefined` with no way to close what we just spawned. Own
  // the cleanup here rather than orphaning an Electron process and its
  // fixture copy for the rest of the run.
  try {
    const page = await attachCoverage(await app.firstWindow());
    await expect(page).toHaveTitle('CostGoblin');
    return { app, page };
  } catch (err) {
    await closeApp(app);
    throw err;
  }
}

/** Stop profiling and harvest the records into the page's session.
 *
 *  Idempotent, so a suite whose last test quits the app can harvest early
 *  (while the renderer is still alive) and let the normal teardown no-op
 *  rather than warn against a dead page. The flag is set only after a
 *  SUCCESSFUL harvest: latching it up front would mean one transient
 *  "Target closed" on the early call permanently disables the teardown
 *  fallback, and the shard would be silently lost. */
export async function collectCoverage(page: Page): Promise<void> {
  const session = COVERAGE.get(page);
  if (session === undefined) {
    console.warn('[coverage] collectCoverage on a page that never attached — shard will be empty');
    return;
  }
  if (session.collected) return;
  try {
    const coverage = await page.coverage.stopJSCoverage();
    session.entries.push(...coverage);
    session.collected = true;
  } catch (err) {
    // Same trade-off as attachCoverage: swallow, but never silently. Leaving
    // `collected` false lets the teardown fallback try once more.
    console.warn(`[coverage] stopJSCoverage failed: ${String(err)}`);
  }
}

function writeCoverage(shardName: string, page: Page): void {
  const target = join(V8_DIR, `coverage-${shardName}.json`);
  const entries = COVERAGE.get(page)?.entries ?? [];
  try {
    if (entries.length === 0) {
      // Say so, and clear any same-named file from an earlier run: V8_DIR is a
      // stable path, so a silent no-write would let collect-coverage.ts pick up
      // stale records and report them as this run's measurement.
      console.warn(`[coverage] no records harvested for '${shardName}' — writing no shard`);
      rmSync(target, { force: true });
      return;
    }
    writeFileSync(target, JSON.stringify(entries));
  } catch (err) {
    // Coverage must never fail a suite — the sibling helpers both hold this
    // line, and a full or read-only $TMPDIR must not turn a green shard red.
    console.warn(`[coverage] writing shard '${shardName}' failed: ${String(err)}`);
  }
}

/** The standard suite teardown: harvest, persist, close.
 *
 *  Write before close is deliberate. `writeCoverage` is synchronous, while
 *  `closeApp` can burn 15s on a wedged quit and then rmSync the run root — if
 *  either throws, a shard persisted afterwards would never exist and the whole
 *  shard's coverage would be lost. The `finally` keeps that ordering without
 *  letting it strand an Electron process: losing a shard costs one number in
 *  the report, leaving the app running wedges the whole runner. */
export async function finishCoverage(
  app: ElectronApplication | undefined,
  page: Page | undefined,
  shardName: string,
): Promise<void> {
  try {
    // Both may be undefined when beforeAll threw before assigning them;
    // afterAll still runs, and teardown must not bury that original error.
    if (page !== undefined) {
      await collectCoverage(page);
      writeCoverage(shardName, page);
      // Match closeApp's discipline with RUN_ROOTS: the harvested records are
      // multi-megabyte, and the suite's module-level `page` keeps the key —
      // and so the entries — reachable for the rest of the run otherwise.
      COVERAGE.delete(page);
    }
  } finally {
    await closeApp(app);
  }
}

/** Save a debug PNG to SCREENSHOT_DIR, only when COSTGOBLIN_E2E_SCREENSHOTS=1. */
export async function screenshot(page: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

export async function assertNoReactCrash(page: Page): Promise<void> {
  const crashed = await page.getByText('Something went wrong').isVisible().catch(() => false);
  if (crashed) {
    const detail = await page.locator('text=/Rendered|Error|Cannot/').first().textContent().catch(() => 'unknown');
    throw new Error(`React error boundary fired: ${detail ?? 'unknown'}`);
  }
}

/** Runs in the renderer (serialized by page.evaluate — no outer references).
 *  What still keeps the dashboard from being settled, one entry per blocker
 *  (empty when settled):
 *  - an in-viewport widget slot that hasn't mounted yet;
 *  - a mounted slot still loading: CoinRainLoader's `<output>`, or a plain
 *    "Loading …" line like the baseline widget's. Mounted slots count wherever
 *    they are — the scheduler also mounts slots up to 400px below the fold,
 *    and tests read those (the overview's breakdown table). Slots further down
 *    stay deferred until scrolled to, so they can't be waited on;
 *  - the rollup-building overlay, which stands in for every slot while the
 *    rollup for the range is computed.
 *  Read twice 100ms apart, so a slot mounting between the reads (its loader
 *  not painted yet) can't pass on one lucky read. A page with no slots and no
 *  overlay (every non-dashboard view) needs only the first. */
async function unsettledWidgets(): Promise<string[]> {
  const read = (): string[] => {
    const blockers = [...document.querySelectorAll('h3')].some(h => h.textContent === 'Preparing your cost data')
      ? ['rollup-building overlay']
      : [];
    for (const slot of document.querySelectorAll('[data-widget-id]')) {
      const id = slot.getAttribute('data-widget-id') ?? '(unnamed)';
      if (slot.getAttribute('data-widget-state') === 'mounted') {
        if (slot.querySelector('output') !== null || /\bLoading\b/.test(slot.textContent ?? '')) blockers.push(`${id}: loading`);
        continue;
      }
      const box = slot.getBoundingClientRect();
      if (box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth) {
        blockers.push(`${id}: not mounted`);
      }
    }
    return blockers;
  };
  const first = read();
  if (first.length === 0 && document.querySelector('[data-widget-id]') === null) return first;
  await new Promise(resolve => { setTimeout(resolve, 100); });
  return [...new Set([...first, ...read()])];
}

export async function waitForQuerySettle(page: Page): Promise<void> {
  // Wait for any "Loading" text to disappear, or time out gracefully.
  // Views may show errors instead of data — that's fine, we just need the query cycle to finish.
  try {
    await expect(page.getByText('Loading', { exact: false }).first()).toBeHidden({ timeout: LOAD_TIMEOUT });
  } catch {
    // Loading text might never have appeared (instant response or error)
  }
  // Then the dashboard widgets. A failed evaluate (a reload destroying the
  // context mid-poll) is retried rather than failing the poll outright.
  await expect.poll(
    () => page.evaluate(unsettledWidgets).catch((err: unknown) => [`page not ready: ${String(err)}`]),
    { message: 'dashboard widgets settled (slots mounted, no loader, no rollup overlay)', timeout: 20_000, intervals: [100] },
  ).toEqual([]);
  // catch React crashes that happened during query/render cycle
  await assertNoReactCrash(page);
}

/** The Cost Scope preview histogram's day bars (title "<date>\nkept: …").
 *  Scoped to the visible card: at lg+ the preview renders twice (a hidden
 *  mobile copy plus the sticky aside). */
export function costScopePreviewBars(page: Page): Locator {
  return page.getByTestId('cost-scope-preview').filter({ visible: true }).locator('div[title*="kept:"]');
}

/** Wait for the Cost Scope preview's debounced first load to paint fixture
 *  data. Its default period ("Last 30 days") resolves on the pinned clock, so
 *  it always covers fixture days: an empty preview fails here rather than
 *  passing as "settled". */
export async function waitForCostScopePreview(page: Page): Promise<void> {
  await expect(costScopePreviewBars(page).first()).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect(page.getByTestId('preview-loading')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
  await assertNoReactCrash(page);
}

export async function hasVisibleData(page: Page): Promise<boolean> {
  // Check if there are any table rows with dollar amounts
  const dollarCells = page.locator('.tabular-nums');
  const count = await dollarCells.count();
  if (count === 0) return false;
  const text = await dollarCells.first().textContent();
  return text !== null && text.includes('$') && !text.includes('$0.00');
}

/** Assert the current view has loaded real dollar data, retrying until the
 *  cost cells actually paint. Past its page-wide "Loading" wait,
 *  `waitForQuerySettle` only tracks dashboard widget slots, and the analysis
 *  views (Trends, Tags) hold none — a query they start after that wait can
 *  still be in flight when it returns. Poll rather than snapshotting
 *  `hasVisibleData` once. */
export async function expectVisibleData(page: Page): Promise<void> {
  await expect.poll(() => hasVisibleData(page), { timeout: LOAD_TIMEOUT }).toBe(true);
}

// The settings rework split the app into "view mode" (looking at cost data) and
// "setting mode" (a full-canvas SettingsShell behind a single gear). Tests reach
// for a page by its historical name; clickNavButton hides where it now lives:
//
// - View-mode pages (Digest/Trends/Findings/Commitments/Tags/Explorer + custom dashboards) live in
//   the top-bar nav / Dashboards sidebar, only visible while NOT in setting mode.
// - Configuration pages are tabs in the settings rail, reached by opening the
//   gear ("Settings") and clicking the tab by its registry label.
const DIRECT_NAV = new Set(['Digest', 'Trends', 'Findings', 'Commitments', 'Tags', 'Explorer', 'Dashboards', 'Home']);
// Historical test name → settings rail tab label. (Views Editor is now the
// "Dashboards" tab; Sync is the "Data & Sync" tab.)
const SETTINGS_ITEMS: Record<string, string> = {
  'Cost Scope': 'Cost Scope',
  'Dimensions': 'Dimensions',
  'Views Editor': 'Dashboards',
  'AI Assistant': 'AI Assistant',
  'Sync': 'Data & Sync',
  'General': 'General',
  'Share': 'Share',
  'Import': 'Import',
  'Performance': 'Performance',
  'Workspaces': 'Workspaces',
  'Plugins': 'Plugins',
};
const NAV_ALIASES: Record<string, string> = { Views: 'Views Editor' };
// Both top-bar <nav> elements have aria-labels — scope direct-nav lookups
// to them so we never pick up a same-named button living inside a view
// (e.g. "Sync region names" in DataManagement, "Trends" in some chart).
const LEFT_NAV_LABEL = 'Dashboards and analysis';
const RIGHT_NAV_LABEL = 'Sync and settings';
export const SETTINGS_NAV_LABEL = 'Settings sections';
const NAV_SIDE: Record<string, 'left' | 'right'> = {
  Digest: 'left', Trends: 'left', Findings: 'left', Commitments: 'left', Tags: 'left', Explorer: 'left',
  Dashboards: 'left', Home: 'left',
};

/** The top bar's button for an analysis page, whether or not it is there:
 *  named by its label, or by its label and ", new findings" while the page
 *  holds news. A substring match would also find "Digest, new findings"
 *  when asked for Findings. */
export function analysisNavButton(page: Page, name: string): ReturnType<Page['getByRole']> {
  const label = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return topNav(page, 'left').getByRole('button', { name: new RegExp(`^${label}(?:, new findings)?$`) });
}

function topNav(page: Page, side: 'left' | 'right'): ReturnType<Page['getByRole']> {
  return page.getByRole('navigation', { name: side === 'left' ? LEFT_NAV_LABEL : RIGHT_NAV_LABEL });
}

function settingsGear(page: Page): ReturnType<Page['getByRole']> {
  return topNav(page, 'right').getByRole('button', { name: 'Settings', exact: true });
}

/** Enter setting mode (open the gear) if not already in it. Idempotent: the gear
 *  reflects its state via aria-expanded, so we never accidentally toggle out. */
export async function openSettings(page: Page): Promise<void> {
  const gear = settingsGear(page);
  const expanded = await gear.getAttribute('aria-expanded').catch(() => null);
  if (expanded !== 'true') await gear.click();
}

/** Return to view mode if currently in setting mode. Idempotent. */
export async function ensureViewMode(page: Page): Promise<void> {
  const gear = settingsGear(page);
  const expanded = await gear.getAttribute('aria-expanded').catch(() => null);
  if (expanded === 'true') await gear.click();
}

/** The dashboards sidebar, shown beside an open dashboard. Leaves setting mode
 *  and, from any other page, opens the last dashboard with the top-bar button. */
export async function openDashboardsSidebar(page: Page): Promise<Locator> {
  await ensureViewMode(page);
  const sidebar = page.getByRole('navigation', { name: 'Dashboards', exact: true });
  if (!(await sidebar.isVisible())) {
    await topNav(page, 'left').getByRole('button', { name: 'Dashboards', exact: true }).click();
  }
  await expect(sidebar).toBeVisible();
  return sidebar;
}

export async function clickNavButton(page: Page, name: string): Promise<void> {
  const resolved = NAV_ALIASES[name] ?? name;
  const railLabel = SETTINGS_ITEMS[resolved];
  if (railLabel !== undefined) {
    await openSettings(page);
    await page.getByRole('navigation', { name: SETTINGS_NAV_LABEL })
      .getByRole('button', { name: railLabel, exact: true }).click();
    return;
  }
  // View-mode target — leave setting mode first so the top-bar nav is on
  // screen.
  await ensureViewMode(page);
  if (DIRECT_NAV.has(resolved)) {
    const side = NAV_SIDE[resolved] ?? 'left';
    await topNav(page, side).getByRole('button', { name: resolved, exact: false }).first().click();
    return;
  }
  // Custom dashboard — listed in the sidebar beside an open dashboard.
  const sidebar = await openDashboardsSidebar(page);
  await sidebar.getByRole('button', { name: resolved, exact: true }).click();
}

export async function navigateTo(page: Page, buttonName: string, headingName: string): Promise<void> {
  await clickNavButton(page, buttonName);
  await expect(page.getByRole('heading', { name: headingName, exact: true })).toBeVisible({ timeout: 5000 });
  await waitForQuerySettle(page);
}

export async function navigateToText(page: Page, buttonName: string, visibleText: string): Promise<void> {
  await clickNavButton(page, buttonName);
  await expect(page.getByText(visibleText, { exact: false }).first()).toBeVisible({ timeout: 5000 });
  await waitForQuerySettle(page);
}

/** Open the date picker popover and click a preset by label. */
export async function selectDatePreset(page: Page, presetLabel: string): Promise<void> {
  // The trigger is a button containing a calendar icon + current label + chevron
  const trigger = page.locator('button:has(svg.lucide-calendar)');
  await trigger.click();
  // Inside the popover, click the preset text
  await page.getByText(presetLabel, { exact: true }).click();
}
