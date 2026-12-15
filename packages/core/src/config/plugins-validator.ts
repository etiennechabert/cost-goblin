import { isPluginId, PLUGIN_IDS, type PluginId } from '../plugins/ids.js';
import type { PluginChoices } from '../plugins/state.js';
import { assertObject, ConfigValidationError } from './validator.js';

/** plugins.yaml as read: the choices for the plugins this version knows, and
 *  the ones for plugins it doesn't, kept so that a switch made here writes
 *  them back: a newer version's plugin, or one an older version had and this
 *  one retired (`forecast`, now the app's own, its widget part of Dashboards). */
export interface PluginsFile {
  readonly choices: PluginChoices;
  readonly others: readonly (readonly [string, boolean])[];
}

/** What a plugin id from another version looks like. Anything else in the
 *  file (`__proto__`, a typo with spaces) is dropped. */
const OTHER_PLUGIN_ID = /^[a-z][a-z0-9-]{0,63}$/;

/** Validate a `{ plugins: { <id>: true | false } }` document (plugins.yaml).
 *  A plugin this version doesn't know is set aside in `others`, not refused:
 *  a file written by a newer or an older version still loads here, and keeps
 *  its choices when this version writes it. A value that isn't true or false
 *  is refused for a known plugin, so a typo doesn't read as the default. */
export function validatePluginsFile(raw: unknown): PluginsFile {
  assertObject(raw, 'plugins file');
  const section = raw['plugins'];
  if (section === undefined || section === null) return { choices: {}, others: [] };
  assertObject(section, 'plugins');
  // Collected in a Map: a key read from a file must never be assigned to an
  // object as is (`__proto__` would set its prototype).
  const choices = new Map<PluginId, boolean>();
  const others: (readonly [string, boolean])[] = [];
  for (const [id, value] of Object.entries(section)) {
    if (!isPluginId(id)) {
      if (OTHER_PLUGIN_ID.test(id) && typeof value === 'boolean') others.push([id, value]);
      continue;
    }
    if (typeof value !== 'boolean') {
      throw new ConfigValidationError(`plugins.${id} must be true or false`);
    }
    choices.set(id, value);
  }
  return {
    choices: Object.fromEntries(PLUGIN_IDS.flatMap(id => {
      const value = choices.get(id);
      return value === undefined ? [] : [[id, value]];
    })),
    others,
  };
}

/** The choices of a plugins.yaml document, for the plugins this version knows. */
export function validatePluginChoices(raw: unknown): PluginChoices {
  return validatePluginsFile(raw).choices;
}
