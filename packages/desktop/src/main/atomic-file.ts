import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { logger } from '@costgoblin/core';
import { errnoCode } from './fs-errors.js';

// What Windows fails a read or a rename with while another handle is open on
// the file: antivirus or the indexer looking at the file just written, or one
// of this app's own readers in the middle of a read. Each lets go within
// milliseconds. A read can also briefly find no descriptor free (EMFILE).
const REFUSED_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY', 'EMFILE']);
const RETRY_DELAYS_MS: readonly number[] = [25, 50, 100];

export function isRefusal(err: unknown): boolean {
  const code = errnoCode(err);
  return code !== undefined && REFUSED_CODES.has(code);
}

/** Runs `op`, waiting out a refusal (`REFUSED_CODES`). The last refusal, or
 *  any other failure, rejects. */
export async function retryRefused<T>(op: () => Promise<T>, attempt = 0): Promise<T> {
  try {
    return await op();
  } catch (err: unknown) {
    const delayMs = RETRY_DELAYS_MS[attempt];
    if (delayMs === undefined || !isRefusal(err)) throw err;
    await sleep(delayMs);
    return retryRefused(op, attempt + 1);
  }
}

export interface ReplaceFileOptions {
  /** What to do when the system still refuses the rename after the retries
   *  (Windows, see `REFUSED_CODES`): write the file in place, giving up that
   *  save's atomicity, or reject and leave the file as it was. Only a file
   *  every reader takes as empty when it doesn't parse may fall back: for any
   *  other, a torn write is the loss this function exists to prevent. */
  readonly inPlaceFallback: boolean;
}

/** Replaces `filePath` with `contents` by renaming a finished temp file over
 *  it, so a reader, or the next launch after a crash mid-save, finds the old
 *  file or the new one, never a truncated one. A failed write or rename
 *  leaves the file as it was and removes the temp file, except under
 *  `inPlaceFallback` (see there). The refusal codes are not checked against
 *  the platform: elsewhere they mean a file or directory this process may not
 *  replace, where the in-place write fails the same way and rejects. */
export async function replaceFile(filePath: string, contents: string, options: ReplaceFileOptions): Promise<void> {
  // Beside the target, so the rename never crosses a filesystem; unique, so no
  // two writers (another path's chain, another process) ever share one.
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    // Flushed, so the rename can't reach the disk before the data does and
    // leave a power cut with a renamed but empty file.
    await writeFile(tempPath, contents, { flush: true });
    try {
      await retryRefused(() => rename(tempPath, filePath));
      renamed = true;
      return;
    } catch (err: unknown) {
      if (!options.inPlaceFallback || !isRefusal(err)) throw err;
      logger.warn(`could not rename over ${basename(filePath)} (${String(errnoCode(err))}); writing it in place`);
    }
    await writeFile(filePath, contents);
  } finally {
    // Best effort: a temp file something still holds stays behind, and
    // nothing reads it.
    if (!renamed) await rm(tempPath, { force: true }).catch(() => undefined);
  }
}

/** Moves a file that can't be read as what it should hold out of the way, to
 *  `<name>.corrupt-<timestamp>-<id>` beside it, so its bytes survive for a
 *  manual recovery while its owner starts afresh, and logs `reason` with the
 *  two names. Returns the new path. Rejects, leaving the file where it was,
 *  when it can't be moved. */
export async function quarantineFile(filePath: string, reason: string): Promise<string> {
  // No colons: Windows refuses them in a file name.
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const target = `${filePath}.corrupt-${stamp}-${randomUUID().slice(0, 8)}`;
  await retryRefused(() => rename(filePath, target));
  // The names only: the paths hold the user's home directory.
  logger.error(`${reason}; moved ${basename(filePath)} aside to ${basename(target)}`);
  return target;
}
