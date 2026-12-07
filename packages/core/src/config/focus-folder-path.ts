import { hasControlChar } from './control-chars.js';

/** The folder a `focus` provider reads, as written in `sync.daily.bucket`.
 *
 *  It must be absolute: a config is read from the main process, the sync
 *  worker and the setup wizard, and a relative path would mean a different
 *  folder in each. A leaf module with no Node import, so the wizard can check
 *  a typed path with the rule the loader applies. */

export const FOCUS_FOLDER_PATH_RULE = String.raw`an absolute path to a folder on this computer, such as /Users/me/exports/azure or C:\exports\azure`;

/** A POSIX absolute path, a Windows drive path, or a UNC share. */
function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith(String.raw`\\`);
}

/** Whether `value` can name a `focus` provider's folder. `..` segments are
 *  refused: the path is shown to the user as the place being read, and one
 *  that climbs back out of itself is not the folder it appears to name. */
export function isFocusFolderPath(value: string): boolean {
  if (value.length === 0 || value.length > 4096 || hasControlChar(value)) return false;
  if (!isAbsolutePath(value)) return false;
  return !value.split(/[\\/]/).includes('..');
}
