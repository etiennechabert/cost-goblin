import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { logger, parseJsonObject } from '@costgoblin/core';
import { replaceFile, retryRefused } from '../atomic-file.js';
import { isEnoent } from '../fs-errors.js';

/**
 * Read-modify-write of a shared preferences JSON file: the workspace's
 * ui-preferences.json, explorer-preferences.json and savings-preferences.json,
 * and the machine's app-state.json.
 *
 *  - Serialized per path. Several IPC handlers persist into one file, each
 *    merging only its own slice (`ui:save-preferences`, `perf:set`,
 *    `telemetry:set-preferences`, `mcp:set-running`, ...). Run concurrently,
 *    two of them both read the old file and the later write drops the earlier
 *    slice (saving a theme could clobber a just-enabled telemetry opt-in). A
 *    per-path promise chain makes each read-modify-write atomic against the
 *    others.
 *  - Replaced, never rewritten. The readers of these files don't go through
 *    the chain (`ui:get-preferences`, the launch-time reads in main.ts,
 *    `readAppStateSync`, ...) and take a file that doesn't parse for one with
 *    no preferences. The new contents therefore go to a temp file that is
 *    renamed over the target, so a reader, or the next launch after a crash
 *    mid-save, finds the old file or the new one, never a truncated one. See
 *    `replaceFile` (atomic-file.ts) for what Windows does to that rename.
 *  - Only a missing file is "no file yet". One that is there but can't be read
 *    (EACCES, EISDIR, EMFILE) rejects the update: read as empty, this save
 *    would replace every other slice with its own, and a rename needs no
 *    access to the file it replaces. One that reads but holds no JSON object
 *    (empty or cut short by a save from before the rename, hand-edited) has
 *    nothing to merge and no reader that takes it for anything but defaults,
 *    so the save starts it over, and logs that it did.
 */
const chains = new Map<string, Promise<unknown>>();

export async function updatePrefsFile(
  filePath: string,
  mutate: (current: Readonly<Record<string, unknown>>) => Record<string, unknown>,
): Promise<void> {
  const prev = chains.get(filePath) ?? Promise.resolve();
  const next = prev.then(async () => {
    const merged = mutate(await readCurrent(filePath));
    // A rename Windows keeps refusing falls back to an in-place write, which
    // is what every save did before: a held file costs that save its
    // atomicity rather than the preference, and a reader takes a torn file
    // for one with no preferences.
    await replaceFile(filePath, JSON.stringify(merged, null, 2), { inPlaceFallback: true });
  });
  // Swallow failures on the stored chain so one failed write doesn't wedge every
  // later write on this file; the caller still observes its own rejection.
  chains.set(filePath, next.catch(() => undefined));
  return next;
}

async function readCurrent(filePath: string): Promise<Readonly<Record<string, unknown>>> {
  let raw: string;
  try {
    raw = await retryRefused(() => readFile(filePath, 'utf-8'));
  } catch (err: unknown) {
    if (isEnoent(err)) return {};
    throw err;
  }
  const parsed = parseJsonObject(raw);
  if (parsed !== null) return parsed;
  // The name only: the path holds the user's home directory.
  logger.warn(`prefs: ${basename(filePath)} holds no JSON object; this save starts it over`);
  return {};
}
