import { asBucketPath } from '../../types/branded.js';
import type { ProviderName } from '../../types/branded.js';
import type { FocusProviderConfig, FocusSyncConfig } from '../../types/config.js';
import { FOCUS_FOLDER_PATH_RULE, isFocusFolderPath } from '../../config/focus-folder-path.js';
import { ConfigValidationError, assertNumber, assertObject, assertString } from '../../config/validation-primitives.js';

/** A `focus` provider's sync block: one tier, whose `bucket` is the folder
 *  holding the FOCUS files. The other tiers are rejected rather than ignored,
 *  as the `gcp` validator rejects `costOptimization`: silently dropping a tier
 *  the user configured would look like a sync bug. */
function validateFocusSync(raw: unknown): FocusSyncConfig {
  assertObject(raw, 'sync');
  assertObject(raw['daily'], 'sync.daily');
  const daily = raw['daily'];
  assertString(daily['bucket'], 'sync.daily.bucket');
  if (!isFocusFolderPath(daily['bucket'])) {
    throw new ConfigValidationError(`sync.daily.bucket of a 'focus' provider must be ${FOCUS_FOLDER_PATH_RULE}`);
  }
  assertNumber(daily['retentionDays'], 'sync.daily.retentionDays');
  for (const tier of ['hourly', 'costOptimization']) {
    if (raw[tier] !== undefined) {
      throw new ConfigValidationError(`sync.${tier} is not supported for a 'focus' provider — a folder of FOCUS files has a daily tier only`);
    }
  }
  assertNumber(raw['intervalMinutes'], 'sync.intervalMinutes');
  return {
    daily: { bucket: asBucketPath(daily['bucket']), retentionDays: daily['retentionDays'] },
    intervalMinutes: raw['intervalMinutes'],
  };
}

export function validateFocusProvider(raw: Readonly<Record<string, unknown>>, name: ProviderName): FocusProviderConfig {
  return { name, type: 'focus', sync: validateFocusSync(raw['sync']) };
}
