import type { ProviderName } from '../types/branded.js';
import type { ProviderConfig, ProviderType } from '../types/config.js';
import type { SharedProviderConfig } from '../types/sharing.js';
import type { ProviderAuth } from '../sync/object-store.js';
import type { ExpectedDataType } from '../sync/tiers.js';

/** The config of one provider type: `ProviderConfigOf<'gcp'>` is
 *  `GcpProviderConfig`. */
export type ProviderConfigOf<K extends ProviderType> = Extract<ProviderConfig, { readonly type: K }>;

/** The credential-less form of one provider type a bundle carries. */
export type SharedProviderConfigOf<K extends ProviderType> = Extract<SharedProviderConfig, { readonly type: K }>;

/** Something a billing source provides that a feature may need. Only the
 *  capabilities a feature checks are listed: add one with its first reader.
 *
 *  - `commitmentLines`: the files carry the commitment of each usage row
 *    (`CommitmentDiscountStatus` Used / Unused, `CommitmentDiscountId`), which
 *    the commitment queries (`commitments/query.ts`) count.
 *  - `recommendationsExport`: the source has a savings recommendations export
 *    the app downloads (AWS Cost Optimization Hub, `sync.costOptimization`). */
export type Capability = 'commitmentLines' | 'recommendationsExport';

/** The SQL behind the source columns whose raw column differs by provider.
 *  `prefix` qualifies the raw columns ('src.' under the org-accounts join). */
export interface ProviderColumnExprs {
  readonly region: string;
  readonly pricingCategory: string;
}

/** How `buildSource` reads a type's raw files where the providers' FOCUS
 *  exports disagree (`query/provider-projection.ts` explains each part). A
 *  change to a value a rollup partition stores (the column expressions, the
 *  optional columns, the description rewrite) bumps `revision`, or the type's
 *  rollups go on holding the old reading. `usdRateColumn` is not one: a
 *  rollup holds amounts as billed. */
export interface SourceProjection {
  /** Recorded in the rollup shape signature, so bumping it rebuilds this
   *  type's rollups and no other type's. 0 adds nothing to the signature. */
  readonly revision: number;
  /** Columns the projection reads that the type's files may lack, read as
   *  NULL where they do. */
  readonly optionalColumns: readonly string[];
  /** The column holding the exchange rate from the US dollar to the row's
   *  billing currency, or null where the export carries none. */
  readonly usdRateColumn: string | null;
  /** Whether `short_description` is the ChargeDescription rewritten
   *  (`query/short-description.ts`) or the description as it is. */
  readonly rewritesChargeDescription: boolean;
  /** The SQL of the columns read differently per type. */
  columnExprs(prefix: string): ProviderColumnExprs;
}

/** A path inside the e2e cloud sandbox, from its segments. The sandbox rules
 *  take one rather than importing `node:path`, so the registry stays a module
 *  the renderer can load. */
export type SandboxPath = (...segments: string[]) => string;

/** How an e2e launch keeps a type's SDKs and CLIs from finding the
 *  developer's credentials (`e2e-harness/cloud-sandbox.ts`). */
export interface SourceSandbox {
  /** Inherited variables starting with any of these are dropped, matched
   *  case-insensitively. Whole prefixes rather than a list of names, because
   *  one missed name is a credential leak. */
  readonly prefixes: readonly string[];
  /** Exact names outside those prefixes, dropped the same way. */
  readonly names: readonly string[];
  /** The only values of this type's variables a sandboxed launch carries.
   *  Every path names a location inside the sandbox that holds nothing. */
  pins(path: SandboxPath): Readonly<Record<string, string>>;
  /** Directories (segments under the sandbox) to create, empty, before a
   *  launch. Every other pinned location must stay absent. */
  readonly dirs: readonly (readonly string[])[];
  /** Whether an entry of the sandbox (its segments) holds credentials, which a
   *  sign-in completed during a run would have left. */
  holdsCredentials(segments: readonly string[]): boolean;
}

/** What other workspaces get of a provider through a config bundle, and how
 *  an import puts it back (`config/sharing-bundle.ts`). */
export interface SourceBundle<K extends ProviderType> {
  /** The credential fields costgoblin.yaml stores for the provider, in the
   *  order they are written, between `type` and `sync`. */
  credentialYaml(provider: ProviderConfigOf<K>): Readonly<Record<string, unknown>>;
  /** The provider with everything machine-specific stripped. */
  toShared(provider: ProviderConfigOf<K>): SharedProviderConfigOf<K>;
  /** A bundle's provider made whole again on this computer: the AWS profile
   *  the user picked on import, and what the providers already on disk hold
   *  under the same name. */
  fromShared(shared: SharedProviderConfigOf<K>, local: BundleImportContext): ProviderConfigOf<K>;
}

export interface BundleImportContext {
  readonly credentialsProfile: string;
  readonly existing: readonly ProviderConfig[];
}

/** One billing provider type: everything about it that is pure (no I/O, no
 *  Node built-ins), in one place. `sources/registry.ts` lists one per type,
 *  keyed on the type union, so a new provider type fails to compile there
 *  until its definition exists. */
export interface SourceDefinition<K extends ProviderType> {
  readonly type: K;
  /** The provider's entry of costgoblin.yaml, already checked to be an object
   *  with a valid `name`, read into its config. Throws
   *  `ConfigValidationError`, naming fields under `ctx`. */
  validate(raw: Readonly<Record<string, unknown>>, name: ProviderName, ctx: string): ProviderConfigOf<K>;
  readonly projection: SourceProjection;
  /** Default dimensions the type's files cannot fill: left out of a new
   *  workspace of this type, and dropped from one whose every provider is of
   *  types that lack them. */
  readonly absentDimensions: ReadonlySet<string>;
  readonly capabilities: ReadonlySet<Capability>;
  readonly sandbox: SourceSandbox;
  readonly bundle: SourceBundle<K>;
  /** The location a tier syncs from. Throws for a tier the type has none of. */
  tierBucket(provider: ProviderConfigOf<K>, tier: ExpectedDataType): string;
  /** How the provider authenticates to its store, as plain data that
   *  survives a worker-thread boundary. */
  auth(provider: ProviderConfigOf<K>): ProviderAuth;
  /** The `kind` of every `auth` this type returns, which is how code that
   *  holds only an auth (the sync worker) finds its type
   *  (`sourceTypeOfAuth`). */
  readonly authKind: ProviderAuth['kind'];
}
