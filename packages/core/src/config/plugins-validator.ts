import { isPluginId, PLUGIN_IDS, type PluginId } from '../plugins/ids.js';
import type { PluginChoices } from '../plugins/state.js';
import { assertObject, ConfigValidationError } from './validator.js';

/** Validate a `{ plugins: { <id>: true | false } }` document (plugins.yaml).
 *  A plugin this version doesn't know is dropped, not refused: a file written
 *  by a newer version still loads here. A value that isn't true or false is
 *  refused, so a typo doesn't read as the default. */
export function validatePluginChoices(raw: unknown): PluginChoices {
  assertObject(raw, 'plugins file');
  const section = raw['plugins'];
  if (section === undefined || section === null) return {};
  assertObject(section, 'plugins');
  // Collected in a Map: a key read from a file must never be assigned to an
  // object as is (`__proto__` would set its prototype).
  const choices = new Map<PluginId, boolean>();
  for (const [id, value] of Object.entries(section)) {
    if (!isPluginId(id)) continue;
    if (typeof value !== 'boolean') {
      throw new ConfigValidationError(`plugins.${id} must be true or false`);
    }
    choices.set(id, value);
  }
  return Object.fromEntries(PLUGIN_IDS.flatMap(id => {
    const value = choices.get(id);
    return value === undefined ? [] : [[id, value]];
  }));
}
