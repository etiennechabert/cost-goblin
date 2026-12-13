import type { UIPreferences, UIPreferencesUpdate } from '../types/api.js';
import type { ChannelMap } from './channel-map.js';

/** The machine-level UI preferences (ui-preferences.json): theme, palette,
 *  default view, sidebar pin. */
export interface PreferencesApi {
  getUIPreferences(): Promise<UIPreferences>;
  saveUIPreferences(prefs: UIPreferencesUpdate): Promise<void>;
}

export const preferencesChannels = {
  getUIPreferences: { channel: 'ui:get-preferences', args: 0 },
  saveUIPreferences: { channel: 'ui:save-preferences', args: 1 },
} satisfies ChannelMap<PreferencesApi>;
