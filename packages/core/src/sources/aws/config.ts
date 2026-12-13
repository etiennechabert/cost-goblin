import type { ProviderName } from '../../types/branded.js';
import type { AwsProviderConfig, SyncConfig } from '../../types/config.js';
import { assertNumber, assertObject, assertString, validateSyncTier } from '../../config/validation-primitives.js';

function validateSync(raw: unknown): SyncConfig {
  assertObject(raw, 'sync');
  const daily = validateSyncTier(raw['daily'], 'sync.daily');
  const hourly = raw['hourly'] === undefined ? undefined : validateSyncTier(raw['hourly'], 'sync.hourly');
  const costOptimization = raw['costOptimization'] === undefined ? undefined : validateSyncTier(raw['costOptimization'], 'sync.costOptimization');
  assertNumber(raw['intervalMinutes'], 'sync.intervalMinutes');
  return {
    daily,
    ...(hourly === undefined ? {} : { hourly }),
    ...(costOptimization === undefined ? {} : { costOptimization }),
    intervalMinutes: raw['intervalMinutes'],
  };
}

/** The AWS credentials profile, from the current flattened field or the
 *  legacy nested `credentials: { profile }` shape (pre-#516 configs and
 *  bundles still on disk) — read both, emit only `credentialsProfile`. */
function resolveCredentialsProfile(raw: Readonly<Record<string, unknown>>, ctx: string): string {
  if (raw['credentialsProfile'] !== undefined) {
    assertString(raw['credentialsProfile'], `${ctx}.credentialsProfile`);
    return raw['credentialsProfile'];
  }
  assertObject(raw['credentials'], `${ctx}.credentialsProfile`);
  const credentials = raw['credentials'];
  assertString(credentials['profile'], `${ctx}.credentials.profile`);
  return credentials['profile'];
}

export function validateAwsProvider(raw: Readonly<Record<string, unknown>>, name: ProviderName, ctx: string): AwsProviderConfig {
  const credentialsProfile = resolveCredentialsProfile(raw, ctx);
  const sync = validateSync(raw['sync']);
  return {
    name,
    type: 'aws',
    credentialsProfile,
    sync,
  };
}
