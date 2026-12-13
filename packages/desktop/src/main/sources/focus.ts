import { createFocusFolderStore, DEFAULT_RETENTION_DAYS, readFocusAccountNames, syncFocusFolderPeriods } from '@costgoblin/core';
import { focusFolderReadOptions } from '../focus-folder-store.js';
import { asError } from './definition.js';
import type { DesktopSourceDefinition } from './definition.js';
import { existingTierRetention } from './wizard-sync.js';

export const focusDesktopSource = {
  type: 'focus',
  accountLabel: 'Account',
  localFolder: true,
  // One tier, whose "bucket" is the folder. Nothing else of the replaced
  // entry's sync block is carried: the validator rejects every other tier.
  wizardEntry: ({ wizard, existingSync }) => {
    const retentionDays = wizard.retentionDays ?? existingTierRetention(existingSync, 'daily') ?? DEFAULT_RETENTION_DAYS.daily;
    const intervalMinutes = typeof existingSync['intervalMinutes'] === 'number' ? existingSync['intervalMinutes'] : 60;
    return {
      name: wizard.providerName,
      type: 'focus',
      sync: { daily: { bucket: wizard.dailyBucket, retentionDays }, intervalMinutes },
    };
  },
  // A folder on this computer: nothing to sign in to, so the failure (a
  // missing folder, a file that can't be read) is already the message.
  friendlyError: err => asError(err),
  // A folder is listed by reading its files, which needs the query engine:
  // `createObjectStoreHandle` has no store for it.
  inventoryStore: (db, dataDir, providerName) => createFocusFolderStore({ dataDir, providerName, ...focusFolderReadOptions(db) }),
  // The names the last syncs read from the files' SubAccountName.
  accountNames: (dataDir, providerName) => readFocusAccountNames(dataDir, providerName),
  sync: async job => {
    // `resolveBucketPath` refuses any other tier for a folder; checked again
    // because the tier crosses a thread boundary as loose data.
    if (job.tier !== 'daily') {
      throw new Error('A folder of FOCUS files has a daily tier only');
    }
    return syncFocusFolderPeriods({
      // The folder itself: for this provider it is what `bucketPath` holds.
      folder: job.bucketPath,
      providerName: job.providerName,
      dataDir: job.dataDir,
      files: job.files,
      signal: job.signal,
      onProgress: job.onProgress,
    });
  },
} satisfies DesktopSourceDefinition<'focus'>;
