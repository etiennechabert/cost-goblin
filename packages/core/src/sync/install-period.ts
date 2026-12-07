import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Write a period's files into a temp dir, then replace the period directory
 *  with it. `write` gets the temp dir and fills it; its result is returned.
 *
 *  The replacement can't be a single atomic `rename` — POSIX `rename()` fails
 *  with ENOTEMPTY over a non-empty directory — so it is remove-then-rename,
 *  with a sub-millisecond window where the period is absent. That is still
 *  the right shape: the alternative (writing into the live directory) leaves
 *  a period half-old half-new for the whole rewrite, and a query landing
 *  there reads a file set that mixes two export generations.
 *
 *  The temp dir is a sibling under the same provider tree so the rename never
 *  crosses a filesystem boundary. Its name starts with a dot: the query layer
 *  globs `raw/{tier}-*`, which a half-written period must never match. */
export async function installPeriodDir<T>(rawDir: string, periodDirName: string, write: (tmpDir: string) => Promise<T>): Promise<T> {
  const destDir = join(rawDir, periodDirName);
  const tmpDir = join(rawDir, `.tmp-${periodDirName}`);

  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });

  try {
    const result = await write(tmpDir);
    await rm(destDir, { recursive: true, force: true });
    await rename(tmpDir, destDir);
    return result;
  } finally {
    // On success the rename consumed tmpDir and this is a no-op; on failure
    // it removes a partial rewrite that must never be mistaken for data.
    await rm(tmpDir, { recursive: true, force: true }).catch(() => { /* best effort */ });
  }
}
