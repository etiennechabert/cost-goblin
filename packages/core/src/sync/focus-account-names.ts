import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ProviderName } from '../types/branded.js';
import { isStringRecord } from '../utils/json.js';
import { providerMetaDir } from './provider-paths.js';

/** The names a FOCUS folder's own rows give its sub-accounts
 *  (`SubAccountName` beside `SubAccountId`), kept per provider as the sync
 *  reads them. An AWS account gets its name from AWS Organizations; a folder
 *  has no such directory, and an Azure subscription's id is a GUID nobody
 *  reads, so the export's own name is what the app shows.
 *
 *  A display aid only: nothing queries by it, and a file that is missing or
 *  doesn't parse reads as no names, which the next sync writes again. */

const NAMES_FILE = 'account-names.json';
const NAMES_VERSION = 1;

/** A folder's accounts are subscriptions or projects, in the hundreds at
 *  most; beyond this the file stops growing. */
export const MAX_FOCUS_ACCOUNT_NAMES = 20_000;

export function focusAccountNamesPath(dataDir: string, provider: ProviderName): string {
  return join(providerMetaDir(dataDir, provider), NAMES_FILE);
}

export async function readFocusAccountNames(dataDir: string, provider: ProviderName): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(focusAccountNamesPath(dataDir, provider), 'utf-8'));
  } catch {
    return names;
  }
  if (!isStringRecord(parsed) || parsed['version'] !== NAMES_VERSION || !isStringRecord(parsed['names'])) return names;
  for (const [id, name] of Object.entries(parsed['names'])) {
    if (id.length > 0 && typeof name === 'string' && name.length > 0) names.set(id, name);
  }
  return names;
}

/** Adds this sync's names to the ones already kept; a name read now replaces
 *  the one kept for the same id. Names of accounts no synced period mentions
 *  any more stay: they cost nothing, and a period synced again brings its
 *  accounts back. */
export async function mergeFocusAccountNames(
  dataDir: string,
  provider: ProviderName,
  seen: ReadonlyMap<string, string>,
): Promise<void> {
  if (seen.size === 0) return;
  const names = await readFocusAccountNames(dataDir, provider);
  for (const [id, name] of seen) {
    if (names.has(id) || names.size < MAX_FOCUS_ACCOUNT_NAMES) names.set(id, name);
  }
  const path = focusAccountNamesPath(dataDir, provider);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    const sorted = Object.fromEntries([...names].sort(([a], [b]) => a.localeCompare(b)));
    await writeFile(tmp, JSON.stringify({ version: NAMES_VERSION, names: sorted }), 'utf-8');
    await rename(tmp, path);
  } catch (err: unknown) {
    await rm(tmp, { force: true }).catch(() => { /* best effort */ });
    throw err;
  }
}
