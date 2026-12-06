import { FOCUS_FOLDER_PATH_RULE, FocusFolderError, isFocusFolderPath, listFocusFolder, logger } from '@costgoblin/core';
import type { FocusFolderCheck, FocusRowReader } from '@costgoblin/core';

export interface FocusFolderCheckDeps {
  readonly readRows: FocusRowReader;
  readonly isEngineFailure: (err: unknown) => boolean;
  /** Files asked at once; core's default when absent. */
  readonly probeConcurrency?: number | undefined;
}

/** `setup:check-focus-folder`: what a `focus` provider on `rawFolder` would
 *  find, read the way its first sync will, with nothing saved. A folder with
 *  no usable file is an answer (`ok: false`), not a rejection: the wizard
 *  shows it beside the folder field. */
export async function checkFocusFolder(rawFolder: unknown, deps: FocusFolderCheckDeps): Promise<FocusFolderCheck> {
  if (typeof rawFolder !== 'string' || !isFocusFolderPath(rawFolder)) {
    return { ok: false, error: `Enter ${FOCUS_FOLDER_PATH_RULE}.`, issues: [] };
  }
  try {
    const listing = await listFocusFolder({
      folder: rawFolder,
      readRows: deps.readRows,
      isEngineFailure: deps.isEngineFailure,
      probeConcurrency: deps.probeConcurrency,
    });
    if (listing.periods.length === 0) {
      const error = listing.fileCount === 0
        ? 'This folder holds no .parquet, .csv or .csv.gz file.'
        : 'None of the files in this folder is a FOCUS cost and usage file.';
      return { ok: false, error, issues: listing.issues };
    }
    const currencies = [...new Set(listing.periods.flatMap(p => p.currencies))].sort((a, b) => a.localeCompare(b));
    return {
      ok: true,
      fileCount: listing.fileCount,
      periods: listing.periods.map(p => ({ period: p.period, rows: p.rows })),
      currencies,
      issues: listing.issues,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (!(err instanceof FocusFolderError)) logger.info('setup:check-focus-folder failed', { error: message });
    return { ok: false, error: message, issues: [] };
  }
}
