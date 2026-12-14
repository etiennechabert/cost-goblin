import { createElement } from 'react';
import { CoinRainLoader } from '../components/coin-rain-loader.js';
import { SourceUnavailablePanel } from '../components/source-unavailable.js';
import { pluginOffReason, usePlugin, useRequirement } from './capabilities.js';
import type { PageDefinition, PageHostProps } from './page.js';

/** An analysis page, or the shared panel in its place when the workspace's
 *  source doesn't provide what the page requires. A component, so the page's
 *  hooks stay its own (see `renderAnalysisPage`), and the page mounts only
 *  once it can be shown: it fires no query a source could not answer. */
export function PageGate<S>({ page, host }: Readonly<{ page: PageDefinition<string, S>; host: PageHostProps<S> }>) {
  const plugin = usePlugin(page.plugin);
  const check = useRequirement(page.requires);
  // The nav offers no page whose plugin is off, but a link can still name one
  // (a notification from before it was turned off).
  if (plugin.status === 'off') {
    return <SourceUnavailablePanel title={page.label} heading="This plugin is off" reason={pluginOffReason(page.plugin, plugin.blockedBy)} />;
  }
  if (plugin.status === 'unmet') return <SourceUnavailablePanel title={page.label} reason={plugin.reason} />;
  if (plugin.status === 'loading' || check.status === 'loading') return <div className="p-6"><CoinRainLoader height={420} count={10} /></div>;
  if (check.status === 'unmet') return <SourceUnavailablePanel title={page.label} reason={check.reason} />;
  return createElement(page.render, host);
}
