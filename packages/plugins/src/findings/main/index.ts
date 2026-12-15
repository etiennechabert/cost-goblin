import type { AppContext } from '@costgoblin/desktop/plugin-kit';
import { registerSavingsPreferencesHandlers } from './preferences.js';
import { registerSavingsQueryHandlers } from './savings.js';

/** The Findings plugin's IPC handlers. */
export function registerFindingsHandlers(app: AppContext): void {
  registerSavingsQueryHandlers(app);
  registerSavingsPreferencesHandlers(app);
}
