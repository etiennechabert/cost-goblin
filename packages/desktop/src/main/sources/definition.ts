import type {
  ExpectedDataType,
  ManifestFileEntry,
  ObjectStoreHandle,
  ProviderAuth,
  ProviderName,
  ProviderType,
  SyncProgress,
} from '@costgoblin/core';
import type { DuckDBClient } from '../duckdb-client.js';
import type { WizardProviderConfig } from '../config-upsert.js';

/** One download the sync worker runs: the periods `files` names, from the
 *  tier at `bucketPath`, into the provider's `raw/` directory. */
export interface SyncJob {
  readonly bucketPath: string;
  readonly auth: ProviderAuth;
  readonly providerName: ProviderName;
  readonly dataDir: string;
  readonly tier: ExpectedDataType;
  readonly files: readonly ManifestFileEntry[];
  readonly signal: AbortSignal;
  readonly onProgress: (progress: SyncProgress) => void;
}

export interface SyncJobResult {
  readonly filesDownloaded: number;
  readonly rowsProcessed: number;
}

/** What the setup wizard's payload and the entry it replaces give a type's
 *  costgoblin.yaml entry. */
export interface WizardEntryInput {
  readonly wizard: WizardProviderConfig;
  /** The replaced entry's `sync` block, or `{}` for a new provider: a tier
   *  the wizard run didn't mention is kept. */
  readonly existingSync: Readonly<Record<string, unknown>>;
  /** The replaced entry as it is on disk, or undefined for a new provider. */
  readonly target: unknown;
}

/** The desktop half of one provider type: everything particular to it that
 *  does I/O or runs in the main process or the sync worker. The pure half is
 *  the core definition (`@costgoblin/core`'s `SOURCES`). `sources/registry.ts`
 *  lists one per type, keyed on the type union, so a new provider type fails
 *  to compile there until its module exists.
 *
 *  Loaded by the sync worker too: no module here imports `electron`. */
export interface DesktopSourceDefinition<K extends ProviderType> {
  readonly type: K;
  /** The label the setup wizard gives the account dimension it writes. */
  readonly accountLabel: string;
  /** True for a folder on this computer: nothing to sign in to, and a
   *  listing failure names the folder and its files, whose user-chosen names
   *  the credential classifiers (which match on message text) must not read. */
  readonly localFolder: boolean;
  /** The costgoblin.yaml entry the setup wizard writes. */
  wizardEntry(input: WizardEntryInput): Record<string, unknown>;
  /** A raw sync or listing failure as a message the UI can act on. `auth` is
   *  of this type's kind (`authKind` of its core definition). */
  friendlyError(err: unknown, auth: ProviderAuth): Error;
  /** The store the data inventory lists, when `createObjectStoreHandle`
   *  can't open one from the provider's auth alone; undefined when it can. */
  inventoryStore(db: Pick<DuckDBClient, 'runBuildQuery'>, dataDir: string, providerName: ProviderName): ObjectStoreHandle | undefined;
  /** Account names the provider's synced files carry, by account id: names
   *  its export holds and no org lookup gives. */
  accountNames(dataDir: string, providerName: ProviderName): Promise<ReadonlyMap<string, string>>;
  /** The sync worker's download, run in the worker thread. */
  sync(job: SyncJob): Promise<SyncJobResult>;
}

/** `err` as an Error, unchanged when it is one. */
export function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}
