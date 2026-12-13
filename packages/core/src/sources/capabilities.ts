import type { ProviderType } from '../types/config.js';

/** Something a billing source provides that a feature may need. Only the
 *  capabilities a feature checks are listed: add one with its first reader.
 *
 *  - `commitmentLines`: the files carry the commitment of each usage row
 *    (`CommitmentDiscountStatus` Used / Unused, `CommitmentDiscountId`), which
 *    the commitment queries (`commitments/query.ts`) count.
 *  - `recommendationsExport`: the source has a savings recommendations export
 *    the app downloads (AWS Cost Optimization Hub, `sync.costOptimization`). */
export type Capability = 'commitmentLines' | 'recommendationsExport';

/** What each source type provides, keyed on the provider type union so a new
 *  type fails to compile until its capabilities are decided.
 *
 *  - aws: commitment lines (reservations and savings plans) and the Cost
 *    Optimization Hub export.
 *  - gcp: no commitment lines: Google reports committed use discounts as
 *    credits. The validator rejects `sync.costOptimization` on it.
 *  - focus: commitment lines, since `CommitmentDiscount*` are FOCUS columns a
 *    vendor (an Azure export) writes and the canonicalizer keeps. Where the
 *    files carry no `x_Operation`, the coverage split matches usage on
 *    service and pricing unit alone. No recommendations export. */
export const SOURCE_CAPABILITIES: Readonly<Record<ProviderType, ReadonlySet<Capability>>> = {
  aws: new Set<Capability>(['commitmentLines', 'recommendationsExport']),
  gcp: new Set<Capability>(),
  focus: new Set<Capability>(['commitmentLines']),
};

/** What a workspace's sources provide. One source after the split of mixed
 *  workspaces, but a legacy workspace may still hold several, so it is the
 *  union over them. */
export interface WorkspaceCapabilities {
  /** The source types configured, each once, in config order. */
  readonly sources: readonly ProviderType[];
  /** What at least one source provides. A feature is served by a source that
   *  provides all it needs (`unmetRequirement`), not by this union. */
  readonly provided: ReadonlySet<Capability>;
}

export function workspaceCapabilities(types: readonly ProviderType[]): WorkspaceCapabilities {
  const sources = [...new Set(types)];
  const provided = new Set<Capability>();
  for (const type of sources) for (const capability of SOURCE_CAPABILITIES[type]) provided.add(capability);
  return { sources, provided };
}

/** What a feature (a page, a widget, an MCP tool) needs from the workspace's
 *  sources, and the line a workspace without it is told. */
export interface Requirement {
  readonly capabilities: readonly Capability[];
  /** One sentence saying why the feature has nothing to show for these
   *  sources, given the source types configured. */
  readonly reason: (sources: readonly ProviderType[]) => string;
}

/** Whether `type` lacks a capability the feature needs. A feature's figures
 *  come from the sources that serve it whole: two sources that each provide
 *  half of what it needs serve it no more than one providing neither. */
function lacks(type: ProviderType, requirement: Requirement): boolean {
  return requirement.capabilities.some(c => !SOURCE_CAPABILITIES[type].has(c));
}

/** The reason the feature isn't available, or null when one of the
 *  workspace's sources provides every capability it needs. A feature with no
 *  requirement is always shown. */
export function unmetRequirement(requirement: Requirement | undefined, workspace: WorkspaceCapabilities): string | null {
  if (requirement === undefined) return null;
  return workspace.sources.some(type => !lacks(type, requirement)) ? null : requirement.reason(workspace.sources);
}

/** In a legacy workspace that mixes sources, the reason for the sources that
 *  lack what the feature needs while another provides it: the feature shows,
 *  counting the others only, and says so. Null when every source provides it,
 *  and when none does (`unmetRequirement` then says why). */
export function partlyMetRequirement(requirement: Requirement, workspace: WorkspaceCapabilities): string | null {
  const lacking = workspace.sources.filter(type => lacks(type, requirement));
  if (lacking.length === 0 || lacking.length === workspace.sources.length) return null;
  return requirement.reason(lacking);
}
