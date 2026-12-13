import type { Dimension } from '../types/api.js';
import type { CostGoblinConfig, OrgNode } from '../types/config.js';
import type { ChannelMap } from './channel-map.js';

/** Config loading: costgoblin.yaml and its providers, the dimensions and the
 *  org tree as loaded. */
export interface ConfigApi {
  getConfig(): Promise<CostGoblinConfig>;
  getDimensions(): Promise<Dimension[]>;
  getOrgTree(): Promise<OrgNode[]>;
  /** Create or update the provider named `providerName` (UPSERT — other
   *  configured providers are preserved). */
  writeConfig(config: {
    providerName: string;
    /** Provider arm to write. Omitted means `'aws'`, so pre-#517 callers
     *  keep their behaviour. `profile` is read only by the aws arm and
     *  `keyFile` only by the gcp one; `costOptBucket` is ignored for gcp,
     *  which has no Cost Optimization Hub analogue. For `focus`, `dailyBucket`
     *  is the folder to read and only `retentionDays` applies beside it. */
    type?: 'aws' | 'gcp' | 'focus' | undefined;
    profile: string;
    keyFile?: string | undefined;
    /** GCP only: the service account to read the bucket as. Authoritative
     *  when present — '' clears an existing entry's reader. Omit it to keep
     *  the entry's value (or none, for a new provider). */
    impersonateServiceAccount?: string | undefined;
    dailyBucket: string;
    /** Per-tier retention, each from that tier's own picker on the Confirm
     *  step. Omitted keeps the replaced entry's value, else the core default. */
    retentionDays?: number | undefined;
    hourlyRetentionDays?: number | undefined;
    costOptRetentionDays?: number | undefined;
    hourlyBucket?: string | undefined;
    costOptBucket?: string | undefined;
    tags?: { tagName: string; label: string; concept?: string | undefined }[] | undefined;
  }): Promise<void>;
  /** Swap the AWS credentials profile of one provider (default: the first),
   *  leaving bucket paths and every other config field untouched. */
  updateAwsProfile(profile: string, providerName?: string): Promise<void>;
  /** Remove a provider from the config by exact name. Its on-disk data tree
   *  is left in place (never a data-loss operation); rejects removing the
   *  last remaining provider. */
  removeProvider(providerName: string): Promise<void>;
}

export const configChannels = {
  getConfig: { channel: 'config:get', args: 0 },
  getDimensions: { channel: 'config:dimensions', args: 0 },
  getOrgTree: { channel: 'config:org-tree', args: 0 },
  writeConfig: { channel: 'setup:write-config', args: 1 },
  updateAwsProfile: { channel: 'config:update-aws-profile', args: 2 },
  removeProvider: { channel: 'config:remove-provider', args: 1 },
} satisfies ChannelMap<ConfigApi>;
