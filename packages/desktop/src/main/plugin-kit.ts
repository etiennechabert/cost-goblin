// What a plugin's main-process layer (`packages/plugins/src/<plugin>/main/`)
// may use from the desktop package, as `@costgoblin/desktop/plugin-kit`.
// Nothing reachable from here may import `@costgoblin/plugins`: the desktop
// registers the plugins' handlers, so a plugin reaching back into that would
// be an import cycle (`packages/plugins/src/__tests__/import-graph.test.ts`).
export type { AppContext } from './handlers/context.js';
export { prefsPath } from './handlers/context.js';
export { originStore } from './query-log.js';
export { columnForDimension, providersEmptyForRange, resolveEntityName, resolveRollupSource } from './handlers/query-utils.js';
export { isEnoent } from './fs-errors.js';
export { updatePrefsFile } from './handlers/prefs-file.js';
export { pluginRuns } from './handlers/plugin-statuses.js';
