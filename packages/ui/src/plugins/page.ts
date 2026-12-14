import type { ComponentType } from 'react';
import type { BaselineRecomputeStatus, PluginId, Requirement, RollupStatus } from '@costgoblin/core/browser';

/** What the app shell hands every analysis page. Each page takes the parts
 *  it uses. */
export interface PageShellProps {
  /** Opens the first dashboard filtered to the entity a page row names. */
  readonly onEntityClick: (entity: string, dimension: string) => void;
  readonly rollupStatus: RollupStatus;
  readonly baselineStatus: BaselineRecomputeStatus;
}

/** The shell's props plus the page's own state, set by whoever opened it
 *  (the shell sets the Digest's when a clicked notification names a period). */
export interface PageHostProps<S> extends PageShellProps {
  readonly state: S | undefined;
}

/** The shell's counts a nav entry can read to mark news on itself. */
export interface PageNavContext {
  readonly digestUnseen: number;
}

/** An analysis page, declared once: the top bar's button and tooltip, the
 *  command palette's entry and what the canvas renders all come from it.
 *  `S` is the state the page can be opened with, `never` for none. */
export interface PageDefinition<Id extends string = string, S = never> {
  readonly id: Id;
  /** The plugin the page belongs to: the shell shows the page only while
   *  that plugin is on. */
  readonly plugin: PluginId;
  /** The button's label and the palette's entry. e2e suites find pages by it. */
  readonly label: string;
  /** The header tooltip's one-line explanation. */
  readonly description: string;
  readonly Icon: ComponentType<{ size?: number | string }>;
  /** False for a page whose data no cost scope applies to: it shows no
   *  error when cost-scope.yaml fails to load. */
  readonly appliesCostScope?: boolean;
  /** What the page needs from the workspace's billing source. A workspace
   *  without it leaves the page out of the nav (its plugin is unavailable,
   *  and Settings › Plugins says why), and a link that still opens it shows
   *  the shared "not available for this source" panel with the
   *  requirement's reason in place of the page. */
  readonly requires?: Requirement;
  /** Whether the nav entry carries a dot for news the page holds. */
  readonly hasNews?: (nav: PageNavContext) => boolean;
  /** The page's content. The shell mounts it as a component (see
   *  `renderAnalysisPage`), so it may use hooks. */
  readonly render: (props: PageHostProps<S>) => React.JSX.Element;
}
