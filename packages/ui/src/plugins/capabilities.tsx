import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { PLUGINS, unmetRequirement, workspaceCapabilities, type PluginId, type PluginStatuses, type Requirement, type WorkspaceCapabilities } from '@costgoblin/core/browser';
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
      /** Which plugins run here (plugins.yaml read against the source), or
       *  null when the file could not be read: then only what the source
       *  can't serve is held back, and Settings › Plugins says why. */
      readonly plugins: PluginStatuses | null;
    };

const UNGATED: CapabilityState = { status: 'ungated' };

const CapabilityContext = createContext<CapabilityState>(UNGATED);

/** Hands the provider the statuses a plugin switch answered, so the nav, the
 *  widget catalog and the pages follow it without a re-read. */
const PluginStatusesUpdate = createContext<(statuses: PluginStatuses) => void>(() => undefined);

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => b[i] === item);
}

/** Reads the workspace's sources from its config once, and again whenever
 *  `revision` changes (any value the shell derives from what can change the
 *  sources). A re-read keeps the last answer on screen until it lands. */
export function WorkspaceCapabilitiesProvider({ revision = '', children }: Readonly<{ revision?: string; children: ReactNode }>) {
  const api = useCostApi();
  const [state, setState] = useState<CapabilityState>({ status: 'loading' });
  // Counts the statuses switches handed in, and keeps the last of them, so a
  // read that began before one doesn't put back the statuses it replaced
  // (also the first read, which can land after a switch made while it ran).
  const switches = useRef(0);
  const lastSwitched = useRef<PluginStatuses | null>(null);

  useEffect(() => {
    let cancelled = false;
    const switchesBefore = switches.current;
    // A plugins.yaml that doesn't load gates nothing by choice: the pages
    // still show, and Settings › Plugins reports the file.
    const plugins = api.getPlugins().catch(() => null);
    Promise.all([api.getConfig(), plugins]).then(([config, read]) => {
      if (cancelled) return;
      const next = workspaceCapabilities(config.providers.map(p => p.type));
      const names = config.providers.map(p => String(p.name));
      setState((prev) => {
        // A switch made while this read ran is newer than what it read: the
        // state already holds it, or (before the first read lands) the ref.
        let statuses = read;
        if (switches.current !== switchesBefore) statuses = prev.status === 'ready' ? prev.plugins : lastSwitched.current;
        // The same sources and plugins keep the same state, so a re-read
        // that changes nothing renders nothing again.
        return prev.status === 'ready'
          && sameList(prev.capabilities.sources, next.sources)
          && sameList(prev.sourceNames, names)
          && samePlugins(prev.plugins, statuses)
          ? prev
          : { status: 'ready', capabilities: next, sourceNames: names, plugins: statuses };
      });
    }).catch(() => {
      // A config that doesn't load holds nothing back: the pages say why.
      if (!cancelled) setState(prev => (prev.status === 'ready' ? prev : UNGATED));
    });
    return () => { cancelled = true; };
  }, [api, revision]);

  const updatePlugins = useCallback((statuses: PluginStatuses) => {
    switches.current += 1;
    lastSwitched.current = statuses;
    setState(prev => (prev.status === 'ready' && !samePlugins(prev.plugins, statuses) ? { ...prev, plugins: statuses } : prev));
  }, []);

  return (
    <PluginStatusesUpdate.Provider value={updatePlugins}>
      <CapabilityContext.Provider value={state}>{children}</CapabilityContext.Provider>
    </PluginStatusesUpdate.Provider>
  );
}

function samePlugins(a: PluginStatuses | null, b: PluginStatuses | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** What Settings › Plugins calls with the statuses a switch answered. */
export function usePluginStatusesUpdate(): (statuses: PluginStatuses) => void {
  return useContext(PluginStatusesUpdate);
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

/** Whether a plugin's parts show: `on` (also outside a shell, and while
 *  plugins.yaml can't be read, for a plugin the source serves; and at once
 *  for a plugin that is always on and needs nothing), `loading` until the
 *  sources are known, `unmet` when the source can't serve it, and `off` when
 *  the user turned it off or a plugin it needs is off (`blockedBy`). */
export type PluginCheck =
  | { readonly status: 'loading' }
  | { readonly status: 'on' }
  | { readonly status: 'unmet'; readonly reason: string }
  | { readonly status: 'off'; readonly blockedBy: PluginId | null };

export function checkPlugin(state: CapabilityState, plugin: PluginId): PluginCheck {
  if (state.status === 'ungated') return { status: 'on' };
  if (state.status === 'loading') {
    // Nothing the sources or plugins.yaml say can turn such a plugin off, so
    // its parts (Dashboards' widgets) don't wait for them.
    const { alwaysOn, requires } = PLUGINS[plugin];
    return alwaysOn === true && requires === undefined ? { status: 'on' } : { status: 'loading' };
  }
  if (state.plugins === null) {
    const reason = unmetRequirement(PLUGINS[plugin].requires, state.capabilities);
    return reason === null ? { status: 'on' } : { status: 'unmet', reason };
  }
  const status = state.plugins[plugin];
  switch (status.status) {
    case 'on': return { status: 'on' };
    case 'unavailable': return { status: 'unmet', reason: status.reason };
    case 'off': return { status: 'off', blockedBy: null };
    case 'blocked': return { status: 'off', blockedBy: status.by };
  }
}

export function usePlugin(plugin: PluginId): PluginCheck {
  return checkPlugin(useWorkspaceCapabilities(), plugin);
}

/** Whether a plugin's entry points (a nav button, a palette entry, a widget
 *  type in the editor) are offered. While the sources are read every one is:
 *  most plugins are on, and hiding them first would make the nav jump in. */
export function isPluginOffered(state: CapabilityState, plugin: PluginId): boolean {
  const check = checkPlugin(state, plugin);
  return check.status === 'on' || check.status === 'loading';
}

/** The line a part of a plugin that is off shows in its place. */
export function pluginOffReason(plugin: PluginId, blockedBy: PluginId | null): string {
  const { label } = PLUGINS[plugin];
  return blockedBy === null
    ? `The ${label} plugin is off. Turn it on in Settings › Plugins.`
    : `The ${label} plugin needs ${PLUGINS[blockedBy].label}, which is off. Turn it on in Settings › Plugins.`;
}
