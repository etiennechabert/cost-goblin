// Supply-chain policy for the GitHub workflows (#596, VULN-001/019/020/021).
//
// The release pipeline signs, notarizes and publishes the app, so any code that
// runs there before or beside the signing step can tamper with what ships. This
// suite pins the invariants that keep that code lockfile-only and the tokens
// least-privilege, so a later edit can't quietly reintroduce a run-time-resolved
// `npx pkg@^N`, a persisted checkout token, or a stray write scope.
//
// Each checker is a pure function over parsed workflow YAML and is self-tested
// on inline YAML first, so a checker that silently matches nothing can't make
// the real-workflow assertions pass vacuously.

import { readdirSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repoRoot = new URL('../../', import.meta.url);
const workflowsDir = new URL('.github/workflows/', repoRoot);

const NODE_VERSION = '^24.18.0';
/** The one job allowed another Node line: it tests the GCP exporter on the
 *  major its Docker image runs (pinned to the Dockerfile below). Still a range
 *  whose floor bundles npm >= 11.16. */
const NODE_VERSION_EXCEPTIONS = { 'ci.yml': { 'test-exporter-node26': '^26.3.0' } };
/** The only jobs that may hold a write scope: `publish` and `notes` create and
 *  publish the release; `publish-template` holds only `id-token: write`, to
 *  exchange GitHub's OIDC token for AWS credentials (pinned below). */
const WRITE_JOBS = { 'release.yml': ['publish', 'notes', 'publish-template'] };

/** Run-body patterns that resolve or execute code outside package-lock.json. */
const FORBIDDEN_RUN_PATTERNS = [
  // npx without --no-install falls back to fetching from the registry.
  /\bnpx\b(?!\s+--no-install\b)/,
  // Any of these re-resolves against the registry instead of the lockfile.
  /\bnpm\s+(install|i|add|exec|x|update|up)\b/,
  // Only ever needed to run an unpinned package's install script.
  /--allow-scripts\b/,
  // A version range on a package spec (`pkg@^2`, `@scope/pkg@~1`).
  /[\w/-]@[\^~]/,
  /\b(yarn|pnpm)\s+dlx\b/,
];

// ---------------------------------------------------------------- helpers

function loadWorkflows() {
  return readdirSync(workflowsDir)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .map((name) => ({ name, wf: parse(readFileSync(new URL(name, workflowsDir), 'utf8')) }));
}

function jobsOf(wf) {
  return Object.entries(wf.jobs ?? {});
}

function stepsOf(job) {
  return Array.isArray(job.steps) ? job.steps : [];
}

function usesAction(step, action) {
  return typeof step.uses === 'string' && step.uses.startsWith(`${action}@`);
}

/** A run body with its whole-line shell comments removed. */
function runBody(step) {
  if (typeof step.run !== 'string') return '';
  return step.run
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

function isWriteScope(permissions) {
  if (permissions === 'write-all') return true;
  if (permissions && typeof permissions === 'object') {
    return Object.values(permissions).some((v) => v === 'write');
  }
  return false;
}

/** Matches `npm ci` as a command (not `npm ci-foo`), with its trailing flags. */
const NPM_CI = /\bnpm\s+ci\b([^\n;&|]*)/g;

function npmCiInvocations(step) {
  return [...runBody(step).matchAll(NPM_CI)].map((m) => m[1].trim());
}

const ASSERT_SCRIPT = '.github/scripts/assert-npm-guards.sh';

// ---------------------------------------------------------------- checkers

function checkTopLevelPermissions(name, wf) {
  return 'permissions' in wf ? [] : [`${name}: no top-level permissions block`];
}

function checkCheckouts(name, wf) {
  const violations = [];
  let count = 0;
  for (const [jobName, job] of jobsOf(wf)) {
    for (const step of stepsOf(job)) {
      if (!usesAction(step, 'actions/checkout')) continue;
      count += 1;
      if (step.with?.['persist-credentials'] !== false) {
        violations.push(`${name} ${jobName}: checkout without persist-credentials: false`);
      }
    }
  }
  return { count, violations };
}

function checkWriteScopes(name, wf) {
  const allowed = WRITE_JOBS[name] ?? [];
  const violations = [];
  if (isWriteScope(wf.permissions)) violations.push(`${name}: top-level write scope`);
  for (const [jobName, job] of jobsOf(wf)) {
    if (isWriteScope(job.permissions) && !allowed.includes(jobName)) {
      violations.push(`${name} ${jobName}: write scope outside ${JSON.stringify(allowed)}`);
    }
  }
  return violations;
}

function checkSetupNode(name, wf) {
  const violations = [];
  let count = 0;
  for (const [jobName, job] of jobsOf(wf)) {
    for (const step of stepsOf(job)) {
      if (!usesAction(step, 'actions/setup-node')) continue;
      count += 1;
      const v = step.with?.['node-version'];
      if (v !== (NODE_VERSION_EXCEPTIONS[name]?.[jobName] ?? NODE_VERSION)) {
        violations.push(`${name} ${jobName}: setup-node node-version ${JSON.stringify(v)}`);
      }
    }
  }
  return { count, violations };
}

function checkRunBodies(name, wf) {
  const violations = [];
  for (const [jobName, job] of jobsOf(wf)) {
    for (const step of stepsOf(job)) {
      const body = runBody(step);
      for (const pattern of FORBIDDEN_RUN_PATTERNS) {
        const hit = body.match(pattern);
        if (hit) {
          const label = step.name ?? step.run.split('\n')[0];
          violations.push(`${name} ${jobName} "${label}": ${pattern} matched "${hit[0]}"`);
        }
      }
    }
  }
  return violations;
}

/** Every job that runs `npm ci` must run the guard assertion in an earlier step. */
function checkAssertBeforeNpmCi(name, wf) {
  const violations = [];
  for (const [jobName, job] of jobsOf(wf)) {
    let asserted = false;
    for (const step of stepsOf(job)) {
      if (npmCiInvocations(step).length > 0 && !asserted) {
        violations.push(`${name} ${jobName}: npm ci before ${ASSERT_SCRIPT}`);
      }
      if (runBody(step).includes(ASSERT_SCRIPT)) asserted = true;
    }
  }
  return violations;
}

/** The job that runs the manifest merge (contents: write) installs with no scripts. */
function checkMergeJobIgnoresScripts(name, wf) {
  const violations = [];
  let mergeJobs = 0;
  for (const [jobName, job] of jobsOf(wf)) {
    const steps = stepsOf(job);
    if (!steps.some((s) => runBody(s).includes('merge-update-manifests.mjs'))) continue;
    mergeJobs += 1;
    const installs = steps.flatMap(npmCiInvocations);
    if (installs.length === 0) violations.push(`${name} ${jobName}: merge job never runs npm ci`);
    for (const flags of installs) {
      if (!/(^|\s)--ignore-scripts(\s|$)/.test(flags)) {
        violations.push(`${name} ${jobName}: merge job runs npm ci without --ignore-scripts`);
      }
    }
  }
  return { mergeJobs, violations };
}

/** How often release.yml tries each artifact transfer before the job fails. */
const ARTIFACT_ATTEMPTS = 3;

/**
 * Every job's upload-artifact or download-artifact steps form one retry chain:
 * the same transfer tried ARTIFACT_ATTEMPTS times, each retry run only when the
 * attempt before it failed, and only the last one able to fail the job. The
 * steps between two attempts (a wait, clearing a failed download) are part of
 * the retry and run on the same condition. The actions give up on the first
 * network error, and a failed build job skips the whole release (v0.10.2).
 */
function checkArtifactRetries(name, wf, action) {
  const violations = [];
  let chains = 0;
  for (const [jobName, job] of jobsOf(wf)) {
    const steps = stepsOf(job);
    const attempts = steps.filter((s) => usesAction(s, action));
    if (attempts.length === 0) continue;
    chains += 1;
    const where = `${name} ${jobName} ${action}`;
    if (attempts.length !== ARTIFACT_ATTEMPTS) {
      violations.push(`${where}: ${String(attempts.length)} attempt(s), not ${String(ARTIFACT_ATTEMPTS)}`);
    }
    const [first] = attempts;
    attempts.forEach((step, i) => {
      const label = `${where} attempt ${String(i + 1)}`;
      const last = i === attempts.length - 1;
      if (last && attempts.length > 1 && (step['continue-on-error'] ?? false) !== false) {
        violations.push(`${label}: the last attempt must fail the job`);
      }
      if (!last && step['continue-on-error'] !== true) {
        violations.push(`${label}: a failure here would end the job before the retry`);
      }
      if (!last && typeof step.id !== 'string') violations.push(`${label}: no id for the retry to read`);
      if (step.uses !== first.uses) violations.push(`${label}: pins another version than attempt 1`);
      if (i === 0) {
        if (step.if !== undefined) violations.push(`${label}: conditional`);
        return;
      }
      const previous = attempts[i - 1];
      const gate = `steps.${String(previous.id)}.outcome == 'failure'`;
      if (step.if !== gate) {
        violations.push(`${label}: not gated on attempt ${String(i)} failing`);
      }
      // After an attempt that worked, nothing of the retry may run: an ungated
      // `rm -rf artifacts` would delete the download the job goes on to stage.
      for (const between of steps.slice(steps.indexOf(previous) + 1, steps.indexOf(step))) {
        if (between.if !== gate) {
          violations.push(`${label}: a step before it runs whether or not attempt ${String(i)} failed`);
        }
      }
      // A retry transfers what attempt 1 does. An upload may also have to
      // replace what a failed attempt left under the artifact's name.
      const { overwrite, ...rest } = step.with ?? {};
      if (!isDeepStrictEqual(rest, first.with ?? {})) {
        violations.push(`${label}: inputs differ from attempt 1`);
      }
      if (action === 'actions/upload-artifact' && overwrite !== true) {
        violations.push(`${label}: retry without overwrite: true`);
      }
    });
  }
  return { chains, violations };
}

function allSteps(wf) {
  return jobsOf(wf).flatMap(([jobName, job]) => stepsOf(job).map((step) => ({ jobName, step })));
}

// ---------------------------------------------------------------- self-tests

describe('workflow policy checkers (self-test on inline YAML)', () => {
  const bad = parse(`
jobs:
  build:
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@abc
      - uses: actions/setup-node@abc
        with:
          node-version: 24
      - run: npm ci
      - run: npx @sentry/cli@^2 x
      - run: |
          npm install --no-save js-yaml@^4
          node .github/scripts/merge-update-manifests.mjs a b c
  all:
    permissions: write-all
    steps: []
`);

  const good = parse(`
permissions: {}
jobs:
  publish:
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@abc
        with:
          persist-credentials: false
      - uses: actions/setup-node@abc
        with:
          node-version: '^24.18.0'
      - run: bash .github/scripts/assert-npm-guards.sh
      - run: npm ci --ignore-scripts
      - run: |
          # npx @sentry/cli@^2 used to run here
          npx --no-install electron-builder --mac
          node .github/scripts/merge-update-manifests.mjs a b c
`);

  it('flags a missing top-level permissions block', () => {
    expect(checkTopLevelPermissions('release.yml', bad)).toHaveLength(1);
    expect(checkTopLevelPermissions('release.yml', good)).toEqual([]);
  });

  it('flags a checkout that persists its token', () => {
    expect(checkCheckouts('release.yml', bad)).toEqual({
      count: 1,
      violations: ['release.yml build: checkout without persist-credentials: false'],
    });
    expect(checkCheckouts('release.yml', good)).toEqual({ count: 1, violations: [] });
  });

  it('flags a stray write scope but allows it on publish/notes in release.yml', () => {
    expect(checkWriteScopes('release.yml', bad)).toHaveLength(2);
    expect(checkWriteScopes('release.yml', good)).toEqual([]);
    expect(checkWriteScopes('ci.yml', good)).toHaveLength(1);
    expect(checkWriteScopes('x.yml', { permissions: { contents: 'write' }, jobs: {} })).toHaveLength(1);
  });

  it('flags a setup-node without the pinned node-version range', () => {
    expect(checkSetupNode('ci.yml', bad).violations).toHaveLength(1);
    expect(checkSetupNode('ci.yml', good)).toEqual({ count: 1, violations: [] });
  });

  it('allows the exporter job its own Node line, and only that job, only in ci.yml', () => {
    const exporterJob = (version) => parse(`
jobs:
  test-exporter-node26:
    steps:
      - uses: actions/setup-node@abc
        with:
          node-version: '${version}'
`);
    expect(checkSetupNode('ci.yml', exporterJob('^26.3.0')).violations).toEqual([]);
    expect(checkSetupNode('ci.yml', exporterJob('^24.18.0')).violations).toHaveLength(1);
    expect(checkSetupNode('release.yml', exporterJob('^26.3.0')).violations).toHaveLength(1);
    expect(checkSetupNode('ci.yml', parse(`
jobs:
  lint:
    steps:
      - uses: actions/setup-node@abc
        with:
          node-version: '^26.3.0'
`)).violations).toHaveLength(1);
  });

  it('flags run-time-resolved packages but not comments or npx --no-install', () => {
    const hits = checkRunBodies('release.yml', bad);
    expect(hits.some((h) => h.includes('npx @sentry/cli@^2'))).toBe(true);
    expect(hits.some((h) => h.includes('npm install'))).toBe(true);
    expect(hits.some((h) => h.includes('js-yaml@^'))).toBe(true);
    expect(checkRunBodies('release.yml', good)).toEqual([]);
  });

  it.each([
    'npx --yes --allow-scripts=@sentry/cli @sentry/cli@^2 sourcemaps inject out',
    'npx sentry-cli --version',
    'npm i left-pad',
    'npm exec -- foo',
    'npm update',
    'pnpm dlx foo',
    'yarn dlx foo',
    'node x.js @scope/pkg@~1',
  ])('flags run body %j', (run) => {
    expect(checkRunBodies('release.yml', { jobs: { j: { steps: [{ run }] } } })).not.toEqual([]);
  });

  it('requires the guard assertion before any npm ci', () => {
    expect(checkAssertBeforeNpmCi('release.yml', bad)).toEqual(['release.yml build: npm ci before .github/scripts/assert-npm-guards.sh']);
    expect(checkAssertBeforeNpmCi('release.yml', good)).toEqual([]);
  });

  it('requires --ignore-scripts on npm ci in the manifest-merge job', () => {
    expect(checkMergeJobIgnoresScripts('release.yml', bad)).toEqual({
      mergeJobs: 1,
      violations: ['release.yml build: merge job runs npm ci without --ignore-scripts'],
    });
    expect(checkMergeJobIgnoresScripts('release.yml', good)).toEqual({ mergeJobs: 1, violations: [] });
  });

  describe('artifact retry chains', () => {
    const upload = 'actions/upload-artifact';
    const chain = (...steps) => ({ jobs: { build: { steps } } });
    const first = { id: 'a', 'continue-on-error': true, uses: `${upload}@abc`, with: { name: 'dist', path: 'dist/*' } };
    const second = {
      id: 'b',
      if: "steps.a.outcome == 'failure'",
      'continue-on-error': true,
      uses: `${upload}@abc`,
      with: { name: 'dist', path: 'dist/*', overwrite: true },
    };
    const last = { if: "steps.b.outcome == 'failure'", uses: `${upload}@abc`, with: { name: 'dist', path: 'dist/*', overwrite: true } };
    const wait = { if: "steps.a.outcome == 'failure'", run: 'sleep 30' };

    it('accepts three attempts, each retry gated on the one before, waits between them or not', () => {
      expect(checkArtifactRetries('release.yml', chain(first, wait, second, last), upload)).toEqual({ chains: 1, violations: [] });
      expect(checkArtifactRetries('release.yml', chain({ run: 'true' }), upload)).toEqual({ chains: 0, violations: [] });
    });

    it('compares a retry with attempt 1 input by input, in whatever order they are written', () => {
      const reordered = { ...last, with: { overwrite: true, path: 'dist/*', name: 'dist' } };
      expect(checkArtifactRetries('release.yml', chain(first, second, reordered), upload).violations).toEqual([]);
    });

    it('accepts a download chain, whose retries take no overwrite', () => {
      const download = 'actions/download-artifact';
      const steps = [
        { id: 'a', 'continue-on-error': true, uses: `${download}@abc`, with: { path: 'artifacts' } },
        { id: 'b', if: "steps.a.outcome == 'failure'", 'continue-on-error': true, uses: `${download}@abc`, with: { path: 'artifacts' } },
        { if: "steps.b.outcome == 'failure'", uses: `${download}@abc`, with: { path: 'artifacts' } },
      ];
      expect(checkArtifactRetries('release.yml', chain(...steps), download)).toEqual({ chains: 1, violations: [] });
    });

    it.each([
      ['a single attempt', [{ uses: `${upload}@abc`, with: first.with }], '1 attempt(s), not 3'],
      ['a last attempt that cannot fail the job', [first, second, { ...last, 'continue-on-error': true }], 'the last attempt must fail the job'],
      ['a first attempt that fails the job', [{ ...first, 'continue-on-error': false }, second, last], 'would end the job before the retry'],
      ['an attempt the retry cannot name', [{ ...first, id: undefined }, second, last], 'no id for the retry to read'],
      ['a conditional first attempt', [{ ...first, if: 'false' }, second, last], 'attempt 1: conditional'],
      ['a retry that always runs', [first, { ...second, if: 'always()' }, last], 'attempt 2: not gated on attempt 1 failing'],
      ['a last attempt gated on the first', [first, second, { ...last, if: second.if }], 'attempt 3: not gated on attempt 2 failing'],
      ['a step between attempts that always runs', [first, { run: 'rm -rf dist' }, second, last], 'attempt 2: a step before it runs whether or not attempt 1 failed'],
      ['a retry on another version', [first, { ...second, uses: `${upload}@def` }, last], 'attempt 2: pins another version'],
      ['a retry uploading other files', [first, second, { ...last, with: { ...last.with, path: 'out/*' } }], 'attempt 3: inputs differ'],
      ['a retry that cannot replace a partial upload', [first, { ...second, with: first.with }, last], 'attempt 2: retry without overwrite: true'],
    ])('flags %s', (_label, steps, message) => {
      const { violations } = checkArtifactRetries('release.yml', chain(...steps), upload);
      expect(violations.join('\n')).toContain(message);
    });
  });
});

// ---------------------------------------------------------------- real workflows

describe('workflow policy (.github/workflows)', () => {
  const workflows = loadWorkflows();
  const byName = Object.fromEntries(workflows.map(({ name, wf }) => [name, wf]));
  const release = byName['release.yml'];
  const ci = byName['ci.yml'];
  const cla = byName['cla.yml'];

  it('finds the workflows it polices', () => {
    expect(release).toBeDefined();
    expect(ci).toBeDefined();
    expect(cla).toBeDefined();
  });

  it('declares top-level permissions in every workflow', () => {
    expect(workflows.flatMap(({ name, wf }) => checkTopLevelPermissions(name, wf))).toEqual([]);
  });

  it('never persists the checkout token', () => {
    const results = workflows.map(({ name, wf }) => checkCheckouts(name, wf));
    expect(results.reduce((n, r) => n + r.count, 0)).toBeGreaterThanOrEqual(8);
    expect(results.flatMap((r) => r.violations)).toEqual([]);
  });

  it('grants write scopes only to release.yml publish, notes and publish-template', () => {
    expect(workflows.flatMap(({ name, wf }) => checkWriteScopes(name, wf))).toEqual([]);
  });

  // The one-click AWS setup's template upload (docs/aws-one-click-setup-design.md
  // §6). It can reach an AWS account, so it gets the least it needs: an OIDC
  // token and nothing else, only in the release environment the AWS role
  // trusts, off until both variables are set, and no npm code at all: it
  // uploads the committed, drift-tested template with the runner's AWS CLI.
  it('release.yml publish-template holds only an OIDC token, in the release environment, and runs no npm code', () => {
    const job = release.jobs['publish-template'];
    expect(job).toBeDefined();
    expect(job.permissions).toEqual({ 'id-token': 'write' });
    expect(job.environment).toBe('release');
    expect(job.if).toContain('vars.TEMPLATE_BUCKET');
    expect(job.if).toContain('vars.TEMPLATE_ROLE_ARN');
    expect(job.if).toContain('vars.TEMPLATE_REGION');
    const bodies = stepsOf(job).filter((step) => typeof step.run === 'string').map(runBody).join('\n');
    expect(bodies).not.toMatch(/\bnpm\b|\bnpx\b|\byarn\b/);
    expect(stepsOf(job).filter((step) => step.uses !== undefined && !usesAction(step, 'actions/checkout'))).toEqual([]);
    expect(bodies).toContain('scripts/aws-exports/costgoblin-exports.yaml');
    // Queued with the builds, so the release environment's one approval covers
    // it; a `needs` would queue it later and ask the maintainer a second time.
    expect(job.needs).toBeUndefined();
    // ...and since nothing waits for the build's own tag check, the job runs
    // that check itself, before it uploads anything.
    const runs = stepsOf(job).map((step) => (typeof step.run === 'string' ? runBody(step) : ''));
    const check = runs.findIndex((body) => body.includes('packages/desktop/package.json'));
    const upload = runs.findIndex((body) => body.includes('aws s3 cp'));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(upload).toBeGreaterThan(check);
  });

  it('release.yml defaults every job to no permissions', () => {
    expect(release.permissions).toEqual({});
  });

  it('ci.yml grants read-only contents', () => {
    expect(ci.permissions).toEqual({ contents: 'read' });
  });

  // The CLA check decides what may merge, so a pull request must not be able
  // to rewrite it, and it must never hold a token a fork could misuse.
  it('cla.yml is read-only and triggered by pull_request, never pull_request_target', () => {
    expect(cla.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    expect(Object.keys(cla.on)).toEqual(['pull_request']);
  });

  it("cla.yml runs main's copy of the check, taken from the test merge's first parent", () => {
    const steps = jobsOf(cla).flatMap(([, job]) => stepsOf(job));
    // One checkout, of the default ref (the test merge commit), deep enough to
    // reach its parents. A `ref:` here would read the base at a commit the
    // merged file wasn't built on.
    const checkouts = steps.filter((s) => usesAction(s, 'actions/checkout'));
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0].with?.ref).toBeUndefined();
    expect(checkouts[0].with?.['fetch-depth']).toBe(2);
    const runs = steps.map(runBody).filter(Boolean).join('\n');
    expect(runs).toMatch(/git show HEAD\^1:\.github\/scripts\/check-cla\.mjs > "\$RUNNER_TEMP\/cla\/check-cla\.mjs"/);
    expect(runs).toMatch(/node "\$RUNNER_TEMP\/cla\/check-cla\.mjs"/);
    // Nothing from the pull request's tree is executed.
    expect(runs).not.toMatch(/\b(node|bash|sh|source)\s+"?(\.\/|\$GITHUB_WORKSPACE|\.github)/);
  });

  it(`pins every setup-node to ${NODE_VERSION} (npm >= 11.16)`, () => {
    const results = workflows.map(({ name, wf }) => checkSetupNode(name, wf));
    expect(results.reduce((n, r) => n + r.count, 0)).toBeGreaterThanOrEqual(6);
    expect(results.flatMap((r) => r.violations)).toEqual([]);
  });

  it('tests the GCP exporter on the Node major its Docker image runs', () => {
    const dockerfile = readFileSync(new URL('scripts/gcp-focus-exporter/Dockerfile', repoRoot), 'utf8');
    // Any tag variant or digest pin: node:26-slim, node:26-bookworm-slim@sha256:…
    const imageMajor = /^FROM node:(\d+)\b/m.exec(dockerfile)?.[1];
    const job = ci.jobs?.['test-exporter-node26'];
    const setupNode = stepsOf(job).find((step) => usesAction(step, 'actions/setup-node'));
    const ciMajor = /^\^(\d+)\./.exec(String(setupNode?.with?.['node-version']))?.[1];
    expect(imageMajor, 'Dockerfile has no FROM node:<major> line').toBeDefined();
    expect(ciMajor).toBe(imageMajor);
    expect(stepsOf(job).map(runBody).join('\n')).toMatch(/vitest run --project scripts scripts\/gcp-focus-exporter\//);
  });

  it('release.yml runs only lockfile-pinned code', () => {
    expect(checkRunBodies('release.yml', release)).toEqual([]);
  });

  it('release.yml asserts the npm guards before every npm ci', () => {
    expect(checkAssertBeforeNpmCi('release.yml', release)).toEqual([]);
  });

  it('release.yml installs with --ignore-scripts in the manifest-merge job', () => {
    expect(checkMergeJobIgnoresScripts('release.yml', release)).toEqual({ mergeJobs: 1, violations: [] });
  });

  it('release.yml hard-fails a broken Sentry debug-ID inject, without a token', () => {
    const inject = allSteps(release).filter(({ step }) => runBody(step).includes('sourcemaps inject'));
    expect(inject).toHaveLength(1);
    const [{ step }] = inject;
    expect(step['continue-on-error'] ?? false).toBe(false);
    expect(runBody(step)).not.toMatch(/\bupload\b/);
    expect(JSON.stringify(step.env ?? {})).not.toContain('SENTRY_AUTH_TOKEN');
    expect(runBody(step)).toMatch(/^node node_modules\/@sentry\/cli\/bin\/sentry-cli sourcemaps inject\b/);
  });

  it('release.yml runs sentry-cli only from the lockfile-installed package path', () => {
    // Not `npx --no-install sentry-cli`: npm 11.16/11.17 don't link .bin for a
    // package whose install script is denied, so npx would find nothing.
    const calls = allSteps(release)
      .flatMap(({ step }) => runBody(step).split('\n'))
      .filter((line) => /\bsentry-cli\b/.test(line));
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const line of calls) {
      expect(line.trim()).toMatch(/^node node_modules\/@sentry\/cli\/bin\/sentry-cli /);
    }
  });

  it('release.yml tries each artifact upload and download three times before failing the job', () => {
    // One build job per platform and arch runs these steps, so the chain covers
    // every installer. `publish` downloads what they uploaded.
    expect(checkArtifactRetries('release.yml', release, 'actions/upload-artifact')).toEqual({ chains: 1, violations: [] });
    expect(checkArtifactRetries('release.yml', release, 'actions/download-artifact')).toEqual({ chains: 1, violations: [] });
    expect(stepsOf(release.jobs.build).some((s) => usesAction(s, 'actions/upload-artifact'))).toBe(true);
    expect(stepsOf(release.jobs.publish).some((s) => usesAction(s, 'actions/download-artifact'))).toBe(true);
  });

  it("release.yml uploads the build job's DIST_FILES, which name every file `publish` stages", () => {
    // The attempts read one list from the job's env. A name that resolves to
    // nothing would fail all three, after the installers are built and signed.
    const build = release.jobs.build;
    const uploads = stepsOf(build).filter((s) => usesAction(s, 'actions/upload-artifact'));
    const fromJobEnv = '${{ env.DIST_FILES }}';
    expect(uploads.map((s) => s.with?.path)).toEqual([fromJobEnv, fromJobEnv, fromJobEnv]);
    const uploaded = String(build.env?.DIST_FILES ?? '').split('\n').filter((line) => line !== '');
    // What `publish` copies out of artifacts/: the `find -name` patterns, and
    // the per-arch update manifests it reads by name.
    const stage = stepsOf(release.jobs.publish).map(runBody).find((body) => body.includes('find artifacts'));
    const staged = [...String(stage).matchAll(/-name '([^']+)'/g)].map((m) => `dist/${m[1]}`);
    expect(staged.length).toBeGreaterThanOrEqual(8);
    expect(uploaded).toEqual(expect.arrayContaining([...staged, 'dist/latest*.yml']));
  });

  it('release.yml keeps the build artifacts long enough to re-run a failed job', () => {
    // `gh run rerun --failed` rebuilds only the failed arch; publish then needs
    // the other builds' artifacts to still be there.
    const uploads = stepsOf(release.jobs.build).filter((s) => usesAction(s, 'actions/upload-artifact'));
    expect(uploads.map((s) => s.with?.['retention-days'])).toEqual([3, 3, 3]);
  });

  it('ci.yml fails the sonarcloud job on a failed quality gate for pull requests', () => {
    // Without the wait the scan only uploads and the job is always green, so a
    // red gate never reaches the required `sonarcloud` check.
    const job = ci.jobs.sonarcloud;
    const scan = stepsOf(job).find((s) => usesAction(s, 'SonarSource/sonarqube-scan-action'));
    expect(scan).toBeDefined();
    const args = String(scan?.with?.args ?? '');
    expect(args).toContain("github.event_name == 'pull_request'");
    expect(args).toContain('-Dsonar.qualitygate.wait=true');
    expect(job['continue-on-error']).toBeUndefined();
    expect(scan?.['continue-on-error']).toBeUndefined();
  });

  it('ci.yml runs the e2e shards with the window shown under xvfb', () => {
    // A hidden window on Linux starves requestAnimationFrame (~1-5 fps) and
    // every Playwright click waits on frames: the suites ran ~8x slower.
    const steps = stepsOf(ci.jobs['test-e2e']);
    const playwrightRuns = steps.filter((s) => runBody(s).includes('playwright test'));
    expect(playwrightRuns.length).toBeGreaterThan(0);
    for (const step of playwrightRuns) {
      expect(runBody(step)).toMatch(/^xvfb-run /);
      expect(step.env?.COSTGOBLIN_HEADLESS).toBe('0');
    }
  });

  it('ci.yml type-checks every project `npm run check` does, e2e/ included', () => {
    // The list of projects is written twice, and e2e/ was in neither: a suite
    // could call a preload bridge method that no longer exists and only fail
    // at run time. A project in one list only is checked locally or in CI,
    // not both.
    const tscProjects = (text) => [...text.matchAll(/\btsc --noEmit -p (\S+)/g)].map((m) => m[1]).sort();
    const pkg = JSON.parse(readFileSync(new URL('package.json', repoRoot), 'utf8'));
    const local = tscProjects(pkg.scripts.check);
    const inCi = tscProjects(stepsOf(ci.jobs.lint).map(runBody).join('\n'));
    expect(local).toContain('e2e/tsconfig.json');
    expect(inCi).toEqual(local);
  });

  // CLAUDE.md promises this for every CI/release job: the guards fail open on
  // an npm that doesn't know them, and any job's `npm ci` runs dependency
  // install scripts.
  it('every ci.yml job asserts the npm guards before npm ci', () => {
    expect(checkAssertBeforeNpmCi('ci.yml', ci)).toEqual([]);
  });
});

// ---------------------------------------------------------------- npm settings

function readNpmrc() {
  const entries = {};
  for (const raw of readFileSync(new URL('.npmrc', repoRoot), 'utf8').split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) entries[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return entries;
}

describe('npm supply-chain settings', () => {
  const npmrc = readNpmrc();
  const pkg = JSON.parse(readFileSync(new URL('package.json', repoRoot), 'utf8'));

  it('.npmrc enables strict-allow-scripts, engine-strict and a min-release-age', () => {
    expect(npmrc['strict-allow-scripts']).toBe('true');
    expect(npmrc['engine-strict']).toBe('true');
    expect(npmrc['min-release-age']).toMatch(/^[0-9]+$/);
    expect(Number(npmrc['min-release-age'])).toBeGreaterThanOrEqual(1);
  });

  it('root package.json pins the release tooling as devDependencies', () => {
    expect(pkg.devDependencies).toHaveProperty('@sentry/cli');
    expect(pkg.devDependencies).toHaveProperty('js-yaml');
  });

  it('denies @sentry/cli its install script (the binary comes from its platform optionals)', () => {
    expect(pkg.allowScripts['@sentry/cli']).toBe(false);
  });

  // The registry lists `install: node-gyp rebuild` for fsevents (its publish
  // had a binding.gyp), but the tarball ships a prebuilt universal
  // fsevents.node and no gyp file, so there is nothing to build. A rebuild
  // could not run anyway: node-gyp cannot extract its headers with tar 8.
  it('denies fsevents its install script (the tarball ships the prebuilt binary)', () => {
    expect(pkg.allowScripts.fsevents).toBe(false);
  });

  it('does not disable the root engines check with devEngines', () => {
    expect(pkg).not.toHaveProperty('devEngines');
  });
});
