// Which tar electron-builder and node-gyp resolve.
//
// tar 7.5.23 carries the advisories that fail the security audit, and only
// 8.0.2 fixes them: no 7.x release does. app-builder-lib (^7.5.7) and node-gyp
// (^7.5.4) still ask for tar 7, so the root package.json's `overrides` force
// "tar": "^8.0.2" under both. tar 8 is a new API. app-builder-lib's calls
// (extract and create, each with `file`) work as before, but node-gyp's header
// download pipes the response into `tar.extract({ strip, cwd, filter, onwarn })`
// with no `file`. tar 8 answers that with a promise that rejects ("extract needs
// input or file") instead of a writable stream, so the download extracts
// nothing and node-gyp stops with "There was a fatal problem while
// downloading/extracting the tarball". While the override forces tar 8 on
// node-gyp, electron-builder must not run it: electron-builder.yml keeps
// npmRebuild and nodeGypRebuild off. These tests fail when that changes, and
// when no package asks for tar 7 any more (or one asks for a later major), so
// the override is dropped instead of holding tar at 8 from then on.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repoRoot = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, repoRoot), 'utf8');

const TAR = 'tar';
const FIXED = '8.0.2';

const lock = JSON.parse(read('package-lock.json')).packages;

// A release version as [major, minor, patch]; undefined for anything else.
function release(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  return match === null ? undefined : match.slice(1).map(Number);
}

const FIXED_PARTS = release(FIXED);

// Whether [major, minor, patch] `a` comes before `b`.
function precedes(a, b) {
  const differs = a.findIndex((part, i) => part !== b[i]);
  return differs !== -1 && a[differs] < b[differs];
}

// The first version a ^ or ~ range no longer allows.
function rangeEnd(operator, [major, minor, patch]) {
  if (operator === '~') return [major, minor + 1, 0];
  if (major > 0) return [major + 1, 0, 0];
  if (minor > 0) return [0, minor + 1, 0];
  return [0, 0, patch + 1];
}

// What a dependency's tar spec asks for, next to FIXED: 'older' when every
// version it allows comes before FIXED, 'newer-major' when its lowest version
// is past FIXED's major, 'fixed' otherwise, and 'unknown' for a spec this test
// can't read (anything but an exact version or a ^, ~ or >= range).
function classify(spec) {
  const match = /^(\^|~|>=)?\s*(\d+\.\d+\.\d+)$/.exec(spec ?? '');
  if (match === null) return 'unknown';
  const [, operator, version] = match;
  const lowest = release(version);
  if (lowest[0] > FIXED_PARTS[0]) return 'newer-major';
  if (operator === '>=') return 'fixed';
  const end = operator === undefined ? undefined : rangeEnd(operator, lowest);
  const allowsFixed = end === undefined ? !precedes(lowest, FIXED_PARTS) : precedes(FIXED_PARTS, end);
  return allowsFixed ? 'fixed' : 'older';
}

// The lockfile entry Node's resolution finds for `name` from the package
// installed at `from`: its own node_modules first, then each enclosing one.
function resolveFrom(from, name) {
  for (let dir = from; ; ) {
    const prefix = dir === '' ? '' : `${dir}/`;
    const candidate = `${prefix}node_modules/${name}`;
    if (Object.hasOwn(lock, candidate)) return candidate;
    if (dir === '') return undefined;
    const parent = dir.lastIndexOf('node_modules/');
    dir = parent === -1 ? '' : dir.slice(0, parent).replace(/\/$/, '');
  }
}

// Every lockfile package that depends on tar, with the spec it declares.
const dependents = Object.entries(lock).flatMap(([path, entry]) => {
  const spec = entry.dependencies?.[TAR] ?? entry.optionalDependencies?.[TAR];
  return spec === undefined ? [] : [{ path, spec }];
});

// Whether package.json's overrides pin tar anywhere: at the top level as now,
// under a version-qualified key, or under another package.
function forcesTar(overrides) {
  return Object.entries(overrides ?? {}).some(
    ([key, value]) =>
      key === TAR ||
      key.startsWith(`${TAR}@`) ||
      (typeof value === 'object' && value !== null && forcesTar(value)),
  );
}

describe('tar used by electron-builder and node-gyp', () => {
  it('is never run through node-gyp while node-gyp is forced onto tar 8', () => {
    const forcedNodeGyps = dependents.filter(({ path, spec }) => {
      if (!path.endsWith('node_modules/node-gyp')) return false;
      const resolved = resolveFrom(path, TAR);
      const version = release(resolved === undefined ? undefined : lock[resolved].version);
      return version !== undefined && version[0] >= FIXED_PARTS[0] && classify(spec) === 'older';
    });
    if (forcedNodeGyps.length === 0) return;
    const builder = parse(read('electron-builder.yml'));
    expect(
      { npmRebuild: builder.npmRebuild, nodeGypRebuild: builder.nodeGypRebuild ?? false },
      `${forcedNodeGyps.map(({ path, spec }) => `${path} asks for ${TAR} ${spec}`).join(', ')} but resolves ` +
        `${TAR} >= ${FIXED} through package.json's overrides, and its header download fails with tar 8 ` +
        '(see the comment at the top of this file). Keep npmRebuild and nodeGypRebuild false in ' +
        'electron-builder.yml until node-gyp asks for tar 8 itself.',
    ).toEqual({ npmRebuild: false, nodeGypRebuild: false });
  });

  it('is forced only while a dependency asks for tar 7', () => {
    expect(dependents, 'no package in the lockfile depends on tar any more').not.toEqual([]);
    const unreadable = dependents.filter(({ spec }) => classify(spec) === 'unknown');
    expect(
      unreadable.map(({ path, spec }) => `${path} asks for ${TAR} ${spec}`),
      'this test reads exact versions and ^, ~ and >= ranges only: teach classify() the new spec',
    ).toEqual([]);
    if (!forcesTar(JSON.parse(read('package.json')).overrides)) return;
    const newerMajor = dependents.filter(({ spec }) => classify(spec) === 'newer-major');
    expect(
      newerMajor.map(({ path, spec }) => `${path} asks for ${TAR} ${spec}`),
      `package.json's overrides hold ${TAR} at ^${FIXED}, below what these packages ask for: drop the override.`,
    ).toEqual([]);
    expect(
      dependents.filter(({ spec }) => classify(spec) === 'older').map(({ path }) => path),
      `every package that depends on ${TAR} now asks for >= ${FIXED} itself: remove ${TAR} from package.json's ` +
        'overrides, or it stays pinned at the forced version as they move on.',
    ).not.toEqual([]);
  });
});
