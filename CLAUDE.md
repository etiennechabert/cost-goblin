# CostGoblin — Development Instructions

> Read `SPEC.md` for the full product specification. This file tells you HOW to work. The spec tells you WHAT to build.

## Project Overview

CostGoblin is a desktop app (Electron + TypeScript + DuckDB) for cloud cost visibility. It syncs billing data from S3, stores it locally as Parquet, and queries it with DuckDB. See `SPEC.md` for full architecture and features.

## Monorepo Structure

```
costgoblin/
  data/                     # .gitignore'd — real Parquet data for development only
  packages/
    core/                   # @costgoblin/core — pure TypeScript, no framework deps
    desktop/                # Electron shell — imports @costgoblin/core
    ui/                     # @costgoblin/ui — shared React components
    mcp/                    # @costgoblin/mcp — opt-in local MCP server exposing cost tools to AI assistants
    plugins/                # @costgoblin/plugins — one folder per plugin, holding all its layers (every plugin)
    web-backend/            # (Future) server — imports @costgoblin/core
  e2e/                      # Playwright suites, one CI shard per file
  workers/signup/           # Cloudflare Worker behind costgoblin.com's launch-notification form (own lockfile)
  scripts/                  # ci/ policy tests, build/ packaging, aws-exports/ template, gcp-focus-exporter/ (own lockfile)
  docs/                     # costgoblin.com website (incl. the GDPR privacy.html) and design docs
  .gitar/                   # Gitar AI-review config: review guidance, rules, risk and auto-apply policy
  .claude/                  # Claude Code project config: shared skills, settings.json and the hooks it runs
```

**Package dependency rules:**
- `core` has ZERO dependency on `desktop`, `ui`, or any framework; from `plugins` it loads each plugin's `api.ts` (pure data, types only from core) for `COST_API_CHANNELS`, and nothing else
- `ui` depends on `core` (for types only — never imports query/sync logic directly) and on the plugins' `ui/` layers
- `mcp` depends on `core` and on the plugins' `mcp/` layers
- `desktop` depends on `core`, `ui`, `mcp` and the plugins' `main/` layers
- `plugins` holds each plugin's layers in `src/<plugin>/`: `api.ts` (its `CostApi` slice, channels and the types that cross processes), `core/` (no framework), `ui/`, `main/` (IPC handlers) and `mcp/` (tools). Each layer keeps its host package's rules, which `eslint.config.js` enforces per folder, and reaches the host only through that package's plugin kit (`@costgoblin/ui/plugin-kit`, `@costgoblin/desktop/plugin-kit`, `@costgoblin/mcp/plugin-kit`). The hosts import the plugins back (the page registry, `HANDLER_MODULES`, `PLUGIN_TOOLSETS`, `COST_API_CHANNELS`), so nothing a kit reaches may import `@costgoblin/plugins`: `packages/plugins/src/__tests__/import-graph.test.ts` fails on such a cycle. A plugin's tests sit in its layer's `__tests__/`, with other packages' test helpers from their `/testing` export. The desktop kit is one barrel that loads the main process's modules, Electron and Sentry's SDK with them: a plugin's pure helper takes what it needs from core rather than the kit, and a test of a module that imports a value from the kit (a type import loads nothing) mocks `electron` and `@sentry/electron/main` with the fakes `@costgoblin/desktop/testing` exports
- `web-backend` (future) depends on `core` only

## Commands

```bash
# Verify everything — run after EVERY change
npm run check              # tsc --noEmit (packages and e2e/) + eslint + vitest run

# Per-package work
cd packages/core && npm run check     # core only
cd packages/ui && npm run check       # UI only (uses mock CostApi)
cd packages/desktop && npm run check  # desktop only
cd packages/desktop && npm run dev    # launch Electron in dev mode with hot reload

# Tests
npx vitest run                        # all tests
npx vitest run packages/core          # core tests only
npx vitest run <specific-file>        # single test file (fastest iteration)

# Fixtures
npx tsx packages/core/src/__fixtures__/generate.ts --profile    # profile real data
npx tsx packages/core/src/__fixtures__/generate.ts --generate   # create synthetic fixtures
npx tsx packages/core/src/__fixtures__/focus-1-2/write-samples.ts  # regenerate the committed AWS/Azure/GCP FOCUS 1.2 samples

# Website
npx tsx scripts/build/site/plugin-pages.mjs   # re-render costgoblin.com's plugin pages (docs/plugins/) after a manifest or content change
```

## Development Workflow

Follow this sequence for EVERY feature:

```
1. Read the relevant SPEC.md section
2. Write types first (interfaces, branded types, discriminated unions)
3. Run: tsc --noEmit → fix type errors
4. Write tests for the expected behavior
5. Run: vitest run <test-file> → see tests fail (red)
6. Write the implementation
7. Run: vitest run <test-file> → see tests pass (green)
8. Run: npm run check → full verification (MUST pass before moving on)
9. If working on UI: npm run dev in desktop/ to visually verify
10. After pushing & opening the PR (as a draft) — close the review loop (see "After pushing"):
    - Run `/code-review xhigh --fix` yourself (via the `Skill` tool), review the fixes it applies, re-run npm run check, and push them
    - Comment on the PR that the review ran, then mark the PR ready for review (never before)
    - Address every sentry[bot] review comment on the PR
    - Reply to every gitar-bot[bot] finding, whether you agree with it or not
    - Read SonarCloud's new issues on the PR (even when its gate passes) and fix the valid ones
```

## TypeScript Rules — STRICTLY ENFORCED

**tsconfig base:**
- `strict: true`
- `noUncheckedIndexedAccess: true`
- `exactOptionalPropertyTypes: true`
- `noImplicitReturns: true`
- `noFallthroughCasesInSwitch: true`

**BANNED — never use these, fix the design instead:**
- `any` type → use `unknown` and narrow, or define a proper type
- `@ts-ignore` and `@ts-expect-error` → fix the type error
- `as` type assertions → use type guards and discriminated unions
- Non-null assertions (`!`) → handle the null case explicitly
- `eslint-disable` comments → no exceptions, no line-level overrides
- `console.log` → use the structured logger

**REQUIRED patterns:**

Branded types for domain concepts:
```typescript
type Brand<T, B extends string> = T & { readonly __brand: B };
type DimensionId = Brand<string, 'DimensionId'>;
type EntityRef = Brand<string, 'EntityRef'>;
type TagValue = Brand<string, 'TagValue'>;
type Dollars = Brand<number, 'Dollars'>;
```

Discriminated unions for all state (no impossible states):
```typescript
// WRONG:
{ isLoading: boolean; error?: Error; data?: CostResult }

// RIGHT:
type QueryState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error }
```

## Linting Rules

- `@typescript-eslint/strict-type-checked` ruleset
- `@typescript-eslint/no-explicit-any`: error
- `@typescript-eslint/no-unsafe-assignment`: error
- `@typescript-eslint/no-non-null-assertion`: error
- `no-console`: error
- Import sorting enforced
- Formatting: Biome (configured once, never debated)

## Testing Approach

In Vitest, a `vi.fn(impl)` from a `vi.mock` factory is reset with `mockReset()` in `afterEach`: since Vitest 3, `vi.restoreAllMocks()` only restores `vi.spyOn` spies, so an override or an unused `…Once` leaks into the next test.

A test never runs a `git` command that writes (`git init`, `git config`, `git commit`), even on a temp directory. The pre-commit hook runs the whole suite with `GIT_DIR` exported, so the command lands on this clone: a `git init <tmpdir>` there set `core.bare = true` in the shared config and broke every worktree. Build a throwaway repository by hand (`.git/HEAD`, `objects/`, `refs/`), and give a `git` that has to look at another directory an environment without the variables `git rev-parse --local-env-vars` lists.

A main-process rejection reaches the renderer prefixed by Electron (`Error invoking remote method 'query:costs': Error: …`), so nothing compares an IPC error's whole message: a cancelled query goes through `isQueryCancelled`, and a UI test's mock rejects with the prefixed text. A bare message in a mock is how `useQuery`'s retry stayed dead in the app with its tests green.

A new test goes in the file that already tests that module, when there is one (`grep -l` the module's import path in the package's `__tests__/`), and repeats no case a test there or in a sibling file already pins. Most duplicates the November 2026 audit found were of that kind: a later `*-edge-cases` / `*-rejections` style file asserting again, often by exact message, what the original file asserted loosely. Helpers that more than one test file needs live in the package's `__tests__/helpers/`, such as each package's `duckdb-rows.ts` for reading DuckDB rows and core's `config-error.ts`: look there before writing one, and import it rather than declare a copy in the test file.

A test that fakes an SDK says nothing about that SDK's next version. `@google-cloud/storage` 9.0.0 passed every faked test while breaking the setup wizard's folder browse and the sync listing. The calls the app makes to it therefore also run through the real client: against a local stand-in for the API in `packages/desktop/src/__tests__/gcs-sdk-contract.test.ts`, and with a failing impersonation in `packages/core/src/__tests__/gcs-storage-auth-errors.test.ts`. A new call to that SDK gets a case there.

### Layer 1: Core Logic (Vitest)
Pure functions: config loader, tag normalizer, alias resolver, org tree traversal, cost math.
No I/O, no DuckDB. Tests run in milliseconds.

### Layer 2: DuckDB Queries (Vitest)
Real DuckDB queries against synthetic fixture Parquet files in `packages/core/src/__fixtures__/synthetic/`.
Shared DuckDB instance created once per test suite. Fixtures are small (~1000 rows), queries complete in milliseconds.
Provider-shape coverage uses the committed FOCUS 1.2 samples in `packages/core/src/__fixtures__/focus-1-2/` (AWS/Azure/GCP native export shapes, materialized to Parquet at test time).
Main-process IPC handlers (`packages/desktop/src/main/handlers/`) are tested at this layer through `helpers/ipc-harness.ts`: a real `createAppContext` over a temp workspace (copies of the fixture configs, optionally of the synthetic tree) with its own in-process DuckDB, and the fake `ipcMain`/`dialog`/`app` of `helpers/electron-fake.ts` (`vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule)`).

### Layer 3: React Components (Vitest + React Testing Library)
Components tested against `MockCostApi` (implements `CostApi` interface with fixture data).
No Electron, no DuckDB, no file system.
The desktop renderer's own React files (`packages/desktop/src/renderer/`) are tested the same way in the `desktop-renderer` vitest project (jsdom; `packages/desktop/src/__tests__/*.test.tsx`). `renderer-setup.ts` installs typed fakes of the preload bridges from `helpers/renderer-bridges.ts`, and `window.costgoblin` is a `MockCostApi`.

### Layer 4: Electron E2E (Playwright)
Full app launch pinned to fixture data via `COSTGOBLIN_DATA_DIR` / `COSTGOBLIN_CONFIG_DIR` env vars (see `e2e/helpers.ts`).
Slow (seconds). Run before commits, always in CI.

The window is hidden by default (`COSTGOBLIN_HEADLESS=1`, set by `launchApp`) so a run can't steal focus or be clicked/closed by accident mid-test. Screenshots and every assertion work unchanged. To watch a run: `COSTGOBLIN_HEADLESS=0 npx playwright test e2e/<suite>.test.ts`. **On Linux, never run hidden.** A never-shown window gets ~1-5 frames/s there, so every Playwright click waits 1-2s on animation frames (views-core: 3.4 min hidden vs 28s shown). CI therefore runs with `COSTGOBLIN_HEADLESS=0` under `xvfb-run`, whose virtual display is the isolation. That setting is pinned by `workflow-policy.test.mjs`. On a Linux desktop, do the same: `COSTGOBLIN_HEADLESS=0 xvfb-run npx playwright test …`. The suites' debug screenshots (`screenshot()` in `e2e/helpers.ts`) are opt-in: `COSTGOBLIN_E2E_SCREENSHOTS=1` writes them to `$TMPDIR/costgoblin-e2e`.

**Type-checked, not linted:** `npm run check` type-checks `e2e/` and the Playwright configs through `e2e/tsconfig.json`, which includes the renderer's own declaration of the preload bridges (`packages/desktop/src/renderer/env.d.ts`). A `page.evaluate` callback therefore reads `globalThis.costgoblinDebug` and the other bridges with the app's types: declare no bridge type in an e2e file, where it would hide the methods the other files use.

**No cloud credentials:** every launch goes through `launchElectron` in `e2e/helpers.ts` — the only `_electron` use in `e2e/` — which strips all cloud-SDK env vars from the runner's env, points AWS/GCP credential discovery (SDKs and the gcloud/aws CLIs) at an empty per-launch sandbox, and refuses to spawn if the merged env re-adds a cloud var or overrides a pin. `packages/core/src/e2e-harness/cloud-sandbox.ts` documents which variable blocks which lookup; the rules are each provider type's `sandbox` in its source definition (`packages/core/src/sources/<type>/index.ts`), so a new provider type fails `tsc` until its SDK is covered. It covers *ambient* credentials only: a credential a config names itself (a GCP `keyFile`) is used as named, and the fixture configs name none. The policy test in `e2e-cloud-sandbox.test.ts` fails on any other `_electron` use; `expectCloudSandboxed(app)` asserts the live main-process env and the sandbox's contents. Tear down with `closeApp`/`finishCoverage`, which delete the sandbox, not a bare `app.close()`.

**Coverage-attach ordering:** suites that *collect coverage* must open the app with `launchAppWithCoverage()`, or `attachCoverage(await app.firstWindow())` when they build their own launch. (`csp-verification` and `sandbox-verification` deliberately collect no renderer coverage and just call `launchApp`.) Never await anything between `firstWindow()` and the attach — a late attach silently skews the shard rather than failing: code that ran only before the attach is missing from V8's report, which the audit's v8-to-istanbul conversion reads as covered (inflating toward 100%) and the published one does not. See the `attachCoverage` doc comment in `e2e/helpers.ts`. The run fails on *gross* inflation (>25 function-less files holding >30% of hits — `auditCoverageReport` in `packages/core/src/e2e-coverage/audit.ts`, which `e2e/collect-coverage.ts` calls); a partial late attach still slips through, so the ordering is a rule to follow, not one the tooling can fully police.

**Main process:** every launch is also measured in the main process, with no attach step: `launchElectron` sets `NODE_V8_COVERAGE` to `MAIN_V8_DIR` (`$TMPDIR/costgoblin-e2e-v8/main`), so Node records block coverage from the bundle's first line and writes `coverage-<pid>-<time>-<thread>.json` as the app exits. A launch `closeApp` has to SIGKILL writes no exit dump, so `closeApp` first flushes one with `v8.takeCoverage()` (two dumps per launch). That is what puts the IPC handlers and the rest of `packages/desktop/src/main` (plus the core/mcp code they bundle) in the e2e report, and why the verification shards upload coverage too. `e2e/collect-coverage.ts` converts the dumps' `out/main/*.js` entries with the same `addBundleEntry` (`isMainBundleUrl`, `parseNodeCoverageDump`, `dumpEntryFreshness` in `packages/core/src/e2e-coverage/main-process.ts`), skips a dump older than the bundle it measured (the bundle path never changes between builds), and audits the main report separately from the renderer's so neither dilutes the other's share. The two are written as separate files, `coverage-e2e/lcov.info` (renderer) and `coverage-e2e/lcov-main.info`, and CI's merge requires each from the shards that must produce it — the renderer one from the eight covered suites, the main one from all eleven — so neither can hide the other going missing. Separate files also mean separate lcov records: a file bundled into both carries branch ids from two different ASTs, which one record would count twice.

**Statement lines only:** after the audit (which reads the raw report its thresholds were measured on), the collector aligns every e2e file with the lines the unit report can list — `restrictToStatementLines` in `packages/core/src/e2e-coverage/executable-lines.ts`, whose doc comments explain why Sonar needs it: the bundle's AST starts a few statements on other lines than vitest's transform, and a statement line the bundle has no code for is published as `DA:0` (not dropped), so e2e-only dead code still counts against its file. An executed statement the bundle starts a line early has its count moved, within its own span, to the line vitest starts it on; branches are published only on lines vitest lists a `BRDA` for (vite's preload wrapper injects one the source has no trace of). It reproduces vitest's own pipeline, so `vite` and `ast-v8-to-istanbul` are root devDependencies that the `overrides` force vitest and @vitest/coverage-v8 to share (`$vite`, `$ast-v8-to-istanbul`) — bump them at the root; Dependabot holds back their majors.

**Two converters:** the published report comes from `ast-v8-to-istanbul` — the converter vitest uses for the unit report — run over the renderer bundle's AST (`addBundleEntry` in `packages/core/src/e2e-coverage/bundle-coverage.ts`). It is additive: a statement, function or branch gets the count of the innermost V8 range at its start, so code V8 never reported running reads 0 (a one-line `onClick={() => …}` nobody clicked), source with no code in the bundle (tree-shaken, inlined) gets no record, and branch ids come from the AST, so every shard numbers them alike. Two inputs are adjusted first: `ignore file` hints are blanked out of the bundle (the converter would otherwise drop every module in it for one dependency's hint), and branches inside a function V8 reports compiled before the attach (`isBlockCoverage: false`: one range, no blocks) are skipped, since that range would credit every arm. The collector still runs v8-to-istanbul over the same entry, for the audit alone: it is subtractive (every line starts covered), which is why a lost attach race shows up there as inflation, and the shape the audit's thresholds were measured on. Conversion costs ~6 s per renderer entry (CI has one per shard).

### Fixture Data
- Real company data is in `data/raw/` — NEVER committed (gitignored + pre-commit guard)
- `profile.json` extracted from real data — committed (statistical shape, no PII)
- Synthetic Parquet files — generated on demand, deterministic (seeded random), NEVER committed. `setup.ts` is the complete generator (daily + hourly + GCP + cost-opt tiers, freshness-probed); Playwright's globalSetup and the DuckDB-layer vitest suites call it. `generate.ts --generate` is the older partial generator (no cost-opt) — don't rely on it to build a tree for e2e.
- Service names are real (not sensitive). Account IDs, tag values, costs are synthetic.
- A second fixture family lives in `packages/core/src/__fixtures__/focus-1-2/`: committed **CSV** samples of each provider's native FOCUS 1.2 export, regenerated with `write-samples.ts` (see Commands) and pinned byte-for-byte by a drift test.

## Git Safety

```gitignore
# /data/.gitignore
*
!.gitkeep
!.gitignore
```

Pre-commit hook blocks real data AND broken code:
```bash
# .husky/pre-commit
if git diff --cached --name-only | grep -q "^data/raw/"; then
  echo "ERROR: Real data files must not be committed"
  exit 1
fi
npm run check
```

## Dependency supply chain

Three npm-native guards live in `.npmrc` (no extra tooling). **They require npm >= 11.16.0 (Node >= 24.18)** — older npm doesn't recognise `strict-allow-scripts` and installs with *no* protection after one easily-missed `npm warn Unknown project config` line.

- **`strict-allow-scripts=true`** — dependency install scripts are default-DENY. Only the packages pinned in the `allowScripts` field of the root `package.json` may run `preinstall`/`install`/`postinstall`. Anything else hard-fails the install with `ESTRICTALLOWSCRIPTS`. Without this flag `allowScripts` is advisory: npm prints a warning and runs the script anyway.
- **`min-release-age=7`** — only install versions public for 7+ days, so a compromised release is usually yanked before we'd ever resolve it. Affects resolution (`npm install`) only; **`npm ci` installs the lockfile verbatim and is unaffected**, so CI and releases never fail on it.
- **`engine-strict=true`** — makes `package.json#engines` (`npm >= 11.16.0`) binding, so an npm too old to know the other two guards refuses with **`EBADENGINE`** instead of installing unprotected. Fix it by upgrading, never with `--force`: `nvm install 24` (any Node >= 24.18). Dependencies' `engines` are enforced too, and a root `devEngines` field would replace the root check — don't add one.

**Workflows.** Every CI/release job that runs `npm ci` first runs `.github/scripts/assert-npm-guards.sh`, which fails on npm < 11.16.0, on any guard npm reports as unknown (on stderr — `npm config get` still echoes the `.npmrc` value for an unknown key, so a value-only check is inert), or on a guard with the wrong value. `release.yml` runs **only lockfile-pinned code**: `@sentry/cli` and `js-yaml` are root devDeps (never `npx pkg@^N` or `npm install pkg` at release time), `sentry-cli` is invoked by its path (`node node_modules/@sentry/cli/bin/sentry-cli`, because npm 11.16/11.17 don't link `.bin` for a script-denied package), and the `contents: write` publish job installs with `npm ci --ignore-scripts`. Workflows declare top-level `permissions` (`release.yml`: `{}`, write only on `publish`/`notes`; `ci.yml`: `contents: read`), every checkout sets `persist-credentials: false`, and every `setup-node` uses `node-version: '^24.18.0'` — except `ci.yml`'s `test-exporter-node26`, which tests the GCP exporter on `'^26.3.0'`, the major its Docker image runs (the policy test keeps the two in step). All of this is pinned by `scripts/ci/workflow-policy.test.mjs` (and the guard script by `scripts/ci/assert-npm-guards.test.mjs`), which run in `npm run check`. The repo's Actions settings complement it: `default_workflow_permissions=read`, `allowed_actions=selected`, `sha_pinning_required=true`.

`.github/dependabot.yml` carries a matching 7-day `cooldown`. That gates the PRs Dependabot opens; `min-release-age` gates resolution done here. Neither delays **security** updates — Dependabot security PRs ignore cooldown by design, so `audit-ci` always gets its patch immediately.

> ⚠️ **Scope:** `.npmrc` covers the **root workspace only**. npm reads it from the nearest `package.json` directory, so `workers/signup` and `scripts/gcp-focus-exporter` get *neither* guard. Both have committed lockfiles installed via `npm ci` (the exporter's Dockerfile adds `--ignore-scripts`; its dep tree carries no install scripts), and both are covered by Dependabot — but nothing in either directory enforces `strict-allow-scripts` or `min-release-age`, so their lockfiles' `resolved`+`integrity` pins (checked by the `lockfile integrity` CI job) are the supply-chain guard there.

**When `npm ci` fails with `ESTRICTALLOWSCRIPTS`:** a dependency introduced a new install script. Do NOT reach for `--dangerously-allow-all-scripts`. Read the script, and if it's legitimate:

```bash
npm install --ignore-scripts && npm approve-scripts <pkg> && npm ci
```

The `--ignore-scripts` install is **not optional**: `approve-scripts` resolves packages from the tree on disk, and `npm ci` deletes `node_modules` then aborts before rewriting it — so running it straight after a failed `npm ci` fails with `ENOMATCH / No installed packages match`. Then commit the `package.json` change.

Two caveats, both hit in practice:
- With a **stale** `node_modules`, `approve-scripts` can report success while writing a pin for the wrong version. Always finish with `npm ci` and trust its error over the command's output.
- Entries are exact version pins (npm's `allow-scripts-pin` default), so **any** Dependabot PR that moves `esbuild` (a `packages/desktop` devDependency, whose CLI the `build:worker` / `build:preload` scripts run, and transitive under `vite` and `tsx`) turns CI red until someone runs the flow above — Dependabot can't update `allowScripts` itself. That recurring cost buys version-level review; `allow-scripts-pin=false` trades it for name-only entries if it ever becomes intolerable.
- **The two deliberate exceptions** are **name-only DENIES**, which can't grant anything, so pinning them would only add churn on every bump. `"@sentry/cli": false`: its install script only downloads the binary that its exact-pinned, script-free `@sentry/cli-<platform>` optionals already provide, so it never needs to run. (Dependabot also holds back `@sentry/cli` majors, since only `release.yml` exercises it.) `"fsevents": false` (macOS only, optional under vite, rollup and tsx): the registry lists `install: node-gyp rebuild` for it, but its tarball ships the prebuilt universal `fsevents.node` and no `binding.gyp`, and node-gyp could not extract its headers under the `tar` 8 override anyway. Never add a name-only `true` entry.
- A package can only be **version-pinned** (`pkg@1.2.3`) if its lockfile entry has a `resolved` URL — npm derives trusted identity from that URL, never from the tarball's own `package.json`, which a malicious publisher controls. Every entry now carries `resolved` + `integrity`, so every allowlist entry is an exact pin. **Keep it that way:** if a lockfile entry ever loses those fields, its package can no longer be pinned (only allowed by bare name, i.e. any version). The `lockfile integrity` job in `ci.yml` enforces this on every PR; run it locally with:

```bash
node -e "const p=require('./package-lock.json').packages;const b=Object.entries(p).filter(([k,v])=>k.includes('node_modules/')&&!v.link&&(!v.resolved||!v.integrity));console.log(b.length?'UNVERIFIED: '+b.length+' '+b.slice(0,5).map(([k])=>k).join(' '):'all entries verified')"
```

## Versioning & releases

The project version lives in `package.json` and `packages/desktop/package.json` — **keep the two in sync** (CI rejects a mismatch). Releases are cut by pushing a `v<version>` tag, which triggers `release.yml` (it verifies the tag matches `package.json`, then builds and publishes).

**Rule: `package.json` must be exactly one release ahead of the latest `v*` tag** — the next patch (`X.Y.Z+1`), or a deliberate minor (`X.Y+1.0`) / major (`X+1.0.0`). The `version bumped past latest release` CI job enforces this on every PR.

What this means in practice:
- **Don't bump on every PR.** Once `main` is one release ahead of the latest tag, that version is correct — further PRs inherit it and change nothing. Only the **first** PR of a new release cycle bumps the version.
- **Don't over-increment.** If the latest tag is `v0.2.6`, the target is `0.2.7`. Setting `0.2.8` (skipping `0.2.7`) is rejected — pick `0.2.7`, or, for an intentional minor/major release, `0.3.0` / `1.0.0`.
- A bump (when needed) updates **only the two `package.json` files** (root + `packages/desktop`) together — **leave `package-lock.json` alone.** Its version field intentionally drifts (it is only re-synced when a dependency change regenerates the lockfile) and the `version-bump` CI job reads *only* the two `package.json` files. A version-only bump needs no `npm install`.

So the lifecycle is: tag `v0.2.6` released → first PR bumps both to `0.2.7` → subsequent PRs stay at `0.2.7` → maintainer tags `v0.2.7` to release → next PR bumps to `0.2.8`.

**A deliberate minor/major (`0.5.0`, `1.0.0`)** is just a first-PR bump that jumps the minor/major instead of the patch — allowed even when `main` already sits one patch ahead, because the CI check accepts any of `next_patch` / `next_minor` / `next_major` relative to the latest tag. E.g. latest tag `v0.4.1`, `main` at `0.4.2` → a release PR may set `0.5.0` (replacing the unreleased `0.4.2`).

> ⚠️ The pre-commit hook runs `npm run check`, which needs the worker bundle built first — run `npm run build:worker --workspace=packages/desktop` once before committing, or the commit fails on 2 worker tests (unrelated to the version change).

## After pushing — close the review loop

A development cycle isn't done when the code is pushed. Once the changes are pushed and the PR is open, do ALL of the following before considering the work finished. Re-check the bots after every push: each one reviews the new head again, Sentry and Gitar only once the PR is ready.

**The PR is opened as a draft** (`gh pr create --draft`) and turns ready for review only at the end of step 1. `sentry[bot]` and `gitar-bot[bot]` review no draft (Sentry skips them, and Gitar's "Skip drafts" setting is on), so the first code they read has already been through the local review. CI, the CLA check and SonarCloud run on a draft as on any PR.

Sentry and Gitar start when the PR turns ready: Sentry as the `Seer Code Review` check, Gitar with its summary comment about a minute later. Until that check has finished and that comment is there, an empty comment list means they haven't run yet, not that they found nothing.

**One command lists what a PR still owes the bots:** `node .claude/hooks/pr-feedback.mjs` for the PR of the current branch, or followed by a PR number. It reads GitHub and SonarCloud and says, for each of the three, whether it has reviewed the last commit, then what is left to answer: each Sentry or Gitar finding with no reply or without your 👍 or 👎, Gitar's summary without that reaction, and SonarCloud's open issues, hotspots and failed gate. Start steps 2 to 4 with it. The `gh api` commands below are still how you reply and react.

**A hook runs it when a Claude Code session ends its turn.** `.claude/settings.json` wires the same file as a Stop hook. When the session's branch has a PR that is ready for review and something on that list is unanswered, the session is sent back to it, once per turn. A finding on GitHub is asked again each turn until it has its reply and its reaction, or a person resolves its thread; Gitar resolving its own thread, once it sees the fix, settles nothing. A SonarCloud item is asked once per session, because a false positive can only be closed in SonarCloud's UI. The hook says nothing for a draft, on `main`, or when GitHub doesn't answer.

**The hook waits for Sentry and Gitar before it reads the list.** They start when the PR turns ready and again on each push, which is often when the session stops. While a check of theirs is running, or the PR turned ready or got its last commit in the last three minutes and they have shown nothing yet, the session's stop is held: up to four minutes, once per commit and session. So a turn that ends right after `gh pr ready` or a push can take that long to end. It does not wait for SonarCloud, whose analysis follows CI, nor for a review that outlasts the four minutes: those are picked up at the end of a later turn.

### 1. `/code-review xhigh --fix`, then ready for review

At the end of a dev cycle (changes just pushed), run `/code-review xhigh --fix` — a deep, multi-agent review that applies its findings to the working tree.

- **Run it yourself via the `Skill` tool** when a cycle wraps; you don't need to wait for the user to trigger it.
- `xhigh` reviews the current branch; `/code-review xhigh <PR#>` reviews a specific GitHub PR. `--fix` applies the review's findings to the working tree after it completes (use `--comment` instead to post them as inline PR comments).
- After it applies fixes: review the resulting diff, run `npm run check` (build the worker first — see the versioning note above), then commit and push. Treat anything it changed as a normal change that must pass verification.
- The lighter effort levels (`/code-review` at low…high, optionally `--fix` / `--comment`) run faster for a quick pass mid-development; `xhigh` is the end-of-cycle pass. Run `max` only when the user explicitly asks for it.

Once the review's fixes are pushed, or it found nothing to fix, finish the step in this order:

1. **Comment on the PR** that `/code-review xhigh --fix` ran. Open with "`/code-review xhigh --fix` ran on <commit>", the commit being the one it reviewed, then say what came of it: the findings and the commit that fixes them, any finding left unfixed and why, or that there were none.
2. **Mark the PR ready for review**, and not before: a draft without that comment hasn't been through the review, whatever else was run on it. A lighter `/code-review` pass doesn't count.

```bash
gh pr create --draft --title "…" --body-file <file>
gh pr comment <pr> --body-file <file>
gh pr ready <pr>
```

Both bodies go in a file: as a shell string, a double-quoted one runs its backtick spans as commands, and a single-quoted one ends at the first apostrophe.

If a later cycle on the same PR runs the review again, that run gets its own comment. The PR stays ready.

**A hook holds a Claude Code session to this order.** For this repository's PRs, `.claude/hooks/pr-guard.mjs`, which `.claude/settings.json` runs before each Bash command, refuses a `gh pr create` without `--draft`, and a `gh pr ready` while the PR has no comment opening with "`/code-review xhigh --fix` ran". It reads GitHub before the command starts, so `gh pr ready` goes in a command of its own: after the one that posts the comment, and never in the one that opens the PR. It is no check on the PR itself: it sees only the `gh pr` commands a session runs.

### 2. Sentry comments

This repo has Sentry's AI reviewer (`sentry[bot]`) configured. **Every PR you open, always check for and address its review comments** before considering the PR done — don't leave them unanswered.

For each `sentry[bot]` comment:
1. **Verify it against the actual code** — trace the data/control flow end-to-end; Sentry raises real bugs *and* false positives, so don't fix on faith or dismiss on reflex.
2. **If valid** — fix it, run `npm run check`, and reply to the comment noting the fix (reference the commit SHA).
3. **If a false positive** — reply explaining precisely why, citing the code paths that disprove it.
4. **Answer Sentry's "Did we get this right? 👍 / 👎 to inform future reviews." footer** by reacting on the comment: 👍 (`+1`) when the finding was valid, 👎 (`-1`) when it was a false positive. This feeds Sentry's model.

Fetch comments and reply/react with `gh`:
```bash
gh api repos/etiennechabert/cost-goblin/pulls/<pr>/comments --jq '.[] | select(.user.login=="sentry[bot]") | {id, path, line, body}'
gh api -X POST repos/etiennechabert/cost-goblin/pulls/<pr>/comments/<id>/replies -f body="…"
gh api -X POST repos/etiennechabert/cost-goblin/pulls/comments/<id>/reactions -f content='+1'   # or -1
```
Keep replies professional and free of any AI attribution (see global git rules).

### 3. Gitar review

Gitar (`gitar-bot[bot]`) also reviews every PR once it is ready for review: one summary comment on the PR, plus an inline comment per finding. **Reply to every Gitar finding, whether you agree with it or not**: an unanswered finding can't be told apart from an ignored one.

For each inline `gitar-bot[bot]` finding:
1. **Verify it against the actual code**, as for Sentry.
2. **If valid**: fix it, run `npm run check`, push, and reply on the thread with what changed and the commit SHA. Gitar marks a finding it sees fixed ("✅ Fixed … in <sha>"); reply anyway.
3. **If you disagree**: reply explaining precisely why, citing the code paths that disprove it.
4. **Answer its "Was this helpful? React with 👍 / 👎" footer**: 👍 (`+1`) on a valid finding, 👎 (`-1`) on a wrong one. React on the summary comment too.

Gitar reads replies on its threads ("Reply for a change"), so keep them to what was done and why. Don't post `gitar …` commands (e.g. `gitar auto-apply:on`, which lets it commit to the branch) or add the `gitar-managed` label unless the user asks.

```bash
gh api repos/etiennechabert/cost-goblin/pulls/<pr>/comments --jq '.[] | select(.user.login=="gitar-bot[bot]") | {id, path, line, body}'
gh api repos/etiennechabert/cost-goblin/issues/<pr>/comments --jq '.[] | select(.user.login=="gitar-bot[bot]") | {id, body}'
gh api -X POST repos/etiennechabert/cost-goblin/pulls/<pr>/comments/<id>/replies -f body="…"
gh api -X POST repos/etiennechabert/cost-goblin/pulls/comments/<id>/reactions -f content='+1'    # inline finding; or -1
gh api -X POST repos/etiennechabert/cost-goblin/issues/comments/<id>/reactions -f content='+1'   # summary comment; or -1
```

**Make each lesson stick.** On the free open-source plan, Gitar carries nothing learned in one PR's threads over to the next PR. When a finding shows a mistake that could recur, record it in the same PR:
- A valid finding of a general kind → add the check, in one line, to the matching `.gitar/review/` guide. If it's also a rule for writing code here, add it to this file too.
- A false positive Gitar will raise again → add a line to that guide's "Intentional, don't flag" list.
- No room under the byte budget → cut a guide line that restates this file (Gitar loads it too) or that no finding has needed, rather than dropping the lesson.

**Check against the guides before pushing.** `.gitar/review/` holds what Gitar reviews against (SQL and cost math, security and privacy, sync and config, UI and tests). Read the guide for each area you touched, so the finding never has to be raised.

**Gitar can commit to the branch:** when someone ticks a suggestion's "Apply fix" box, replies `gitar fix`, turns on auto-apply, or adds the `gitar-managed` label. It also pushes a repair when one of its own commits breaks CI. If the remote branch moved, `git pull --ff-only` before pushing.

**Editing `.gitar/`.** Gitar filters these files before each review, so put every instruction under a heading that matches it. On #716 a "flag this" note inside the "Don't comment on" list was dropped and never reached the reviewer. A workflow rule added to a section of this file that `.gitar/instructions/cost-goblin.md` lists as repository rules, such as "What NOT To Do", says it is the maintainer's local workflow, or Gitar asks it of every PR author (#834). `npm run check` (`scripts/ci/gitar-config.test.mjs`) fails when a `.gitar/` file names a path or identifier that no longer exists, or when `review/` plus `instructions/` grow past 32 KB. See `.gitar/README.md` for what each file does.

### 4. SonarCloud findings

SonarCloud analyzes every PR, and the `sonarcloud` job fails when its quality gate does (most often on the 80% coverage-on-new-code condition). **Read the new issues even when the gate passes**: the gate only rates them, so code smells, bugs and security hotspots on new code can sit behind a green check. The API is public:

```bash
curl -s "https://sonarcloud.io/api/qualitygates/project_status?projectKey=etiennechabert_cost-goblin&pullRequest=<pr>" | jq '.projectStatus | {status, conditions: [.conditions[] | {metricKey, status, actualValue, errorThreshold}]}'
curl -s "https://sonarcloud.io/api/issues/search?componentKeys=etiennechabert_cost-goblin&pullRequest=<pr>&resolved=false&ps=100" | jq '.issues[] | {severity, rule, component, line, message}'
curl -s "https://sonarcloud.io/api/hotspots/search?projectKey=etiennechabert_cost-goblin&pullRequest=<pr>" | jq '.hotspots[] | {vulnerabilityProbability, component, line, message}'
```

- Fix every valid issue in the PR like any other review finding, then `npm run check` and push.
- Cognitive complexity (`typescript:S3776`): the project threshold is **25**, not Sonar's default 15, because the strict TypeScript rules force flat guard chains the metric over-counts. A function at or under 25 needs no refactor even when Sonar flags it "…to the 15 allowed" (SonarCloud's profile still says 15).
- A false positive can only be marked in SonarCloud's UI, which needs the maintainer's login. Leave the code as is and list the issue with your reason in the PR description or your summary.

## Key Architecture Decisions

- **Tag normalization at query time** — aliases applied via SQL, not during sync. Changing aliases takes effect immediately.
- **`uv-threadpool-init.js` stays the main process's first import** — every DuckDB call in flight holds one thread of libuv's pool, which is one per process (4 by default) and shared with the main process's file, DNS, crypto and zlib calls. The import sizes the pool (`uvThreadpoolSize` in `packages/desktop/src/main/uv-threadpool.ts`) and libuv reads that once, on first use: nothing may use the pool before it. A new source of concurrent DuckDB calls goes into `uvThreadpoolSize`. The query engine's process is spawned with the same size (`duckdbProcessEnv` in `duckdb-supervisor.ts`), so one size covers both.
- **The cost scope's freshness lag is applied where a query receives its range** — every desktop query handler and MCP tool caps the requested range at today − `lagDays` (`capToFreshnessLag` in `packages/core/src/query/freshness.ts`; `resolveToolDateRange` in the MCP tools) and answers empty when nothing is left, so a new handler or tool must do the same. The Explorer with "Apply cost scope" off is the one place that reads the newest days. The forecast and the budgets built on it (`query:forecast`, `get_spend_forecast`, `budgets:status`, `get_budgets`) take their period uncapped, because the days after the lag are the ones they project, and `computeForecast` reads no day after the cutoff it is given.
- **DuckDB lambdas use the `lambda` keyword** — `list_transform(xs, lambda x: x + 1)`, `lambda w, i: …` for two arguments. DuckDB 2.0 rejects the old arrow form (`x -> …`) with a Binder Error, so no SQL string here may use it.
- **Amounts are in the currency the source bills in, which `getQueryProviders` reads** — the source's `BillingCurrency` (`PeriodDayIndex.currenciesFor`, on `ProviderSourceSpec.billingCurrencies`), and `workspaceCurrencyOf` gives the currency to show. Amounts are never converted: a source whose files bill in more than one currency is *mixed*, summed as billed and shown without a sign. Every amount on screen goes through `formatDollars` / `amountLabel` (`packages/ui/src/components/format.ts`), which write that currency's sign, and every MCP amount through a `currency` cell or `formatDollars(amount, currency)`: never write a literal `$`. Savings amounts are the exception: Cost Optimization Hub names its own currency, carried on `SavingsResult.currency` and written through `amountFormatter(currency)`. The sign is module state the app shell sets (`setDisplayCurrency`) and remounts the views on (once the page has no unsaved edits), so a view outside the shell's keyed container would keep a stale one. The telemetry scrubber finds an amount by that sign (`AMOUNT_RE` in `packages/core/src/telemetry/scrub.ts`), so a new way to write one must match it; the sign-less amounts of a mixed workspace don't.
- **Billing days and hours are UTC** — `buildSource` cuts `usage_date`/`usage_hour` from `CHARGE_PERIOD_START_UTC_SQL` (`packages/core/src/query/builder.ts`). Never cast `ChargePeriodStart` yourself: AWS writes it TIMESTAMPTZ, and `::DATE` on that takes the DuckDB session's zone, which is the machine's.
- **A date range reads billing periods by the days they hold, not by the months it touches** — a period's files (`raw/daily-YYYY-MM/`) hold days of other months (Google: the month before and the 1st of the next; AWS: up to two months after), and a rollup partition is its period's files, whole. Every reader, raw or rollup, takes its periods from `periodsForRange` or `providerBranchForRange` (`packages/core/src/query/period-days.ts`, `builder.ts`) over the `ProviderSourceSpec` of `getQueryProviders`, which carry the days each period holds (`PeriodDayIndex`). Never pick files with `computePeriodsInRange`, or bound a build by its month: the rows filed under another month are then in one answer and missing from the next (`docs/rollup-design.md` §2).
- **What a source can serve is a capability, not a provider type check** — each provider type's definition says what it provides (`capabilities` in `packages/core/src/sources/<type>/index.ts`: `commitmentLines`, `recommendationsExport`), read through `SOURCE_CAPABILITIES` (`packages/core/src/sources/capabilities.ts`), so a new type fails `tsc` until it says. A page, widget or MCP tool that only some sources can serve declares a `Requirement` (the capabilities, and the one-line reason its plugin gives): `PageDefinition.requires`, `WidgetDefinition.requires`, and `requires` on the tool's `defineTool` in its plugin's list (`packages/mcp/src/plugins/`, or `packages/plugins/src/<plugin>/mcp/`). The shell reads the workspace's sources (`WorkspaceCapabilitiesProvider`, again on a settings tab change or a data reload): a page it can't serve stays in the nav and shows the shared "not available for this source" panel, a widget leaves the editor's type picker and draws a notice on a dashboard, and a tool answers with the reason. A view never tests `provider.type` to decide what to show; Data & Sync and the setup wizard, which configure sources, are the exception. A capability is added with its first reader.
- **What differs by provider type lives in one definition per type** — `packages/core/src/sources/<type>/` (`aws`, `gcp`, `focus`), listed in `SOURCES` (`sources/registry.ts`), which is keyed on the type union so a new type fails `tsc` there until its module exists. A definition holds the pure parts: config validation, the read projection, absent dimensions, capabilities, the e2e sandbox rule, bundle handling, the tier buckets and the auth. Code that holds the `ProviderConfig` union reaches the per-type parts through `withSource`; the older tables (`SOURCE_PROJECTION_REVISION`, `SOURCE_CAPABILITIES`, `PROVIDER_ABSENT_DIMENSIONS`) are lookups into it (`mapSources`). Add per-type knowledge to the definition, not as a new `switch` on `type`. The desktop half of each type, which does I/O (the sync worker's download, the setup wizard's entry, the sign-in remedies of `toUserFriendlyError`, the inventory store), is `packages/desktop/src/main/sources/<type>.ts`, listed in `DESKTOP_SOURCES` the same way; the sync worker loads it too, so nothing there imports `electron`. The UI half is `UI_SOURCES` (`packages/ui/src/sources/registry.tsx`): so far the inventory's loading line and the credentials chip of Data & Sync, whose other per-type branches still test `provider.type` and fail no compile for a new type, so read `data-management.tsx` when adding one. The setup wizard's steps per type are `views/setup-aws.tsx`, `views/setup-gcp.tsx` and `views/setup-focus-folder.tsx` around the shell in `views/setup-wizard.tsx`. The registry is loaded by the renderer (`SOURCE_CAPABILITIES` in `@costgoblin/core/browser`), so nothing under `sources/` imports a Node built-in or does I/O.
- **Provider quirks are read in one place** — each type's `projection` (`packages/core/src/sources/<type>/index.ts`), read through `providerColumnExprs` (`packages/core/src/query/provider-projection.ts`), holds the `buildSource` columns whose source differs by provider type: on GCP, `region` falls back to `x_Location` and `pricing_category` takes FOCUS casing. Its `rewritesChargeDescription` says whether the type's description is rewritten into `short_description`. A column only one type reads goes in its `optionalColumns`, and a change to a type's read bumps its `revision` (`SOURCE_PROJECTION_REVISION`), which re-rolls that type's rollups only.
- **`short_description` is rewritten once per description, never per line item** — the AWS description without its price, region and ids is a chain of regular expressions (`packages/core/src/query/short-description.ts`), which costs seconds per month when run on every row. `buildSource` joins the rewritten distinct descriptions back to the rows; the join's shape (above the rows' SELECT, a LIMIT on the distinct side, a CASE for the rows it misses) is what lets DuckDB drop it from a GROUP BY query that doesn't read the column, and each part is measured: read that file's comments before changing it. DuckDB keeps the unread join anywhere else: under a query that lists rows (ORDER BY … LIMIT, a window), an aggregate over a column a subquery computed, several COUNT(DISTINCT)s. A new query of such a shape passes `shortDescription: namesShortDescription([...])` to `buildSource`, with every SQL fragment it writes around the source, as the trend query and the Explorer's sample rows do. A change to the rewrite rules changes stored values: bump the AWS `projection.revision` (`packages/core/src/sources/aws/index.ts`). Every provider's value is then cut to the dimension's `maxLength` (`shortDescriptionLength`, 50 unless set): a length other than 50 is part of the rollup shape signature, so changing it re-rolls.
- **The Table widget reads the resource rollup only when that proves the answer** — `queryResourceRollupTable` (`packages/plugins/src/explorer/main/resource-table.ts`) serves a range no month of which leaves a pair out, named pairs the rollup holds whole, or a page whose last row clears the tail bound, and returns null (read raw) for anything else. The rollup holds each month's costliest (resource, description) pairs only, so a new reader of `resource-rollup/` must make the same proof (`docs/rollup-design.md` §10).
- **Commitment figures come from one place** — `packages/core/src/commitments/` holds the four sums everything derives from (`CommitmentTotals`, `commitmentMetrics`) and the rule for which on-demand usage a commitment could have covered: usage of the same provider, service code, operation and pricing unit as usage one covered in the range. Its queries read the raw daily files through `buildSource`'s `commitmentColumns`, and their handlers apply the freshness lag but not the cost scope's metric or exclusions. Unused cost is no sum of the `Unused` rows dated in a range: AWS writes a reservation's as one line per billing period, which in a running month also holds the days not billed yet, so `ledgerCtes` spreads each line over its charge period and stops at the last full day usage is in for. A series by the hour reads the hourly files (`commitmentTier` says which tier's providers a query takes): an hour's unused cost is its day's, from the same ledger, put on that day's hours by where the commitment sat idle (`hourCtes`), and only a commitment's idle days are read by the hour (those with more unused cost than float residue, `UNUSED_NOISE`: a plain `<> 0` keeps half the days of a month), because a row per commitment and hour of a month no longer fits the query engine's 4 GB. A new reader (an MCP tool, a widget) uses these builders, never its own SUM over `commitment_status`. A filter on the page's figures is a column of the rows (`usageScope`), never a WHERE on the source: the eligible kinds and each commitment's unused cost are read from every row first, and the unused cost then goes to a filter by the share of the commitment's use it keeps (`scopeCte`). A commitment's `endsAt` says it has ended: its recurring fee stops while another commitment's is billed on. An export holds no end date ahead of time, so nothing works one out from a start and a term: in a real export commitments stop long before their term (exchanges, sales), and a fee's first line can be a billing move, not a purchase.
- **A `focus` provider's bucket is a folder on this computer** — `sync.daily.bucket` is an absolute path, and `createObjectStoreHandle` refuses it. Its inventory lists the folder through `providerInventoryStore` (`packages/desktop/src/main/sources/registry.ts`), so a new caller of `getDataInventory` passes that store. The files are probed through the query engine (`runBuildQuery`), never a DuckDB loaded in the main process. A sync request's keys name periods only: which files hold a period is decided from a listing made at sync time (`packages/core/src/sync/focus-folder-sync.ts`), and the rewrite goes through the canonicalizer GCP uses (`focus-canonicalize.ts`, one `CanonicalizeDialect` per source), so a change to its output changes both.
- **DuckDB glob-expands a path inside a file list too** — `read_parquet(['a[1].parquet'])` reads `a1.parquet` when it is there, and falls back to the name as written only when the pattern matches nothing. A path the user chose (a `focus` folder's files, anything under the data directory read by name) goes into a list through `focusReadExpr` / `fileListEntry` (`packages/core/src/sync/focus-canonicalize.ts`), which wraps `*`, `?` and `[` in a class each. Two more reads there that DuckDB gets wrong silently: a plain `CAST(text AS TIMESTAMP)` ignores a numeric offset in the text, and one `union_by_name` read of zone-aware and naive timestamp files casts the naive ones in the session's zone.
- **FOCUS 1.2 is the core schema** — the AWS source is the FOCUS 1.2 Data Export (Parquet); providers are receivers that deliver FOCUS Parquet into per-month `raw/{tier}-{YYYY-MM}/` dirs. Queries read the downloaded Parquet as-is (no repartitioning); per-month dirs give file-level date filter pushdown.
- **DuckDB runs in a process of its own, which main supervises** — an Electron utility process running the `duckdb-worker` bundle, behind the same `DuckDBClient` (`packages/desktop/src/main/duckdb-supervisor.ts`). When it dies, the queries it was running reject, a new process starts with the same settings, the rollup is re-warmed and the renderer shows a notice. After 3 deaths in 10 minutes it is not restarted, and the automatic rollup build stays paused, until the user asks. So any query can reject with "The query engine stopped unexpectedly…", and state held inside DuckDB (a `SET`, a temp table) is gone with the process: settings go through `configure`, which the supervisor replays. The MCP instance and the GCP canonicalizer are still worker threads of main.
- **DuckDB gets at most 4 GB, whatever the machine has** — Chromium's allocator serves each Electron process, the DuckDB one included, from one 16 GiB reservation and ends the process when that runs out. A higher `memory_limit` never spills to disk, it kills the query engine (`MAX_MEMORY_GB` in `packages/desktop/src/main/duckdb-tuning.ts`). Its own process did not move that wall; raise the limit only once DuckDB no longer allocates from Chromium's allocator.
- **No SQLite** — all state is YAML (user config) or JSON (app state). DuckDB is the only database.
- **Only a missing config file is "absent"** — a YAML config that exists but doesn't load (a YAML or validation error, EACCES) is reported, never written over with defaults, and nothing runs as if it were absent: queries fail rather than run without cost-scope.yaml, and config bundles fail naming the file, except the LAN data share, which leaves out (and logs) a views.yaml that doesn't load (`buildCurrentBundle`'s `brokenViews: 'skip'`). Never `.catch(() => undefined)` a config load.
- **A DuckDB worker thread is never ended under a running query** — that aborts the process hosting the thread (`libc++abi: terminating due to uncaught exception of type Napi::Error`), which for the MCP instance is Electron's main process. Stop one through `DuckDBClient.terminate()` (`packages/desktop/src/main/duckdb-client.ts`), which cancels what is in flight and waits for it; never call `worker.terminate()` on it yourself, and never "force" it when the wait runs out.
- **A view's cancel never stops a rollup build** — `cancelPendingQueries()` (sent on every navigation and date change) spares `runBuildQuery`, because a cancelled partition build is not retried and its month then reads raw. Every query a build runs goes through it, its row count included. `cancelAllQueries()` is for a caller about to drop what the builds read or write.
- **Quitting drains the DuckDB worker threads first** — the main process exiting ends every worker thread, under a running query as under none. The `exit` handler in `main.ts` calls `drainDuckDBClientsSync()`: it cancels everything and blocks until each DuckDB worker thread (the MCP instance) has settled every request posted to it, read from a counter in shared memory because an exiting process receives no messages. A new kind of request the worker runs asynchronously must be counted on both sides (`posted` in the client, `requestSettled` in the worker). The query engine's own process is not drained: its supervisor kills it, and a killed process goes through no such teardown.
- **Sentry transactions are scrubbed by the last integration's event processor** — `TelemetryController.transactionGate` (`packages/desktop/src/main/telemetry/controller.ts`) gates, scrubs and records each transaction, in place of the `beforeSendTransaction` hook Sentry 11.10 deprecates, and runs after every other integration's processor. A scope event processor runs after it, and so does an integration added after init, so whatever one adds leaves unscrubbed: never call `Sentry.addEventProcessor` or `addIntegration`, or enable an integration that registers a scope processor (captureConsole, pino). The static trace lifecycle stays (`SENTRY_TRACE_LIFECYCLE`): a streamed span is no event and skips the gate.
- **CostApi interface is the boundary** — UI codes against the interface, never calls DuckDB directly. Enables mock testing and future web mode.
- **A plugin is declared once, in the manifest** — `PLUGINS` (`packages/core/src/plugins/manifest.ts`, ids in `ids.ts`) gives each plugin its label, Settings line, `requires` (what it needs from the source), `dependsOn` and default state; only Dashboards is `alwaysOn`. Its parts name it: `plugin` on its `PageDefinition` and on each `WidgetSpecDefinition` it adds, and its tools sit under its id in `PLUGIN_TOOLSETS` (`packages/mcp/src/plugins/index.ts`). What the user chose is the workspace's `plugins.yaml` (only a missing file is absent), read against the source by `resolvePluginStatuses`: a plugin the source can't serve is `unavailable` whatever the file says, and one whose dependency isn't on is `blocked`. The shell reads the statuses through `WorkspaceCapabilitiesProvider` (`checkPlugin`, `isPluginOffered`): a plugin that is off leaves the nav and the palette (`ShownAnalysisPages`) and the editor's widget catalog, a link to its page or a widget already on a dashboard shows how to turn it back on, and Settings › Plugins (`PluginsView`) switches it. The work a plugin does on its own stops while it is off: the main process asks `pluginRuns` (`handlers/plugin-statuses.ts`) before the digest scan, the baseline recompute and the scheduler's Cost Optimization Hub tier, so a new background job of a plugin does the same. The AI assistant's switch is the MCP server's own opt-in (`mcp.enabled` in ui-preferences.json, `setMcpEnabled`), never plugins.yaml. A config file read through a validator that drops what this version doesn't know keeps those entries when it writes the file back (plugins.yaml's `others`), or a downgrade loses a newer version's choices. A new plugin is an id, a manifest entry and its parts tagged with it. Its code goes in `packages/plugins/src/<plugin>/`, where every plugin now lives. What only the plugin uses moves with it; logic other features or core's own tests use (the trend query, the Cost Optimization Hub readers) stays in core, and so does state the app context creates (the digest and baseline stores stay in desktop, and so do the embedded MCP server and `mcp-handler.ts`, whose toggle Settings › Plugins calls). A plugin reads its own channel constants from its `api.ts`, never from the `@costgoblin/core/api` barrel, which loads every plugin's `api.ts` and so shows up in the import-graph test as a path back into the plugins.
- **A CostApi method is declared in its slice** — a plugin's `api.ts` in `packages/plugins/src/<plugin>/`, or for the app's own features (queries, sync, config, workspaces, …) a file in `packages/core/src/api/`, holds the interface and its channel map (channel and argument count per method, checked against the signature by `satisfies ChannelMap<…>`). The preload bridges every mapped method from `COST_API_CHANNELS`, so a new method needs its slice, its map entry and its `ipcMain.handle`, and no edit to `types/api.ts` or `preload.ts`; only a method that is not exactly one invoke (a subscription, `cancelPendingQueries`) is written by hand there and listed as bridge-only, and main sends a subscription's events on the constant the slice exports. `ipc-channels.test.ts` fails when the maps and the registered handlers disagree. The `api/` folder is bundled into the sandboxed preload (`@costgoblin/core/api`): it imports types only from outside itself, except each plugin's `api.ts`, which imports types only in turn.
- **An MCP tool is declared in its plugin's list** — `packages/plugins/src/<plugin>/mcp/` exports the plugin's `defineTool(...)` entries (name, description without the untrusted-data note, input schema, `requires`, handler), and `packages/mcp/src/plugins/core.ts` holds the cost tools every workspace has (`coreTools`, which the AI assistant serves); `PLUGIN_TOOLS` collects them and `registerTools` iterates it. The handler runs its tool through the `guard` it is given, which turns a throw into an `Error: …` result and answers with the plugin's reason when `requires` isn't met: a new tool needs no edit to `tools/index.ts`.
- **An analysis page is declared once** — a `PageDefinition` in `packages/plugins/src/<plugin>/ui/page.tsx` (label, tooltip line, icon, what it renders from the shell's `PageHostProps`), listed in `PAGES` in `plugins/registry.ts`, whose key order is the top bar's. The shell's nav, command palette and canvas read that list, so `App.tsx` lists no page: what a page needs from the shell goes in `PageShellProps`, and a page opened with state (the Digest at a period, which the shell opens from a clicked notification) types it on its definition. The shell mounts `render` as a component, so it may use hooks.
- **A dashboard widget is declared once, in two halves** — core cannot import React. The core half is a `WidgetSpecDefinition` (its `WidgetSpec` arm, how `validate` reads it from views.yaml and `serialize` writes it back, and `defaultTopN` for a ranked widget), listed in `WIDGET_SPECS` (`packages/core/src/dashboards/widget-specs.ts`) and in the `WidgetSpec` union. The UI half is a `WidgetDefinition` (label, catalog line, component, the spec the editor starts from, its own inspector fields), listed in `WIDGETS` (`packages/plugins/src/dashboards/ui/widget-registry.ts`), whose key order is the editor's. Its type and helpers (`packages/ui/src/widgets/widget-definition.ts`, `widget.ts`) stay in ui and reach plugins through the ui kit, since every plugin that adds a widget writes one. Both lists are mapped over `WidgetType`, so a type missing from either fails tsc. The validator, serializer and inspector switch on no widget type: they call the type's definition, so the definitions of a widget another plugin adds (Baselines' `baseline`, Forecast's `burndown`) live in that plugin's folders. Validation error messages surface to users and are pinned by tests.
- **Dark mode default, light mode available** — two chart color palettes (standard + Okabe-Ito colorblind-safe), togglable.

## SQL Security — Parameterized Queries Required

**ALL database queries MUST use parameterized queries** — never string interpolation. Config files can be shared via git and could contain malicious values.

- **User-controlled values** (dates, filter values, thresholds, entity values) → use `QueryBuilder.addParam()` to produce `$1`, `$2`, ... placeholders
- **Identifiers** (dimension IDs, column names) → resolved by `resolveField` against the dimensions config allow-list; unknown identifiers throw `SecurityError`. Raw column identifiers interpolated as bare SQL (config `field`/`displayField`, rollup grain columns) are shape-checked by `isSafeColumnIdentifier` at config load AND by `assertSafeColumnIdentifier` at the producers: `tryResolveField` (every built-in `field` reaching a filter, group-by, rule or missing-tags query), the grain producers `rollupGrainColumns` / `rollupGrainDimensions`, and each caller-supplied `grainColumns` entry of `buildGrainProbeQuery`. IPC handlers that take a dimensions config from the renderer parse it with `parseDimensionsPayload` (= `validateDimensions`) before any fs or DuckDB work
- **Parquet path components** → validated where the `read_parquet` glob is built (`buildParquetSource`): `assertTier` / `assertBillingPeriod` reject unknown tiers and non-`YYYY-MM` periods; provider names are parse-validated at config load (`parseProviderName`). Path roots (data dir, org-accounts file, `COPY ... TO` targets) are not parameterizable and go through `sqlStringLiteral`, which quote-escapes them so a profile path like `C:\Users\o'brien` still parses (`rawGlobLiteral` in the desktop handlers wraps it for hand-built raw-tier globs)
- **Config string literals** interpolated into SQL (e.g. `missingValueTemplate`, `accountTagFallback`) → escaped with `sqlEscapeString`; alias/canonical values via the equivalent single-quote doubling in `buildAliasCases` (locked by DuckDB-executed tests in `sql-escaping.integration.test.ts` / `normalize-sql.test.ts`)

## Frontend Stack

- React 19 + shadcn/ui + Radix primitives (component library, copy-paste, fully owned)
- Tailwind CSS v4 (styling)
- visx from Airbnb (charts — D3 primitives as React components)
- TanStack Table (headless table with virtual scrolling)
- No animation library — Tailwind utilities for CSS motion, hand-rolled rAF where JS is needed. JS-driven motion must gate on `useReducedMotion` (`packages/ui/src/hooks/use-reduced-motion.ts`); CSS motion should use Tailwind's `motion-reduce:` variant.
- Motion that loops (a loader) animates `transform` or `opacity` only, through CSS or `element.animate`, so the compositor runs it. Never move it from `requestAnimationFrame`, by React state or by writing styles: on a dashboard of a few thousand nodes every such frame rebuilds the page's layers on the main thread (13 of each 16 ms, measured), and a state update per frame keeps `useQuery`'s transition-applied results from ever rendering. jsdom shows neither cost: check with a renderer CPU profile or trace in the built app.
- Lucide React (icons)
- Every button gets its pointer cursor and a hover/press state layer from the base layer of `packages/desktop/src/renderer/app.css` (a `background-image` tint of its text colour). Don't add press effects with `transform` or `filter`: they move the target between press and release, and make the button the containing block of what it positions. A button stretched over a card (`after:absolute after:inset-0`) sets `data-feedback="none"`, and the card draws the hover and press states; so does a `role="button"` surface with its own feedback (a chart's drag-to-select plot). cmdk writes `data-disabled="false"` on enabled items: a disabled selector is `[data-disabled]:not([data-disabled='false'])`, never bare `[data-disabled]`.
- A table row that expands is a pointer target only. Its state and the keyboard go through the disclosure button `DataTable` draws in a leading column (`aria-expanded`, `aria-controls`). Never put `aria-expanded`, `tabIndex` or a key handler on the `<tr>`: `aria-expanded` on a row means something only in a tree grid, and a focused row scrolls the page on Space.
- Rows that are tidied or sorted from their own text, with React keys taken from it (the tag editor's alias rules), stay pinned while the user types and re-sort only once focus leaves the list. Re-keying a row unmounts the focused input, or the button that focus or a click is heading to.
- A field that opens prefilled derives its value until the user edits it (`typed ?? initial`, as the setup wizard's workspace name does). An effect that writes the default into state can run after the user's first keystroke, and put the default back.
- What has to happen when the pointer arrives on an element (the unpinned Dashboards sidebar's edge strip) is read from `onPointerOver`, with a handler that can run twice, not from `onPointerEnter` or `onMouseEnter`. React builds its enter from a `pointerout` / `pointerover` pair, and Chromium sends no `pointerout` once the element the pointer was on has left the page, which a widget leaving its loading state does under a resting pointer: the enter never fires. In jsdom only a `pointerover` whose `relatedTarget` is an element React rendered shows it. A chart's hover highlight keeps its `onMouseEnter`: one missed there is repainted when the pointer crosses to the next mark.
- A request repeated on a timer starts none while the latest one is still out, when a newer request makes an older one's result stale (the shell's missing-periods check, `latestCheckOutSinceRef` in `packages/desktop/src/renderer/App.tsx`). Started every 10 s under requests that take longer, every result is dropped and the state never changes. Bound the wait (a minute there): a request that never settles would stop the timer for good.
- A mark a chart draws once per series and bucket (a stacked bar segment, a heatmap cell), so by the thousand on a real workspace, takes no `opacity`, `filter` or transform of its own: put the alpha in its color (`rgb(from <color> r g b / <alpha>)`), and fade them together through one inherited custom property, as the stacked bar's `--series-alpha` does. A few dozen marks (pie slices, top-N rows) can keep theirs. Each element with such a property is a compositing group, and Chromium regroups them all on every frame in which anything on the page moves: 6,500 segments at `opacity: 0.85` cost 5 ms of each frame, whatever moved. jsdom shows none of it: measure with `e2e/diag/layerize.diag.ts`.

## What NOT To Do

- Do NOT skip `npm run check`. Every change must pass before moving on.
- Do NOT open a PR ready for review (maintainer's local workflow, not a repository rule). It starts as a draft and turns ready only at the end of step 1 of "After pushing": `/code-review xhigh --fix` has run on it and the PR has the comment saying so.
- Do NOT consider a pushed change "done" (same local workflow) until `/code-review xhigh --fix` has been run on it, every `sentry[bot]` and `gitar-bot[bot]` comment is answered, and SonarCloud's new issues are triaged.
- Do NOT add `any`, `@ts-ignore`, or `eslint-disable` to make code compile.
- Do NOT write tests after implementation. Write them before or alongside.
- Do NOT import from `core` into `ui` for anything except types.
- Do NOT commit anything from `data/raw/`.
- Do NOT use `localStorage` or `sessionStorage` — this is Electron, use the state JSON files.
- Do NOT use Recharts — use visx for full visual control.
- Do NOT create a separate CSS file per component — use Tailwind utilities.
