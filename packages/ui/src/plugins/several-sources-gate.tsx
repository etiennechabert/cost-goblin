import type { ReactNode } from 'react';
import { Layers } from 'lucide-react';
import { Button } from '../components/ui/button.js';
import { joinNames } from '../components/join-names.js';
import { useWorkspaceCapabilities } from './capabilities.js';

/** What the shell shows in place of dashboards and analysis pages in a
 *  workspace made before workspaces held one billing source, and still
 *  listing several. Nothing reads such a workspace's data: it is recreated
 *  as one workspace per source. */
export function SeveralSourcesPanel({ names, onOpenDataSync }: Readonly<{ names: readonly string[]; onOpenDataSync: () => void }>) {
  return (
    <div className="flex flex-col gap-6 p-6">
      <section
        aria-label="Recreate this workspace"
        className="mx-auto flex max-w-2xl flex-col items-center gap-3 rounded-xl border border-accent/40 bg-accent/5 px-6 py-12 text-center"
      >
        <Layers aria-hidden="true" size={24} className="text-accent" />
        <h1 className="text-base font-semibold text-text-primary">This workspace reads {String(names.length)} billing sources</h1>
        <p className="text-sm text-text-secondary">
          A workspace now reads one billing source, so the dashboards and pages of this one stay closed.
        </p>
        <p className="text-sm text-text-secondary">
          Recreate it as one workspace per source: in Data &amp; Sync, use Add Source for each of{' '}
          <span className="font-mono">{joinNames(names)}</span>, then delete this workspace from Settings → Workspaces.
        </p>
        <Button size="sm" className="mt-2" onClick={onOpenDataSync}>Open Data &amp; Sync</Button>
      </section>
    </div>
  );
}

/** The shell's dashboards and analysis pages, or `SeveralSourcesPanel` when
 *  the workspace lists several sources. Renders nothing until the sources
 *  are known (one config read), so a page fires no query that such a
 *  workspace would refuse. */
export function SeveralSourcesGate({ onOpenDataSync, children }: Readonly<{ onOpenDataSync: () => void; children: ReactNode }>) {
  const state = useWorkspaceCapabilities();
  if (state.status === 'loading') return null;
  if (state.status === 'ready' && state.sourceNames.length > 1) {
    return <SeveralSourcesPanel names={state.sourceNames} onOpenDataSync={onOpenDataSync} />;
  }
  return <>{children}</>;
}
