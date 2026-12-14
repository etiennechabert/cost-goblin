import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrgAccount, OrgSyncResult } from '@costgoblin/core';
import { ORG_FILE, buildFlatOrgTags, clearOrgFiles, decodeOrgSyncResult, writeOrgResult } from '../main/org-file.js';

function account(id: string, overrides?: Partial<OrgAccount>): OrgAccount {
  return {
    id,
    name: `acct-${id}`,
    email: `${id}@example.com`,
    status: 'ACTIVE',
    joinedTimestamp: '2024-01-01T00:00:00Z',
    ouPath: '/Root',
    tags: {},
    ...overrides,
  };
}

function syncResult(orgId: string, syncedAt: string, accounts: readonly OrgAccount[]): OrgSyncResult {
  return { accounts, orgId, syncedAt };
}

describe('org-file', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'cg-org-file-'));
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
  });

  // A workspace that read several sources kept one org-accounts.{provider}.json
  // per source beside a merge of them in org-accounts.json.
  function writeLeftovers(): void {
    writeFileSync(join(stateDir, 'org-accounts.aws-main.json'), '{}');
    writeFileSync(join(stateDir, 'org-accounts.aws-payer.json'), '{}');
  }

  describe('writeOrgResult', () => {
    it('writes the result as the org file, and deletes the per-source files of a workspace that read several', async () => {
      writeLeftovers();
      writeFileSync(join(stateDir, 'unrelated.json'), '{}');
      const result = syncResult('o-1', '2026-03-01T00:00:00Z', [account('111', { tags: { Team: 'core' } })]);

      expect(await writeOrgResult(stateDir, result)).toEqual({
        deleted: ['org-accounts.aws-main.json', 'org-accounts.aws-payer.json'],
        failed: [],
      });
      expect(JSON.parse(readFileSync(join(stateDir, ORG_FILE), 'utf-8'))).toEqual(result);
      expect(readdirSync(stateDir).sort()).toEqual([ORG_FILE, 'unrelated.json']);
    });

    it('keeps the result when a leftover cannot be deleted, and reports it', async () => {
      mkdirSync(join(stateDir, 'org-accounts.aws-main.json'));
      const result = syncResult('o-1', '2026-03-01T00:00:00Z', []);
      const outcome = await writeOrgResult(stateDir, result);
      expect(outcome.deleted).toEqual([]);
      expect(outcome.failed.map(f => f.file)).toEqual(['org-accounts.aws-main.json']);
      expect(decodeOrgSyncResult(readFileSync(join(stateDir, ORG_FILE), 'utf-8'))).toEqual(result);
    });
  });

  describe('clearOrgFiles', () => {
    it('deletes the org file and any leftover, idempotently', async () => {
      writeLeftovers();
      writeFileSync(join(stateDir, ORG_FILE), '{}');
      writeFileSync(join(stateDir, 'unrelated.json'), '{}');
      expect(await clearOrgFiles(stateDir)).toEqual({
        deleted: [ORG_FILE, 'org-accounts.aws-main.json', 'org-accounts.aws-payer.json'],
        failed: [],
      });
      expect(readdirSync(stateDir)).toEqual(['unrelated.json']);
      expect(await clearOrgFiles(stateDir)).toEqual({ deleted: [], failed: [] });
    });

    it('reads a missing state folder as nothing to clear', async () => {
      expect(await clearOrgFiles(join(stateDir, 'missing'))).toEqual({ deleted: [], failed: [] });
    });
  });

  describe('decodeOrgSyncResult', () => {
    it('decodes a well-formed payload, ignoring the source list a merge of several carried', () => {
      const result = syncResult('o-1', '2026-03-01T00:00:00Z', [account('111', { tags: { Team: 'core' } })]);
      expect(decodeOrgSyncResult(JSON.stringify(result))).toEqual(result);
      const merged = { ...result, providers: [{ provider: 'aws-main', orgId: 'o-1', syncedAt: result.syncedAt }] };
      expect(decodeOrgSyncResult(JSON.stringify(merged))).toEqual(result);
    });

    it('rejects an account whose tag values are not all strings', () => {
      // OrgAccount types tags as Record<string, string>; the guard must
      // enforce that, not just "some object", before narrowing to it.
      const raw = JSON.stringify({ accounts: [{ ...account('111'), tags: { Team: 42 } }], orgId: 'o-1', syncedAt: 's' });
      expect(decodeOrgSyncResult(raw)).toBeNull();
      const nested = JSON.stringify({ accounts: [{ ...account('111'), tags: { Team: { deep: 'x' } } }], orgId: 'o-1', syncedAt: 's' });
      expect(decodeOrgSyncResult(nested)).toBeNull();
    });
  });

  describe('buildFlatOrgTags', () => {
    it('projects id/tags/ouPath per account (the shape getOrgAccountsPath probes for)', () => {
      const accounts = [
        account('111', { tags: { Team: 'core' }, ouPath: '/Root/Prod' }),
        account('222'),
      ];
      expect(JSON.parse(buildFlatOrgTags(accounts))).toEqual([
        { id: '111', tags: { Team: 'core' }, ouPath: '/Root/Prod' },
        { id: '222', tags: {}, ouPath: '/Root' },
      ]);
    });
  });
});
