import {
  DEFAULT_RETENTION_DAYS,
  isCredentialError,
  isS3SyncDownloadFailure,
  syncSelectedFiles,
} from '@costgoblin/core';
import { asError } from './definition.js';
import type { DesktopSourceDefinition } from './definition.js';
import { bucketTiersSync, existingTierRetention } from './wizard-sync.js';

/** A failure as the remedy for an expired AWS session: the message ends in a
 *  `Run: <command>` clause (`error-boundary.tsx` splits on it) and names
 *  `AWS credentials`, which the toolbar sniffs for its sign-in button. */
function friendlyError(err: unknown, profile: string): Error {
  if (isCredentialError(err)) {
    return new Error(`AWS credentials expired for profile "${profile}". Run: aws sso login --profile ${profile}`);
  }
  if (isS3SyncDownloadFailure(err)) {
    return new Error(`Download from S3 failed — your AWS session may have expired. Run: aws sso login --profile ${profile} and retry. If it persists, check your network/VPN connection.`);
  }
  return asError(err);
}

export const awsDesktopSource = {
  type: 'aws',
  accountLabel: 'Account',
  localFolder: false,
  wizardEntry: input => {
    const { wizard, existingSync } = input;
    const sync = bucketTiersSync(input, []);
    if (wizard.costOptBucket !== undefined && wizard.costOptBucket.length > 0) {
      const retentionDays = wizard.costOptRetentionDays ?? existingTierRetention(existingSync, 'costOptimization') ?? DEFAULT_RETENTION_DAYS.costOptimization;
      sync['costOptimization'] = { bucket: wizard.costOptBucket, retentionDays };
    }
    return {
      name: wizard.providerName,
      type: 'aws',
      credentialsProfile: wizard.profile,
      sync,
    };
  },
  friendlyError: (err, auth) => (auth.kind === 'aws-profile' ? friendlyError(err, auth.profile) : asError(err)),
  // `createObjectStoreHandle` opens S3 from the profile.
  inventoryStore: () => undefined,
  accountNames: () => Promise.resolve(new Map()),
  sync: async job => {
    if (job.auth.kind !== 'aws-profile') throw new Error('An AWS sync needs an AWS profile');
    return syncSelectedFiles({
      bucketPath: job.bucketPath,
      profile: job.auth.profile,
      providerName: job.providerName,
      dataDir: job.dataDir,
      expectedDataType: job.tier,
      files: job.files,
      signal: job.signal,
      onProgress: job.onProgress,
    });
  },
} satisfies DesktopSourceDefinition<'aws'>;
