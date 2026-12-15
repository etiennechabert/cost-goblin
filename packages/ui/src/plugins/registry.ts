import { createElement, Fragment, type ReactNode } from 'react';
import { baselinesPage } from '@costgoblin/plugins/baselines/ui';
import { budgetsPage } from '@costgoblin/plugins/budgets/ui';
import { commitmentsPage } from '@costgoblin/plugins/commitments/ui';
import { digestPage } from '@costgoblin/plugins/digest/ui';
import { explorerPage } from '@costgoblin/plugins/explorer/ui';
import { findingsPage } from '@costgoblin/plugins/findings/ui';
import { isPluginOffered, useWorkspaceCapabilities, type CapabilityState } from './capabilities.js';
import { PageGate } from './page-gate.js';
import type { PageDefinition, PageShellProps } from './page.js';
import { tagsPage } from '@costgoblin/plugins/tags/ui';
import { trendsPage } from '@costgoblin/plugins/trends/ui';

/** Every analysis page, keyed by its id, in the top bar's order (a string
 *  key keeps the order it is written in). Adding a page is its own
 *  `plugins/<plugin>/page.tsx` and one line here: the shell's nav, command
 *  palette and canvas all read this. A key that isn't its page's id fails tsc
 *  (see `REGISTRY`). */
const PAGES = {
  digest: digestPage,
  trends: trendsPage,
  savings: findingsPage,
  commitments: commitmentsPage,
  baselines: baselinesPage,
  budgets: budgetsPage,
  'missing-tags': tagsPage,
  explorer: explorerPage,
};

export type PageId = keyof typeof PAGES;

type StateOf<P> = P extends PageDefinition<string, infer S> ? S : never;

/** The state each page can be opened with: `never` where it takes none. */
type PageStates = { readonly [K in PageId]: StateOf<(typeof PAGES)[K]> };

/** Each page under its own id. Written as a mapped type so that, for a
 *  generic id, indexing it ties the definition to that id's state (see
 *  `renderAnalysisPage`). */
type Registry = { readonly [K in PageId]: PageDefinition<K, PageStates[K]> };

const REGISTRY: Registry = PAGES;

export type AnalysisPage = Registry[PageId];

/** An analysis page open in the canvas, with the state it was opened with. */
export interface AnalysisViewOf<K extends PageId> {
  readonly page: 'plugin';
  readonly id: K;
  readonly state?: PageStates[K];
}

export type AnalysisView = { [K in PageId]: AnalysisViewOf<K> }[PageId];

export const ANALYSIS_PAGES: readonly AnalysisPage[] = Object.values(REGISTRY);

export function isPageId(id: string): id is PageId {
  return Object.hasOwn(REGISTRY, id);
}

export function analysisPage(id: PageId): AnalysisPage {
  return REGISTRY[id];
}

/** The open page, given the shell's props and the state it was opened with,
 *  or the shared "not available for this source" panel when the workspace's
 *  source lacks what the page requires (`PageGate`). Its `render` is mounted
 *  as a component, not called: a hook it uses stays its own, where a call
 *  would add it to the shell's hooks, whose count would then change with the
 *  open page. */
export function renderAnalysisPage<K extends PageId>(view: AnalysisViewOf<K>, shell: PageShellProps): React.JSX.Element {
  return createElement(PageGate<PageStates[K]>, { page: REGISTRY[view.id], host: { ...shell, state: view.state } });
}

/** The analysis pages whose plugin is offered in this workspace, in the top
 *  bar's order: what the nav and the command palette list. */
export function shownAnalysisPages(state: CapabilityState): readonly AnalysisPage[] {
  return ANALYSIS_PAGES.filter(page => isPluginOffered(state, page.plugin));
}

export function useShownAnalysisPages(): readonly AnalysisPage[] {
  return shownAnalysisPages(useWorkspaceCapabilities());
}

/** Renders `children` with the shown pages, for a shell that reads them
 *  above the capabilities provider it mounts. */
export function ShownAnalysisPages({ children }: Readonly<{ children: (pages: readonly AnalysisPage[]) => ReactNode }>) {
  return createElement(Fragment, null, children(useShownAnalysisPages()));
}
