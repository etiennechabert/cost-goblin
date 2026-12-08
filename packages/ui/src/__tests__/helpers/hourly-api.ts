import { asBucketPath } from '@costgoblin/core/browser';
import type { CostGoblinConfig } from '@costgoblin/core/browser';
import { MockCostApi } from '../../__fixtures__/mock-api.js';

/** A mock whose AWS provider syncs the hourly files, kept for 30 days: the
 *  date picker offers Hourly once this config has loaded. */
export class HourlyApi extends MockCostApi {
  override async getConfig(): Promise<CostGoblinConfig> {
    const base = await super.getConfig();
    return {
      ...base,
      providers: base.providers.map(p => (p.type === 'aws'
        ? { ...p, sync: { ...p.sync, hourly: { bucket: asBucketPath('acme-cur/hourly'), retentionDays: 30 } } }
        : p)),
    };
  }
}
