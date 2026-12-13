import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { asBucketPath, asProviderName } from '../types/branded.js';
import type { ProviderConfig } from '../types/config.js';
import {
  isProviderType,
  mapSources,
  PROVIDER_TYPES,
  providerTypesSentence,
  sourceDefinition,
  SOURCES,
  withSource,
} from '../sources/registry.js';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('SOURCES', () => {
  it('keys each definition on its own type, in the order the types are listed', () => {
    expect(PROVIDER_TYPES).toEqual(['aws', 'gcp', 'focus']);
    for (const type of PROVIDER_TYPES) expect(sourceDefinition(type).type).toBe(type);
    expect(Object.keys(SOURCES)).toEqual(PROVIDER_TYPES);
  });

  it('names the types the way the config validator lists them', () => {
    expect(providerTypesSentence()).toBe("'aws', 'gcp' or 'focus'");
  });

  it('recognizes only registered types, not names every object has', () => {
    expect(isProviderType('gcp')).toBe(true);
    for (const name of ['azure', 'constructor', '__proto__', 'toString', '']) expect(isProviderType(name)).toBe(false);
  });

  it('builds a table with one entry per type', () => {
    expect(mapSources(s => s.projection.revision)).toEqual({ aws: 0, gcp: 1, focus: 0 });
  });

  it('hands a config to the definition of its own type', () => {
    const providers: ProviderConfig[] = [
      { name: asProviderName('a'), type: 'aws', credentialsProfile: 'p', sync: { daily: { bucket: asBucketPath('s3://b/d'), retentionDays: 1 }, intervalMinutes: 60 } },
      { name: asProviderName('g'), type: 'gcp', sync: { daily: { bucket: asBucketPath('gs://b/d'), retentionDays: 1 }, intervalMinutes: 60 } },
      { name: asProviderName('f'), type: 'focus', sync: { daily: { bucket: asBucketPath('/data/f'), retentionDays: 1 }, intervalMinutes: 60 } },
    ];
    expect(providers.map(p => withSource(p, (source, config) => `${source.type}:${config.name}`))).toEqual(['aws:a', 'gcp:g', 'focus:f']);
  });
});

/** The value imports of a module: `import type` lines and type-only
 *  re-exports load nothing at run time. */
function valueImports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const specifiers: string[] = [];
  for (const match of text.matchAll(/^(?:import|export)\s+(?!type\s)[^;]*?\sfrom\s+'([^']+)'/gm)) {
    const specifier = match[1];
    if (specifier !== undefined) specifiers.push(specifier);
  }
  return specifiers;
}

/** Every module the registry loads at run time, as paths under `src/`, and
 *  every specifier among them that isn't a relative path. */
function registryClosure(): { modules: string[]; external: string[] } {
  const seen = new Set<string>();
  const external = new Set<string>();
  const queue = [resolve(SRC, 'sources/registry.ts')];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    for (const specifier of valueImports(file)) {
      if (!specifier.startsWith('.')) external.add(specifier);
      else queue.push(resolve(dirname(file), specifier.replace(/\.js$/, '.ts')));
    }
  }
  return { modules: [...seen].map(f => f.slice(SRC.length + 1)).sort(), external: [...external].sort() };
}

describe('the source registry', () => {
  // `SOURCE_CAPABILITIES` reaches the renderer through
  // `@costgoblin/core/browser`, which loads the registry and every definition:
  // a Node built-in or an SDK among them would break the renderer's bundle.
  it('loads no Node built-in and no package', () => {
    const { modules, external } = registryClosure();
    expect(modules).toContain('sources/gcp/index.ts');
    expect(external).toEqual([]);
  });
});
