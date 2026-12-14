import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { unmetRequirement, workspaceCapabilities, type Requirement, type WorkspaceCapabilities } from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';

/** What the shell knows of the workspace's sources. `ungated` outside a
 *  shell (no provider mounted) and when the config could not be read: nothing
 *  is held back then, and each page shows its own errors. */
export type CapabilityState =
  | { readonly status: 'ungated' }
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready';
      readonly capabilities: WorkspaceCapabilities;
      /** The configured sources' names, in config order. More than one is a
       *  workspace made before workspaces held one source: the shell shows
       *  nothing of it until the user recreates it (`SeveralSourcesGate`). */
      readonly sourceNames: readonly string[];
    };

const UNGATED: CapabilityState = { status: 'ungated' };

const CapabilityContext = createContext<CapabilityState>(UNGATED);

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => b[i] === item);
}

/** Reads the workspace's sources from its config once, and again whenever
 *  `revision` changes (any value the shell derives from what can change the
 *  sources). A re-read keeps the last answer on screen until it lands. */
export function WorkspaceCapabilitiesProvider({ revision = '', children }: Readonly<{ revision?: string; children: ReactNode }>) {
  const api = useCostApi();
  const [state, setState] = useState<CapabilityState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api.getConfig().then((config) => {
      if (cancelled) return;
      const next = workspaceCapabilities(config.providers.map(p => p.type));
      const names = config.providers.map(p => String(p.name));
      // The same sources keep the same state, so a re-read that changes
      // nothing renders nothing again.
      setState(prev => (prev.status === 'ready' && sameList(prev.capabilities.sources, next.sources) && sameList(prev.sourceNames, names)
        ? prev
        : { status: 'ready', capabilities: next, sourceNames: names }));
    }).catch(() => {
      // A config that doesn't load holds nothing back: the pages say why.
      if (!cancelled) setState(prev => (prev.status === 'ready' ? prev : UNGATED));
    });
    return () => { cancelled = true; };
  }, [api, revision]);

  return <CapabilityContext.Provider value={state}>{children}</CapabilityContext.Provider>;
}

export function useWorkspaceCapabilities(): CapabilityState {
  return useContext(CapabilityContext);
}

/** Whether a feature with `requirement` can be shown: `loading` until the
 *  sources are known, else met, or unmet with the plugin's reason. */
export type RequirementCheck =
  | { readonly status: 'loading' }
  | { readonly status: 'met' }
  | { readonly status: 'unmet'; readonly reason: string };

export function checkRequirement(state: CapabilityState, requirement: Requirement | undefined): RequirementCheck {
  if (requirement === undefined || state.status === 'ungated') return { status: 'met' };
  if (state.status === 'loading') return { status: 'loading' };
  const reason = unmetRequirement(requirement, state.capabilities);
  return reason === null ? { status: 'met' } : { status: 'unmet', reason };
}

export function useRequirement(requirement: Requirement | undefined): RequirementCheck {
  return checkRequirement(useWorkspaceCapabilities(), requirement);
}
