import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asBucketPath, asProviderName } from '../types/branded.js';
import type { ProviderConfig } from '../types/config.js';
import {
  isProviderType,
  mapSources,
  PROVIDER_TYPES,
  sourceDefinition,
  sourceTypeOfAuth,
  SOURCES,
  withSource,
} from '../sources/registry.js';
import { walkImportGraph } from './helpers/import-graph.js';

const SRC = join(import.meta.dirname, '..');

describe('SOURCES', () => {
  it('keys each definition on its own type, in the order the types are listed', () => {
    expect(PROVIDER_TYPES).toEqual(['aws', 'gcp', 'focus']);
    for (const type of PROVIDER_TYPES) expect(sourceDefinition(type).type).toBe(type);
    expect(Object.keys(SOURCES)).toEqual(PROVIDER_TYPES);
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
    // `authKind` is how the sync worker, which holds only an auth, finds the
    // type: it must be the kind each type's `auth` returns.
    for (const p of providers) {
      const auth = withSource(p, (source, config) => source.auth(config));
      expect(sourceTypeOfAuth(auth)).toBe(p.type);
    }
    // And no two types may share one: `sourceTypeOfAuth` takes the first
    // match, so the second type's downloads would run as the first's.
    expect(new Set(PROVIDER_TYPES.map(t => SOURCES[t].authKind)).size).toBe(PROVIDER_TYPES.length);
  });
});

describe('the source registry', () => {
  // `SOURCE_CAPABILITIES` reaches the renderer through
  // `@costgoblin/core/browser`, which loads the registry and every definition:
  // a Node built-in or an SDK among them would break the renderer's bundle.
  it('loads no Node built-in and no package', () => {
    const { files, bareSpecifiers } = walkImportGraph(join(SRC, 'sources', 'registry.ts'));
    expect(files.has(join(SRC, 'sources', 'gcp', 'index.ts'))).toBe(true);
    expect([...bareSpecifiers]).toEqual([]);
  });
});
