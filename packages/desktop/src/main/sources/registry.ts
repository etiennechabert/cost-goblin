import { isProviderType, sourceTypeOfAuth } from '@costgoblin/core';
import type { ObjectStoreHandle, ProviderAuth, ProviderConfig, ProviderType } from '@costgoblin/core';
import type { DuckDBClient } from '../duckdb-client.js';
import { awsDesktopSource } from './aws.js';
import type { DesktopSourceDefinition } from './definition.js';
import { focusDesktopSource } from './focus.js';
import { gcpDesktopSource } from './gcp.js';

/** One desktop half per provider type, keyed on the type union. */
export type DesktopSourceRegistry = { readonly [K in ProviderType]: DesktopSourceDefinition<K> };

/** Every provider type's desktop half. A new member of `ProviderType` fails
 *  to compile here, and only here in the desktop package, until its module
 *  under `sources/` exists. */
export const DESKTOP_SOURCES: DesktopSourceRegistry = {
  aws: awsDesktopSource,
  gcp: gcpDesktopSource,
  focus: focusDesktopSource,
};

export type AnyDesktopSource = DesktopSourceRegistry[ProviderType];

export function desktopSource(type: ProviderType): AnyDesktopSource {
  return DESKTOP_SOURCES[type];
}

/** The desktop half of the type that authenticates with `auth`. */
export function desktopSourceOfAuth(auth: ProviderAuth): AnyDesktopSource {
  return DESKTOP_SOURCES[sourceTypeOfAuth(auth)];
}

/** The desktop half for a type that arrived over IPC as loose data. */
export function desktopSourceNamed(type: string): AnyDesktopSource | undefined {
  return isProviderType(type) ? DESKTOP_SOURCES[type] : undefined;
}

/** The store `getDataInventory` lists for `provider`, when it is not one
 *  `createObjectStoreHandle` can open from the provider's auth alone (a
 *  `focus` provider's folder). Undefined for every other type. */
export function providerInventoryStore(
  db: Pick<DuckDBClient, 'runBuildQuery'>,
  dataDir: string,
  provider: ProviderConfig,
): ObjectStoreHandle | undefined {
  return desktopSource(provider.type).inventoryStore(db, dataDir, provider.name);
}
