// The signup worker's version-scoped overrides.
//
// wrangler's miniflare pins its dependencies to exact versions, so an advisory
// on one of them stays open until wrangler ships a miniflare that moves the
// pin. workers/signup/package.json lifts such a pin with an override keyed on
// the exact version (`"ws@8.21.0": "8.23.1"`). npm applies such a key to every
// dependency spec that includes that version: the exact pin, and also a range
// around it (`^8.20.0`), should a package ever ask for one. A later exact pin
// is out of its reach, so the override can never hold back, or downgrade, the
// version a later miniflare asks for.
//
// The cost of that scoping is that the override stops doing anything, without
// a word, the day miniflare's pin moves. This test fails then, so the entry is
// removed instead of lingering. It also fails on an override that isn't scoped
// to a version, which would keep applying to every later pin.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const repoRoot = new URL('../../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, repoRoot), 'utf8'));

const overrides = Object.entries(read('workers/signup/package.json').overrides ?? {});
const lock = read('workers/signup/package-lock.json').packages;

// Every `name: spec` pair a package in the lockfile asks for.
const asked = new Set(
  Object.values(lock).flatMap((entry) =>
    ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((field) =>
      Object.entries(entry[field] ?? {}).map(([name, spec]) => `${name}@${spec}`),
    ),
  ),
);

describe('signup worker overrides', () => {
  it('scopes every override to the exact version it replaces', () => {
    for (const [key, target] of overrides) {
      expect(key, `override "${key}" must be keyed "<name>@<exact version>"`).toMatch(/^(@[^@/]+\/)?[^@/]+@\d+\.\d+\.\d+$/);
      expect(target, `override "${key}" must point at an exact version`).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('keeps no override whose pin no package asks for any more', () => {
    const stale = overrides.map(([key]) => key).filter((key) => !asked.has(key));
    expect(stale, 'remove these overrides from workers/signup/package.json').toEqual([]);
  });

  it('installs the version each override points at', () => {
    for (const [key, target] of overrides) {
      const name = key.slice(0, key.lastIndexOf('@'));
      const installed = Object.entries(lock)
        .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
        .map(([, entry]) => entry.version);
      expect(installed, `${name} in workers/signup/package-lock.json`).toContain(target);
    }
  });
});
