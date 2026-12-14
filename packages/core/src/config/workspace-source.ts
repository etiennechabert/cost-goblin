import type { ProviderConfig } from '../types/config.js';

/** A workspace reads one billing source. The config file still lists its
 *  source under `providers:`, and one made before that rule can list
 *  several: such a workspace is read by nothing until it is recreated as one
 *  workspace per source. */
export type WorkspaceSource<P> =
  | { readonly kind: 'none' }
  | { readonly kind: 'one'; readonly provider: P }
  | { readonly kind: 'several'; readonly names: readonly string[] };

export function workspaceSource<P extends { readonly name: string }>(providers: readonly P[]): WorkspaceSource<P> {
  const [first, ...rest] = providers;
  if (first === undefined) return { kind: 'none' };
  if (rest.length === 0) return { kind: 'one', provider: first };
  return { kind: 'several', names: providers.map(p => p.name) };
}

/** The workspace's source, or null while onboarding and for a workspace
 *  that lists several. */
export function soleSource(providers: readonly ProviderConfig[]): ProviderConfig | null {
  const source = workspaceSource(providers);
  return source.kind === 'one' ? source.provider : null;
}

/** What a query answers in a workspace that lists several sources. The
 *  message is the one the user (or an AI assistant reading a tool's error)
 *  sees, so it says what to do. */
export class SeveralSourcesError extends Error {
  readonly names: readonly string[];

  constructor(names: readonly string[]) {
    super(`This workspace reads ${String(names.length)} billing sources (${names.join(', ')}), and a workspace now reads one. Recreate it as one workspace per source: in Settings → Data & Sync, use Add Source for each of them, then delete this workspace.`);
    this.name = 'SeveralSourcesError';
    this.names = names;
  }
}
