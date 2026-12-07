// Policy for .github/dependabot.yml.
//
// Two things a later edit could quietly break:
//
// - The 7-day soak. Every update entry keeps `cooldown.default-days` at 7 or
//   more, and no per-level or per-package rule shortens it. Grouping never
//   weakens it: the cooldown filters each package's candidate versions before
//   groups are formed. Security updates skip it by Dependabot's design, grouped
//   or not. A cooldown.include list counts as shortening it: the soak then
//   covers only the packages it names.
//
// - Every update landing in a group, bar what a catch-all deliberately
//   excludes (the exporter's BigQuery client). Dependabot gives a package to
//   its most specific matching group, but only weighs groups whose update-types
//   overlap (dependabot-core's DependencyGroupEngine). So a named group limited
//   to some update types, beside a catch-all "*" group with no update-types,
//   takes the package away from the catch-all for every update type and then
//   drops the types it doesn't list: Electron minors arrived as their own PRs
//   (#866, #870) behind an Electron-majors-only group. Catch-alls that list update-types
//   must cover major, minor and patch between them, and a named group that
//   shares a type with one of them takes its packages for all of that
//   catch-all's types, so it must list them all.
//
// Each checker is a pure function over parsed YAML, self-tested on inline YAML
// first, so one that silently matches nothing can't pass the real file.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const MIN_COOLDOWN_DAYS = 7;
const ALL_UPDATE_TYPES = ['major', 'minor', 'patch'];
/** Ecosystems that get security updates and so need a group for them. */
const SECURITY_ECOSYSTEMS = new Set(['npm', 'github-actions']);

const label = (entry) => `${entry['package-ecosystem']} ${entry.directory}`;

const groupsOf = (entry) => Object.entries(entry.groups ?? {});

const isSecurityGroup = (group) => group['applies-to'] === 'security-updates';

const isCatchAll = (group) => (group.patterns ?? []).includes('*');

/** Cooldown violations: missing, under the minimum, or with an escape hatch. */
function cooldownViolations(config) {
  const out = [];
  for (const entry of config.updates ?? []) {
    const cooldown = entry.cooldown;
    if (cooldown === undefined || cooldown === null) {
      out.push(`${label(entry)}: no cooldown`);
      continue;
    }
    for (const [key, value] of Object.entries(cooldown)) {
      if (key === 'include') {
        if (!(Array.isArray(value) && value.includes('*'))) {
          out.push(`${label(entry)}: cooldown.include limits the soak to the packages it lists`);
        }
      } else if (key === 'exclude') {
        out.push(`${label(entry)}: cooldown.exclude lets packages skip the soak`);
      } else if (!(typeof value === 'number' && value >= MIN_COOLDOWN_DAYS)) {
        out.push(`${label(entry)}: cooldown.${key} is ${String(value)}, under ${MIN_COOLDOWN_DAYS} days`);
      }
    }
    if (cooldown['default-days'] === undefined) {
      out.push(`${label(entry)}: cooldown has no default-days (Dependabot defaults to 3)`);
    }
  }
  return out;
}

/** Version-update grouping that would leave some updates ungrouped. */
function strandedUpdateViolations(config) {
  const out = [];
  for (const entry of config.updates ?? []) {
    const versionGroups = groupsOf(entry).filter(([, group]) => !isSecurityGroup(group));
    const catchAlls = versionGroups.filter(([, group]) => isCatchAll(group));
    if (catchAlls.length === 0) continue;
    const untypedCatchAll = catchAlls.some(([, group]) => group['update-types'] === undefined);
    if (!untypedCatchAll) {
      const covered = new Set(catchAlls.flatMap(([, group]) => group['update-types']));
      const missing = ALL_UPDATE_TYPES.filter((type) => !covered.has(type));
      if (missing.length > 0) {
        out.push(`${label(entry)}: no catch-all group takes ${missing.join(', ')} updates`);
      }
    }
    for (const [name, group] of versionGroups) {
      const types = group['update-types'];
      if (isCatchAll(group) || types === undefined) continue;
      if (untypedCatchAll) {
        out.push(
          `${label(entry)}: group ${name} lists update-types beside a catch-all without them, ` +
            'so the update types it leaves out come as ungrouped PRs',
        );
        continue;
      }
      // A typed catch-all that shares a type with this group loses its matching
      // packages to it for every type it lists, not just the shared ones.
      for (const [catchAllName, catchAll] of catchAlls) {
        const catchAllTypes = catchAll['update-types'];
        if (!catchAllTypes.some((type) => types.includes(type))) continue;
        const dropped = catchAllTypes.filter((type) => !types.includes(type));
        if (dropped.length > 0) {
          out.push(
            `${label(entry)}: group ${name} takes packages from ${catchAllName} ` +
              `but leaves out its ${dropped.join(', ')} updates`,
          );
        }
      }
    }
  }
  return out;
}

/** npm/actions entries whose advisory fixes would each come as their own PR. */
function missingSecurityGroups(config) {
  return (config.updates ?? [])
    .filter((entry) => SECURITY_ECOSYSTEMS.has(entry['package-ecosystem']))
    .filter((entry) => !groupsOf(entry).some(([, group]) => isSecurityGroup(group) && isCatchAll(group)))
    .map((entry) => `${label(entry)}: no security-updates group`);
}

describe('dependabot policy checkers (self-test on inline YAML)', () => {
  const entry = (extra) => `
updates:
  - package-ecosystem: "npm"
    directory: "/"
${extra}`;

  it('requires a cooldown of at least 7 days, with no shorter level and no exclusions', () => {
    expect(cooldownViolations(parse(entry('')))).toEqual(['npm /: no cooldown']);
    expect(cooldownViolations(parse(entry('    cooldown:\n      default-days: 3')))).toEqual([
      'npm /: cooldown.default-days is 3, under 7 days',
    ]);
    expect(
      cooldownViolations(parse(entry('    cooldown:\n      default-days: 7\n      semver-patch-days: 1'))),
    ).toEqual(['npm /: cooldown.semver-patch-days is 1, under 7 days']);
    expect(
      cooldownViolations(parse(entry('    cooldown:\n      default-days: 7\n      exclude: ["electron"]'))),
    ).toEqual(['npm /: cooldown.exclude lets packages skip the soak']);
    expect(
      cooldownViolations(parse(entry('    cooldown:\n      default-days: 7\n      include: ["electron"]'))),
    ).toEqual(['npm /: cooldown.include limits the soak to the packages it lists']);
    expect(cooldownViolations(parse(entry('    cooldown:\n      default-days: 7\n      include: ["*"]')))).toEqual(
      [],
    );
    expect(cooldownViolations(parse(entry('    cooldown:')))).toEqual(['npm /: no cooldown']);
    expect(cooldownViolations(parse(entry('    cooldown:\n      semver-major-days: 30')))).toEqual([
      'npm /: cooldown has no default-days (Dependabot defaults to 3)',
    ]);
    expect(cooldownViolations(parse(entry('    cooldown:\n      default-days: 14')))).toEqual([]);
  });

  it('flags a typed named group beside an untyped catch-all (the Electron minors case)', () => {
    const config = parse(
      entry(`    groups:
      electron-major:
        patterns: ["electron"]
        update-types: ["major"]
      all-dependencies:
        patterns: ["*"]`),
    );
    expect(strandedUpdateViolations(config)).toEqual([
      'npm /: group electron-major lists update-types beside a catch-all without them, ' +
        'so the update types it leaves out come as ungrouped PRs',
    ]);
  });

  it('allows an untyped named group beside an untyped catch-all', () => {
    const config = parse(
      entry(`    groups:
      google-cloud-auth:
        patterns: ["@google-cloud/storage"]
      all-dependencies:
        patterns: ["*"]`),
    );
    expect(strandedUpdateViolations(config)).toEqual([]);
  });

  it('requires typed catch-alls to cover every update type, and then allows typed named groups', () => {
    const partial = parse(
      entry(`    groups:
      all-dependencies:
        patterns: ["*"]
        update-types: ["minor", "patch"]`),
    );
    expect(strandedUpdateViolations(partial)).toEqual(['npm /: no catch-all group takes major updates']);
    const complete = parse(
      entry(`    groups:
      electron-major:
        patterns: ["electron"]
        update-types: ["major"]
      all-dependencies:
        patterns: ["*"]
        update-types: ["minor", "patch"]
      all-majors:
        patterns: ["*"]
        update-types: ["major"]`),
    );
    expect(strandedUpdateViolations(complete)).toEqual([]);
  });

  it('flags a typed named group that leaves out some types of a typed catch-all it shares one with', () => {
    const config = parse(
      entry(`    groups:
      electron:
        patterns: ["electron"]
        update-types: ["major", "minor"]
      all-dependencies:
        patterns: ["*"]
        update-types: ["minor", "patch"]
      all-majors:
        patterns: ["*"]
        update-types: ["major"]`),
    );
    expect(strandedUpdateViolations(config)).toEqual([
      'npm /: group electron takes packages from all-dependencies but leaves out its patch updates',
    ]);
  });

  it('ignores security groups when checking version-update coverage', () => {
    const config = parse(
      entry(`    groups:
      all-dependencies:
        patterns: ["*"]
        update-types: ["minor", "patch", "major"]
      security-updates:
        applies-to: security-updates
        patterns: ["*"]`),
    );
    expect(strandedUpdateViolations(config)).toEqual([]);
  });

  it('requires a catch-all security group on npm and actions entries only', () => {
    const docker = parse('updates:\n  - package-ecosystem: "docker"\n    directory: "/x"');
    expect(missingSecurityGroups(docker)).toEqual([]);
    expect(missingSecurityGroups(parse(entry('    groups:\n      all:\n        patterns: ["*"]')))).toEqual([
      'npm /: no security-updates group',
    ]);
    expect(
      missingSecurityGroups(
        parse(entry('    groups:\n      sec:\n        applies-to: security-updates\n        patterns: ["*"]')),
      ),
    ).toEqual([]);
  });
});

describe('dependabot policy (.github/dependabot.yml)', () => {
  const config = parse(readFileSync(new URL('../../.github/dependabot.yml', import.meta.url), 'utf8'));

  it('finds the update entries it polices', () => {
    expect(config.updates.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps the 7-day cooldown on every entry', () => {
    expect(cooldownViolations(config)).toEqual([]);
  });

  it('puts every version update a catch-all does not exclude in a group', () => {
    expect(strandedUpdateViolations(config)).toEqual([]);
  });

  it('groups security updates on every npm and actions entry', () => {
    expect(missingSecurityGroups(config)).toEqual([]);
  });

  it('keeps the google-cloud-auth pair out of the shared security PR', () => {
    const pair = ['@google-cloud/storage', 'google-auth-library'];
    const root = config.updates.find((e) => e['package-ecosystem'] === 'npm' && e.directory === '/');
    const security = groupsOf(root).filter(([, group]) => isSecurityGroup(group));
    const catchAll = security.find(([, group]) => isCatchAll(group));
    expect(catchAll?.[1]['exclude-patterns']).toEqual(expect.arrayContaining(pair));
    expect(security.some(([, group]) => pair.every((name) => group.patterns.includes(name)))).toBe(true);
  });

  // 9.0.0 breaks the wizard's folder browse and the sync listing (the reasons
  // are on the root entry's ignore). One exact version, in both lockfiles that
  // carry the client, so a fixed 9.0.1 is still proposed.
  it('holds back @google-cloud/storage 9.0.0, and only that version, for the app and the exporter', () => {
    for (const directory of ['/', '/scripts/gcp-focus-exporter']) {
      const entry = config.updates.find((e) => e['package-ecosystem'] === 'npm' && e.directory === directory);
      const held = (entry.ignore ?? []).filter((rule) => rule['dependency-name'] === '@google-cloud/storage');
      expect(held, directory).toEqual([{ 'dependency-name': '@google-cloud/storage', versions: ['9.0.0'] }]);
    }
  });
});
