import { ipcMain } from 'electron';
import { isStringRecord, logger } from '@costgoblin/core';
import type { OrgSyncResult, OrgSyncProgress } from '@costgoblin/core';
import { syncOrgAccounts } from '../aws-org-client.js';
import { syncRegionNames } from '../aws-ssm-client.js';
import { ORG_FILE, buildFlatOrgTags, clearOrgFiles, decodeOrgSyncResult, writeOrgResult } from '../org-file.js';
import type { AppContext } from './context.js';

export function registerOrgHandlers(app: AppContext): void {
  const { ctx, invalidateDimensions } = app;
  let orgSyncProgress: OrgSyncProgress | null = null;
  // Latest result of the SSM region-name sync. Lets the UI tell the user why
  // region friendly names didn't populate (typically: missing IAM permission)
  // instead of the silent "not synced" we showed before.
  let lastRegionSyncError: string | null = null;

  async function orgResultPath(): Promise<string> {
    const path = await import('node:path');
    return path.join(ctx.stateDir, ORG_FILE);
  }

  ipcMain.handle('org:sync-accounts', async (_event, profile: string): Promise<OrgSyncResult> => {
    orgSyncProgress = { phase: 'accounts', done: 0, total: 0 };
    try {
      const result = await syncOrgAccounts(profile, (p) => { orgSyncProgress = p; });
      const fs = await import('node:fs/promises');
      const path = await import('node:path');

      const leftovers = await writeOrgResult(ctx.stateDir, result);
      for (const f of leftovers.deleted) logger.info(`Removed ${f}, left by a workspace that read several sources`);
      for (const f of leftovers.failed) logger.info(`Failed to remove ${f.file}: ${f.message}`);
      await fs.writeFile(path.join(ctx.stateDir, 'org-account-tags.json'), buildFlatOrgTags(result.accounts));

      // Piggyback the SSM region-name sync onto the existing org-sync flow.
      // Failures here are non-fatal — region names are a display nicety and
      // the user has already paid the auth cost for the org sync. Capture
      // the error so the UI can hint at the cause (most often: profile
      // lacks ssm:GetParametersByPath). Region data is global: one file.
      orgSyncProgress = { phase: 'regions', done: 0, total: 0 };
      try {
        const regionMap = await syncRegionNames(profile);
        await fs.writeFile(path.join(ctx.stateDir, 'region-names.json'), JSON.stringify(regionMap, null, 2));
        lastRegionSyncError = null;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.info(`Region-name sync failed (non-fatal): ${msg}`);
        lastRegionSyncError = msg;
      }
      // Drop the cached id→name and region maps, as the standalone region
      // sync and the clear do: names are resolved after the query, from
      // these files, and a map cached before the sync would keep showing
      // the accounts by id until the next data sync.
      invalidateDimensions();

      orgSyncProgress = null;
      return result;
    } catch (err: unknown) {
      orgSyncProgress = null;
      throw err;
    }
  });

  ipcMain.handle('org:get-result', async (): Promise<OrgSyncResult | null> => {
    const fs = await import('node:fs/promises');
    try {
      const raw = await fs.readFile(await orgResultPath(), 'utf-8');
      return decodeOrgSyncResult(raw);
    } catch {
      return null;
    }
  });

  ipcMain.handle('org:get-progress', (): OrgSyncProgress | null => {
    return orgSyncProgress;
  });

  // Standalone SSM resync — same syncRegionNames(), same destination file,
  // but doesn't drag the org sync along. Lets the user fix a transient SSM
  // failure (perm denied, network blip) without redoing the slow per-account
  // tag fetch loop. lastRegionSyncError mirrors the merged sync's tracking.
  ipcMain.handle('ssm:sync-region-names', async (_event, profile: string): Promise<{ count: number; syncedAt: string }> => {
    orgSyncProgress = { phase: 'regions', done: 0, total: 0 };
    try {
      const regionMap = await syncRegionNames(profile);
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      await fs.writeFile(path.join(ctx.stateDir, 'region-names.json'), JSON.stringify(regionMap, null, 2));
      lastRegionSyncError = null;
      invalidateDimensions();
      orgSyncProgress = null;
      return { count: Object.keys(regionMap.regions).length, syncedAt: regionMap.syncedAt };
    } catch (err: unknown) {
      orgSyncProgress = null;
      const msg = err instanceof Error ? err.message : String(err);
      lastRegionSyncError = msg;
      throw err;
    }
  });

  ipcMain.handle('org:clear-data', async (): Promise<void> => {
    // Wipes everything the org sync produced — the accounts file (and any
    // per-source file a workspace of several sources left), the flat tag lookup used for resource-tag
    // fallback, and the SSM region-name cache. ENOENT is swallowed so the
    // call is idempotent (clicking twice doesn't error). The next sync
    // re-creates whichever files succeed.
    const orgFiles = await clearOrgFiles(ctx.stateDir);
    for (const f of orgFiles.deleted) logger.info(`Cleared ${f}`);
    for (const f of orgFiles.failed) logger.info(`Failed to clear ${f.file}: ${f.message}`);
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    for (const f of ['org-account-tags.json', 'region-names.json']) {
      try {
        await fs.unlink(path.join(ctx.stateDir, f));
        logger.info(`Cleared ${f}`);
      } catch (err: unknown) {
        const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
        if (code !== 'ENOENT') logger.info(`Failed to clear ${f}: ${String(err)}`);
      }
    }
    lastRegionSyncError = null;
    // Drop the cached id→name + region maps so subsequent queries re-load
    // (they'll find nothing and treat all values as raw).
    invalidateDimensions();
  });

  ipcMain.handle('org:get-region-names-info', async (): Promise<{ count: number; syncedAt: string; lastError: string | null; regions: Record<string, { longName: string; country: string; continent: string }> } | null> => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    try {
      const raw = await fs.readFile(path.join(ctx.stateDir, 'region-names.json'), 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (!isStringRecord(parsed)) return null;
      const regions = parsed['regions'];
      const syncedAt = parsed['syncedAt'];
      if (!isStringRecord(regions) || typeof syncedAt !== 'string') return null;
      const out: Record<string, { longName: string; country: string; continent: string }> = {};
      for (const [code, info] of Object.entries(regions)) {
        if (!isStringRecord(info)) continue;
        const longName = info['longName'];
        if (typeof longName !== 'string' || longName.length === 0) continue;
        const country = typeof info['country'] === 'string' ? info['country'] : '';
        const continent = typeof info['continent'] === 'string' ? info['continent'] : '';
        out[code] = { longName, country, continent };
      }
      return { count: Object.keys(out).length, syncedAt, lastError: lastRegionSyncError, regions: out };
    } catch {
      // No file yet, but we may still know why from the most recent attempt.
      if (lastRegionSyncError !== null) {
        return { count: 0, syncedAt: '', lastError: lastRegionSyncError, regions: {} };
      }
      return null;
    }
  });
}
