import { PLUGINS, type PluginRegistry } from '@costgoblin/core/browser';

/** The plugin manifest with Budgets needing Digest. No plugin needs another
 *  in the real manifest, so the tests of a blocked plugin run on this one. */
export const BUDGETS_NEEDS_DIGEST: PluginRegistry = { ...PLUGINS, budgets: { ...PLUGINS.budgets, dependsOn: ['digest'] } };
