import { readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isStringRecord } from '@costgoblin/core';
import type { OrgAccount, OrgSyncResult } from '@costgoblin/core';

/** The AWS Organizations sync's storage: one `org-accounts.json` in
 *  `stateDir`, holding the workspace source's OrgSyncResult.
 *
 *  Every consumer reads that file: org:get-result's decode, the rollup
 *  shape-signature digest, getAccountMap / loadOrgAccountsMap,
 *  generateFlatOrgTags, and data-sharing enrichment, which ships the file
 *  verbatim (the pulling side strictly re-decodes it, see peer-enrichment.ts).
 *
 *  A workspace once read several sources, and kept one
 *  `org-accounts.{provider}.json` per source beside a merge of them in
 *  `org-accounts.json`. The merge is the file nothing else needs, so a write
 *  or a clear deletes the per-source files it finds; one left over is never
 *  read.
 *
 *  Pure module: path-based node:fs I/O only, no Electron — unit-testable
 *  against a temp directory. */

export const ORG_FILE = 'org-accounts.json';

/** The per-source files of a workspace that read several sources. */
const LEFTOVER_PATTERN = /^org-accounts\.[^.]+\.json$/;

export interface ClearOrgFilesResult {
  /** File names actually removed (for logging). */
  readonly deleted: readonly string[];
  /** Non-ENOENT unlink failures — the clear keeps going past them. */
  readonly failed: readonly { readonly file: string; readonly message: string }[];
}

function errorCode(err: unknown): unknown {
  return typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
}

/** Every value a string — what OrgAccount.tags promises. isStringRecord alone
 *  only proves "a plain object", which would let `{ team: 42 }` narrow to it. */
function isStringValuedRecord(v: unknown): v is Readonly<Record<string, string>> {
  return isStringRecord(v) && Object.values(v).every(value => typeof value === 'string');
}

function isOrgAccount(v: unknown): v is OrgAccount {
  if (!isStringRecord(v)) return false;
  return (
    typeof v['id'] === 'string' &&
    typeof v['name'] === 'string' &&
    typeof v['email'] === 'string' &&
    typeof v['status'] === 'string' &&
    typeof v['joinedTimestamp'] === 'string' &&
    typeof v['ouPath'] === 'string' &&
    isStringValuedRecord(v['tags'])
  );
}

/** Strict decode of an org-accounts JSON payload. Keys beyond the
 *  OrgSyncResult (the `providers` list a merge of several sources carried)
 *  are ignored. Null on any malformation. */
export function decodeOrgSyncResult(raw: string): OrgSyncResult | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!isStringRecord(parsed)) return null;
  const accounts = parsed['accounts'];
  const orgId = parsed['orgId'];
  const syncedAt = parsed['syncedAt'];
  if (!Array.isArray(accounts) || typeof orgId !== 'string' || typeof syncedAt !== 'string') return null;
  if (!accounts.every(isOrgAccount)) return null;
  return { accounts, orgId, syncedAt };
}

async function leftoverFiles(stateDir: string): Promise<readonly string[]> {
  try {
    return (await readdir(stateDir)).filter(f => LEFTOVER_PATTERN.test(f)).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** Unlink each file, swallowing ENOENT and collecting other failures. */
async function unlinkAll(stateDir: string, files: readonly string[]): Promise<ClearOrgFilesResult> {
  const outcomes = await Promise.allSettled(files.map(file => unlink(join(stateDir, file))));
  const deleted: string[] = [];
  const failed: { file: string; message: string }[] = [];
  outcomes.forEach((outcome, i) => {
    const file = files[i];
    if (file === undefined) return;
    if (outcome.status === 'fulfilled') deleted.push(file);
    else if (errorCode(outcome.reason) !== 'ENOENT') {
      failed.push({ file, message: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
    }
  });
  return { deleted, failed };
}

/** Store a sync's result as the org file, then delete the per-source files
 *  a workspace of several sources left. Returns what the cleanup could not
 *  delete, for the caller to log: the result itself is written. */
export async function writeOrgResult(stateDir: string, result: OrgSyncResult): Promise<ClearOrgFilesResult> {
  await writeFile(join(stateDir, ORG_FILE), JSON.stringify(result, null, 2));
  return unlinkAll(stateDir, await leftoverFiles(stateDir));
}

/** The flat org-account-tags.json payload for the account-tag fallback.
 *  Entry shape {id, tags, ouPath} matches context.ts's generateFlatOrgTags —
 *  including ouPath up front so getOrgAccountsPath's schema probe never has
 *  to regenerate the file. */
export function buildFlatOrgTags(accounts: readonly OrgAccount[]): string {
  return JSON.stringify(accounts.map(a => ({ id: a.id, tags: a.tags, ouPath: a.ouPath })));
}

/** Delete the org file and any per-source file left over. ENOENT is
 *  swallowed (idempotent — clicking Clear twice must not error); other
 *  failures are collected so the caller can log them while the clear keeps
 *  going. */
export async function clearOrgFiles(stateDir: string): Promise<ClearOrgFilesResult> {
  return unlinkAll(stateDir, [ORG_FILE, ...await leftoverFiles(stateDir)]);
}
