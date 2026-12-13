import type { ProviderConfig, ProviderType } from '../types/config.js';
import type { SharedProviderConfig } from '../types/sharing.js';
import type { ProviderAuth } from '../sync/object-store.js';
import { awsSource } from './aws/index.js';
import type { ProviderConfigOf, SharedProviderConfigOf, SourceDefinition } from './definition.js';
import { focusSource } from './focus/index.js';
import { gcpSource } from './gcp/index.js';

/** One definition per provider type, keyed on the type union. */
export type SourceRegistry = { readonly [K in ProviderType]: SourceDefinition<K> };

/** Every provider type's definition. A new member of `ProviderType` fails to
 *  compile here, and only here in core, until its module under `sources/`
 *  exists. The order is the order types are listed in (and their sandbox
 *  pins merged in). Typed as the registry, not inferred: each definition's
 *  sets are the ones `SOURCE_CAPABILITIES` and the other tables hand out, so
 *  the export must not type them as mutable. */
export const SOURCES: SourceRegistry = {
  aws: awsSource,
  gcp: gcpSource,
  focus: focusSource,
};

/** Any one type's definition, for the parts that don't depend on the type:
 *  projection, capabilities, sandbox, absent dimensions. */
export type AnySourceDefinition = SourceRegistry[ProviderType];

export function isProviderType(value: string): value is ProviderType {
  return Object.hasOwn(SOURCES, value);
}

/** The provider types, in registry order. */
export const PROVIDER_TYPES: readonly ProviderType[] = Object.keys(SOURCES).filter(isProviderType);

/** The types as a sentence, for a message: "'aws', 'gcp' or 'focus'". */
export function providerTypesSentence(): string {
  const quoted = PROVIDER_TYPES.map(t => `'${t}'`);
  const last = quoted.pop();
  return quoted.length === 0 ? (last ?? '') : `${quoted.join(', ')} or ${String(last)}`;
}

export function sourceDefinition(type: ProviderType): AnySourceDefinition {
  return SOURCES[type];
}

/** The type whose definition authenticates with `auth`'s kind. */
export function sourceTypeOfAuth(auth: ProviderAuth): ProviderType {
  const type = PROVIDER_TYPES.find(t => SOURCES[t].authKind === auth.kind);
  if (type === undefined) throw new Error(`No provider type authenticates as "${auth.kind}"`);
  return type;
}

/** A table with one entry per provider type, read off each definition: how
 *  the tables that predate the registry (`SOURCE_PROJECTION_REVISION`,
 *  `SOURCE_CAPABILITIES`, …) are kept as lookups into it. */
export function mapSources<V>(pick: (source: AnySourceDefinition) => V): Readonly<Record<ProviderType, V>> {
  const table: Partial<Record<ProviderType, V>> = {};
  for (const type of PROVIDER_TYPES) table[type] = pick(SOURCES[type]);
  if (!isComplete(table)) throw new Error('A provider type has no source definition');
  return table;
}

function isComplete<V>(table: Partial<Record<ProviderType, V>>): table is Record<ProviderType, V> {
  return PROVIDER_TYPES.every(type => Object.hasOwn(table, type));
}

/** A function of one provider type's definition and config, called with the
 *  definition that matches `config`. It is how code that holds the union
 *  calls the per-type parts, which take that type's config. */
export type SourceUse<R> = <K extends ProviderType>(source: SourceDefinition<K>, config: ProviderConfigOf<K>) => R;

function bind<K extends ProviderType, R>(type: K, config: ProviderConfigOf<K>, use: SourceUse<R>): R {
  return use(SOURCES[type], config);
}

export function withSource<R>(config: ProviderConfig, use: SourceUse<R>): R {
  return bind(config.type, config, use);
}

/** `withSource` for a bundle's credential-less provider. */
export type SharedSourceUse<R> = <K extends ProviderType>(source: SourceDefinition<K>, shared: SharedProviderConfigOf<K>) => R;

function bindShared<K extends ProviderType, R>(type: K, shared: SharedProviderConfigOf<K>, use: SharedSourceUse<R>): R {
  return use(SOURCES[type], shared);
}

export function withSharedSource<R>(shared: SharedProviderConfig, use: SharedSourceUse<R>): R {
  return bindShared(shared.type, shared, use);
}
