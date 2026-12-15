import {
  asBucketPath,
  asProviderName,
  asDimensionId,
  asDollars,
  asDateString,
  asEntityRef,
  formatPeriodLabel,
  periodEnd,
  periodStart,
  shiftPeriodStart,
  type DateString,
  type DigestEvent,
  type DigestParams,
  type DigestPeriodTotal,
  type DigestResult,
  type DigestStatus,
  type AccountMappingStatus,
  type ColumnValuesPreview,
  type CommitmentCoverageParams,
  type CommitmentCoverageResult,
  type CommitmentsParams,
  type CommitmentsResult,
  type CostApi,
  type PerformanceInfo,
  type CostResult,
  type DailyCostsParams,
  type DailyCostsResult,
  type BudgetsConfig,
  type BudgetStatusParams,
  type BudgetStatusResult,
  type ForecastParams,
  type ForecastResult,
  type DataInventoryResult,
  type DataTier,
  type GcpIdentityResult,
  type GcpProject,
  type GcsBrowseResult,
  type GcsDownloadCheckParams,
  type FocusFolderCheck,
  type GcsDownloadCheckResult,
  type Dimension,
  type EntityDetailResult,
  type OrgNode,
  type FocusProviderConfig,
  type GcpProviderConfig,
  type ProviderConfig,
  type PruneResult,
  type SavingsPreferences,
  type SavingsPreferencesUpdate,
  type SavingsResult,
  type SyncStatus,
  type SyncLogLine,
  type TrendResult,
  type CostGoblinConfig,
  type DimensionsConfig,
  type ViewsConfig,
  type CostScopeConfig,
  type WorkspaceCurrency,
  type CostScopePreviewRange,
  type CostScopePreviewResult,
  type ExplorerFilterValue,
  type ExplorerOverviewResult,
  type ExplorerRowsResult,
  type AliasSuggestion,
  type ApplyConfigBundleResult,
  type CheckConfigBeaconParams,
  type CheckConfigBeaconResult,
  type ConfigBundleSummary,
  type DataSharingResult,
  type DataSharingStatus,
  type ExportConfigBundleResult,
  type PreviewConfigBundleResult,
  type PreviewSharedSourceResult,
  type PublishConfigBundleResult,
  type PullSharedSourceResult,
  type SharedPullProgress,
  type SharedPullSelection,
  type SharedSourcePreview,
  type SharedSourceInfo,
  type BaselinesListResult,
  type BaselineDetail,
  type BaselineRecord,
  type BaselineCreateInput,
  type BaselineSnapshot,
  type BaselineDriftRow,
  type BaselinesConfigState,
  type BaselinesDiscoveryConfig,
  type RollupGrainEstimate,
  type TelemetryPreferences,
  type TelemetryStatus,
  type TelemetryOutboxEntry,
  type CreateWorkspaceSource,
  type WorkspacesInfo,
  type ExplorerPreferences,
  type ExplorerPreferencesUpdate,
  type UIPreferences,
  DEFAULT_COST_SCOPE,
  DEFAULT_EXPLORER_HIDDEN_COLUMNS,
  DEFAULT_LAG_DAYS,
  SAVINGS_PREFERENCES_DEFAULTS,
  computeBudgetStatuses,
  computeForecast,
  computeRollupEstimate,
  PLUGINS,
  pluginSwitchRefusal,
  resolvePluginStatuses,
  tagSqlColumn,
  validateBudgets,
  validateCostScope,
  withPluginChoice,
  workspaceCapabilities,
  type PluginChoices,
  type PluginId,
  type PluginRegistry,
  type PluginStatuses,
  type WorkspaceCapabilities,
} from '@costgoblin/core/browser';
import type { MissingTagsResult } from '@costgoblin/plugins/tags/api';
import { daysAgo, daysBetween } from '../lib/dates.js';
import { commitmentPurchase, resourceAction } from './savings-recommendations.js';
import { mockCommitmentCoverageResult, mockCommitmentsResult } from './commitments.js';

const MOCK_PEER_HOST = 'mock-peer.local';

/** An active share's idle deadline, 30 min out like the real publisher's. */
function mockAutoStopsAt(): string {
  return new Date(Date.now() + 30 * 60_000).toISOString();
}

export const MOCK_WORKSPACES_INFO: WorkspacesInfo = {
  mode: 'workspace',
  active: 'default',
  workspaces: [
    { name: 'default', active: true, configured: true, sizeBytes: 128 * 1024 * 1024, lastUsedAt: '2026-06-11T09:00:00.000Z' },
  ],
};

const costResult: CostResult = {
  rows: [
    {
      entity: asEntityRef('platform'),
      totalCost: asDollars(42_300.5),
      serviceCosts: {
        'Amazon EC2': asDollars(18_000),
        'Amazon RDS': asDollars(9_500),
        'Amazon S3': asDollars(6_200),
        'AWS Lambda': asDollars(4_100),
        'Amazon CloudFront': asDollars(4_500.5),
      },
    },
    {
      entity: asEntityRef('data'),
      totalCost: asDollars(31_750),
      serviceCosts: {
        'Amazon EC2': asDollars(10_000),
        'Amazon RDS': asDollars(14_000),
        'Amazon S3': asDollars(5_200),
        'AWS Lambda': asDollars(1_500),
        'Amazon CloudFront': asDollars(1_050),
      },
    },
    {
      entity: asEntityRef('growth'),
      totalCost: asDollars(18_900),
      serviceCosts: {
        'Amazon EC2': asDollars(7_000),
        'Amazon RDS': asDollars(4_500),
        'Amazon S3': asDollars(3_100),
        'AWS Lambda': asDollars(2_800),
        'Amazon CloudFront': asDollars(1_500),
      },
    },
    {
      entity: asEntityRef('infra'),
      totalCost: asDollars(14_200),
      serviceCosts: {
        'Amazon EC2': asDollars(9_000),
        'Amazon RDS': asDollars(2_000),
        'Amazon S3': asDollars(1_800),
        'AWS Lambda': asDollars(900),
        'Amazon CloudFront': asDollars(500),
      },
    },
    {
      entity: asEntityRef('ml'),
      totalCost: asDollars(9_600),
      serviceCosts: {
        'Amazon EC2': asDollars(5_500),
        'Amazon RDS': asDollars(1_200),
        'Amazon S3': asDollars(1_400),
        'AWS Lambda': asDollars(800),
        'Amazon CloudFront': asDollars(700),
      },
    },
  ],
  totalCost: asDollars(116_750.5),
  topServices: ['Amazon EC2', 'Amazon RDS', 'Amazon S3', 'AWS Lambda', 'Amazon CloudFront'],
  dateRange: { start: asDateString('2026-03-01'), end: asDateString('2026-03-31') },
};

const trendResult: TrendResult = {
  increases: [
    { entity: asEntityRef('ml'), currentCost: asDollars(9_600), previousCost: asDollars(7_200), delta: asDollars(2_400), percentChange: 33.3 },
    { entity: asEntityRef('platform'), currentCost: asDollars(42_300.5), previousCost: asDollars(38_100), delta: asDollars(4_200.5), percentChange: 11 },
    { entity: asEntityRef('growth'), currentCost: asDollars(18_900), previousCost: asDollars(17_500), delta: asDollars(1_400), percentChange: 8 },
  ],
  savings: [
    { entity: asEntityRef('infra'), currentCost: asDollars(14_200), previousCost: asDollars(16_800), delta: asDollars(-2_600), percentChange: -15.5 },
    { entity: asEntityRef('data'), currentCost: asDollars(31_750), previousCost: asDollars(33_400), delta: asDollars(-1_650), percentChange: -4.9 },
  ],
  totalIncrease: asDollars(8_000.5),
  totalSavings: asDollars(4_250),
};

const missingTagsResult: MissingTagsResult = {
  rows: [
    { accountId: '123456789012', accountName: 'prod-main', resourceId: 'i-0abc123def456gh78', service: 'Amazon EC2', serviceCategory: 'Compute', cost: asDollars(1_200), closestOwner: asEntityRef('platform'), bucket: 'actionable', categoryTaggedRatio: 0.82 },
    { accountId: '234567890123', accountName: 'prod-data', resourceId: 'arn:aws:rds:us-east-1:234567890123:db:analytics-prod', service: 'Amazon RDS', serviceCategory: 'Databases', cost: asDollars(870), closestOwner: asEntityRef('data'), bucket: 'actionable', categoryTaggedRatio: 0.65 },
    { accountId: '345678901234', accountName: 'staging', resourceId: 'arn:aws:s3:::untagged-bucket-staging', service: 'Amazon S3', serviceCategory: 'Storage', cost: asDollars(340), closestOwner: null, bucket: 'likely-untaggable', categoryTaggedRatio: 0 },
  ],
  totalRows: 3,
  totalActionableCost: asDollars(2_070),
  totalLikelyUntaggableCost: asDollars(340),
  totalNonResourceCost: asDollars(150),
  actionableCount: 2,
  likelyUntaggableCount: 1,
  unfilteredActionableCount: 2,
  unfilteredActionableCost: asDollars(2_070),
  unfilteredLikelyUntaggableCount: 1,
  unfilteredLikelyUntaggableCost: asDollars(340),
  nonResourceRows: [
    { service: 'Tax', serviceCategory: '', chargeCategory: 'Tax', cost: asDollars(95) },
    { service: 'AWS Support', serviceCategory: '', chargeCategory: 'Purchase', cost: asDollars(55) },
  ],
};

const entityDetailResult: EntityDetailResult = {
  entity: asEntityRef('platform'),
  totalCost: asDollars(42_300.5),
  previousCost: asDollars(38_100),
  percentChange: 11,
  dailyCosts: [
    { date: asDateString('2026-03-29'), cost: asDollars(1_380), breakdown: { 'Amazon EC2': asDollars(580), 'Amazon RDS': asDollars(310), 'Amazon S3': asDollars(200), 'AWS Lambda': asDollars(140), 'Amazon CloudFront': asDollars(150) }, breakdownByAccount: { 'prod-main': asDollars(900), 'prod-secondary': asDollars(330), 'staging': asDollars(150) } },
    { date: asDateString('2026-03-30'), cost: asDollars(1_420), breakdown: { 'Amazon EC2': asDollars(600), 'Amazon RDS': asDollars(320), 'Amazon S3': asDollars(205), 'AWS Lambda': asDollars(145), 'Amazon CloudFront': asDollars(150) }, breakdownByAccount: { 'prod-main': asDollars(930), 'prod-secondary': asDollars(340), 'staging': asDollars(150) } },
    { date: asDateString('2026-03-31'), cost: asDollars(1_360), breakdown: { 'Amazon EC2': asDollars(560), 'Amazon RDS': asDollars(305), 'Amazon S3': asDollars(198), 'AWS Lambda': asDollars(147), 'Amazon CloudFront': asDollars(150) }, breakdownByAccount: { 'prod-main': asDollars(880), 'prod-secondary': asDollars(330), 'staging': asDollars(150) } },
  ],
  byAccount: [
    { name: 'prod-main', cost: asDollars(28_000), percentage: 66.2 },
    { name: 'prod-secondary', cost: asDollars(10_000), percentage: 23.6 },
    { name: 'staging', cost: asDollars(4_300.5), percentage: 10.2 },
  ],
  byService: [
    { name: 'Amazon EC2', cost: asDollars(18_000), percentage: 42.6 },
    { name: 'Amazon RDS', cost: asDollars(9_500), percentage: 22.5 },
    { name: 'Amazon S3', cost: asDollars(6_200), percentage: 14.7 },
    { name: 'Amazon CloudFront', cost: asDollars(4_500.5), percentage: 10.6 },
    { name: 'AWS Lambda', cost: asDollars(4_100), percentage: 9.7 },
  ],
  bySubEntity: [
    { name: 'backend', cost: asDollars(22_000), percentage: 52 },
    { name: 'frontend', cost: asDollars(12_000), percentage: 28.4 },
    { name: 'shared', cost: asDollars(8_300.5), percentage: 19.6 },
  ],
};

const syncStatus: SyncStatus = { status: 'idle', lastSync: null };

const awsMainProvider: ProviderConfig = {
  name: asProviderName('aws-main'),
  type: 'aws',
  credentialsProfile: 'default',
  sync: { daily: { bucket: asBucketPath('costgoblin-cur-bucket/daily'), retentionDays: 90 }, intervalMinutes: 60 },
};

const config: CostGoblinConfig = {
  providers: [awsMainProvider],
  defaults: { periodDays: 30, costMetric: 'effective', lagDays: 2 },
};

/** A GCP provider on Application Default Credentials: no `credentialsProfile`,
 *  and the daily tier only. Use it (or MOCK_MIXED_PROVIDER_CONFIG) to exercise
 *  the provider-type-dependent UI. */
export const MOCK_GCP_PROVIDER: GcpProviderConfig = {
  name: asProviderName('gcp-main'),
  type: 'gcp',
  sync: { daily: { bucket: asBucketPath('gs://costgoblin-focus-export/focus'), retentionDays: 365 }, intervalMinutes: 60 },
};

/** A folder of FOCUS files: no credential, no bucket, the daily tier only. */
export const MOCK_FOCUS_PROVIDER: FocusProviderConfig = {
  name: asProviderName('azure-main'),
  type: 'focus',
  sync: { daily: { bucket: asBucketPath('/Users/me/exports/azure'), retentionDays: 365 }, intervalMinutes: 60 },
};

/** One AWS and one GCP provider — the shape that exercises every arm-specific
 *  branch at once (badge, credentials chip, hidden hourly/cost-opt tiers). */
export const MOCK_MIXED_PROVIDER_CONFIG: CostGoblinConfig = {
  ...config,
  providers: [awsMainProvider, MOCK_GCP_PROVIDER],
};

/** Two providers with distinct names and credentials profiles — override
 *  `getConfig` with this (e.g. `vi.spyOn(api, 'getConfig').mockResolvedValue(
 *  MOCK_MULTI_PROVIDER_CONFIG)`) to exercise multi-provider UI states. */
export const MOCK_MULTI_PROVIDER_CONFIG: CostGoblinConfig = {
  ...config,
  providers: [
    awsMainProvider,
    {
      name: asProviderName('aws-secondary'),
      type: 'aws',
      credentialsProfile: 'secondary',
      sync: { daily: { bucket: asBucketPath('costgoblin-secondary-bucket/daily'), retentionDays: 90 }, intervalMinutes: 60 },
    },
  ],
};

const mockDimensions: Dimension[] = [
  { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
  { name: asDimensionId('service'), label: 'Service', field: 'service' },
  { name: asDimensionId('region'), label: 'Region', field: 'region' },
  { name: asDimensionId('resource_id'), label: 'Resource', field: 'resource_id' },
  { tagName: 'team', label: 'Team', concept: 'owner', normalize: 'lowercase-kebab', aliases: { platform: ['Platform', 'platform-eng', 'plt'], data: ['Data', 'data-eng', 'data-platform'] } },
  { tagName: 'env', label: 'Environment', concept: 'environment', normalize: 'lowercase', aliases: { prod: ['production', 'prd'], staging: ['stage', 'stg'] } },
  { tagName: 'product', label: 'Product', concept: 'product', normalize: 'lowercase-kebab' },
];

const orgTree: OrgNode[] = [
  {
    name: 'engineering',
    virtual: true,
    children: [
      { name: 'platform', children: [{ name: 'backend' }, { name: 'frontend' }, { name: 'shared' }] },
      { name: 'data', children: [{ name: 'analytics' }, { name: 'pipelines' }] },
      { name: 'ml', children: [{ name: 'training' }, { name: 'inference' }] },
    ],
  },
  { name: 'growth', children: [{ name: 'acquisition' }, { name: 'retention' }] },
  { name: 'infra', children: [{ name: 'networking' }, { name: 'security' }] },
];

/** The newest settled day of the mock workspace: a Friday, so its week is
 *  still running. */
export const MOCK_DIGEST_NEWEST_DAY = asDateString('2026-03-27');
/** The first day the mock workspace has data for. */
export const MOCK_DIGEST_OLDEST_DAY = asDateString('2025-10-01');

function dayOfMonth(day: DateString): number {
  return Number(day.slice(8, 10));
}

function shiftMockDay(day: DateString, days: number): DateString {
  return asDateString(new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10));
}

/** What the mock's running period is forecast to add in its days left. */
export const MOCK_DIGEST_FORECAST_REST = 4_000;

/** A digest for the period `params.day` falls in. Its totals grow with the
 *  period's start day, and its first finding is dated in the period. */
export function mockDigest(params: DigestParams): DigestResult {
  const g = params.granularity;
  const start = periodStart(params.day ?? MOCK_DIGEST_NEWEST_DAY, g);
  const end = periodEnd(start, g);
  const comparedThrough = end < MOCK_DIGEST_NEWEST_DAY ? end : MOCK_DIGEST_NEWEST_DAY;
  const previousStart = shiftPeriodStart(start, g, -1);
  const hasPrevious = previousStart >= periodStart(MOCK_DIGEST_OLDEST_DAY, g);
  const total = 10_000 + dayOfMonth(start) * 100;
  const service = { id: asDimensionId('service'), label: 'Service' };
  const account = { id: asDimensionId('account'), label: 'Account' };
  const team = { id: asDimensionId('tag_team'), label: 'Team' };
  const spikeDay = shiftMockDay(start, 2);
  const newestStart = periodStart(MOCK_DIGEST_NEWEST_DAY, g);
  const history: DigestPeriodTotal[] = [];
  for (let back = 5; back >= 0; back--) {
    const periodDay = shiftPeriodStart(newestStart, g, -back);
    const periodTotal = 10_000 + dayOfMonth(periodDay) * 100;
    // The newest period is still running on the newest day: it has a forecast.
    history.push({
      start: periodDay,
      end: periodEnd(periodDay, g),
      label: formatPeriodLabel(periodDay, g),
      total: asDollars(periodTotal),
      forecast: back === 0 ? asDollars(periodTotal + MOCK_DIGEST_FORECAST_REST) : null,
    });
  }
  return {
    granularity: g,
    period: { start, end, label: formatPeriodLabel(start, g) },
    comparedThrough,
    previous: hasPrevious ? { start: previousStart, end: periodEnd(previousStart, g) } : null,
    total: asDollars(total),
    previousTotal: hasPrevious ? asDollars(total - 800) : null,
    unusual: [
      {
        dimension: service,
        entity: asEntityRef('Amazon EC2'),
        start: spikeDay,
        end: spikeDay,
        actual: asDollars(2140),
        expected: asDollars(610),
        excess: asDollars(1530),
        series: Array.from({ length: 10 }, (_, i) => ({ date: shiftMockDay(spikeDay, i - 7), cost: asDollars(i === 7 ? 2140 : 610) })),
      },
      {
        dimension: account,
        entity: asEntityRef('prod-data'),
        start: spikeDay,
        end: spikeDay,
        actual: asDollars(4900),
        expected: asDollars(3400),
        excess: asDollars(1500),
        series: [],
      },
      {
        dimension: team,
        entity: asEntityRef(''),
        start: shiftMockDay(start, 3),
        end: shiftMockDay(start, 4),
        actual: asDollars(120),
        expected: asDollars(900),
        excess: asDollars(-780),
        series: [],
      },
    ],
    movers: hasPrevious
      ? [
          { dimension: service, entity: asEntityRef('Amazon RDS'), kind: 'increase', current: asDollars(4200), previous: asDollars(3000), delta: asDollars(1200), percentChange: 40 },
          { dimension: team, entity: asEntityRef('platform'), kind: 'decrease', current: asDollars(1500), previous: asDollars(2400), delta: asDollars(-900), percentChange: -37.5 },
          { dimension: service, entity: asEntityRef('Amazon Bedrock'), kind: 'new', current: asDollars(420), previous: asDollars(0), delta: asDollars(420), percentChange: 100 },
          { dimension: account, entity: asEntityRef('sandbox-old'), kind: 'gone', current: asDollars(0), previous: asDollars(310), delta: asDollars(-310), percentChange: -100 },
        ]
      : [],
    dimensions: [service, account, team],
    thresholds: { unusual: asDollars(15), mover: asDollars(100) },
    history,
    newestDay: MOCK_DIGEST_NEWEST_DAY,
    oldestDay: periodStart(MOCK_DIGEST_OLDEST_DAY, g),
  };
}

export class MockCostApi implements CostApi {
  queryCosts(): Promise<CostResult> { return Promise.resolve(costResult); }
  queryDailyCosts(): Promise<DailyCostsResult> {
    const days = Array.from({ length: 30 }, (_, i) => {
      const d = new Date(2026, 2, i + 1);
      const date = d.toISOString().slice(0, 10);
      return {
        date: asDateString(date),
        total: asDollars(3000 + Math.random() * 2000),
        breakdown: {
          platform: asDollars(1200 + Math.random() * 800),
          data: asDollars(900 + Math.random() * 600),
          growth: asDollars(500 + Math.random() * 400),
          infra: asDollars(300 + Math.random() * 200),
        },
      };
    });
    return Promise.resolve({
      days,
      groups: ['platform', 'data', 'growth', 'infra'],
      totalCost: asDollars(days.reduce((s, d) => s + d.total, 0)),
    });
  }
  /** Every request `queryForecast` received, oldest first. */
  readonly forecastCalls: ForecastParams[] = [];
  /** What main does, over this API's own daily costs: the cost scope's
   *  freshness cutoff, then core's forecast. A subclass that answers
   *  queryDailyCosts for the range asked gets the matching forecast. */
  async queryForecast(params: ForecastParams): Promise<ForecastResult> {
    this.forecastCalls.push(params);
    const { lagDays } = await this.getCostScope();
    // The fixture above takes no params; a subclass's override may.
    const readDailyCosts: (dailyParams: DailyCostsParams) => Promise<DailyCostsResult> = this.queryDailyCosts.bind(this);
    return computeForecast(
      { period: params.dateRange, filters: params.filters, cutoff: daysAgo(lagDays ?? DEFAULT_LAG_DAYS) },
      async (dateRange, filters) => {
        const { days } = await readDailyCosts({ dateRange, filters, groupBy: asDimensionId('service'), granularity: 'daily', origin: params.origin });
        return days.filter(d => d.date >= dateRange.start && d.date <= dateRange.end);
      },
    );
  }
  queryTrends(): Promise<TrendResult> { return Promise.resolve(trendResult); }
  queryMissingTags(): Promise<MissingTagsResult> { return Promise.resolve(missingTagsResult); }
  queryCommitments(params: CommitmentsParams): Promise<CommitmentsResult> {
    return Promise.resolve(mockCommitmentsResult(params.dateRange, params.granularity, params.filters));
  }
  queryCommitmentCoverage(params: CommitmentCoverageParams): Promise<CommitmentCoverageResult> {
    return Promise.resolve(mockCommitmentCoverageResult(params.dateRange, params.groupBy, params.filters, params.plan));
  }
  querySavings(): Promise<SavingsResult> {
    return Promise.resolve({
      recommendations: [
        commitmentPurchase(
          { recommendationId: 'rds-ri', actionType: 'PurchaseReservedInstances', resourceType: 'RdsReservedInstances', summary: '10 db.t4g.micro MariaDB in eu-central-1', monthlySavings: asDollars(3000), monthlyCost: asDollars(5500), savingsPercentage: 55 },
          { pool: 'rds-db.t4g-eu-central-1', poolLabel: 'RDS Reserved Instances · db.t4g · eu-central-1 · MariaDB · Single-AZ', term: 'ThreeYears', paymentOption: 'AllUpfront' },
        ),
        resourceAction({ recommendationId: 'vol-delete', accountId: '222222222222', accountName: 'Staging', actionType: 'Delete', resourceType: 'EbsVolume', summary: 'Detach and delete unused volume', region: 'us-east-1', monthlySavings: asDollars(800), monthlyCost: asDollars(800), savingsPercentage: 100, effort: 'Low', resourceArn: 'arn:aws:ec2:us-east-1:222222222222:volume/vol-abc123', currentDetails: '{"ebsVolume":{"configuration":{"storage":{"type":"gp3","sizeInGb":1024}}}}', currentSummary: 'vol-abc123' }),
        resourceAction({ recommendationId: 'i-rightsize', actionType: 'Rightsize', resourceType: 'Ec2Instance', summary: 'Downsize to t3.medium', monthlySavings: asDollars(150), monthlyCost: asDollars(400), savingsPercentage: 37, effort: 'Medium', resourceArn: 'arn:aws:ec2:eu-central-1:111111111111:instance/i-xyz789', currentDetails: '{"ec2Instance":{"configuration":{"instance":{"type":"m5.xlarge"}}}}', recommendedDetails: '{"ec2Instance":{"configuration":{"instance":{"type":"t3.medium"}}}}', currentSummary: 'i-xyz789', restartNeeded: true, rollbackPossible: true, usage: { family: 'm5', targetFamily: 't3', deployment: null } }),
      ],
      totalMonthlySavings: asDollars(3950),
      snapshots: [{ providerName: 'aws-main', date: '2026-06-14' }],
      unreadSnapshots: [],
      currency: { kind: 'single', code: 'USD' },
    });
  }
  queryEntityDetail(): Promise<EntityDetailResult> { return Promise.resolve(entityDetailResult); }
  // Property-style so the declared type keeps the params (see checkConfigBeacon
  // below): syncId addresses one (provider, tier) as '{providerName}:{tier}';
  // the fixture ignores it and always reports the same status.
  getSyncStatus: (syncId?: string) => Promise<SyncStatus> =
    () => Promise.resolve(syncStatus);
  getSyncLog(): Promise<readonly SyncLogLine[]> { return Promise.resolve([]); }
  subscribeSyncLog(): () => void { return () => undefined; }
  appendSyncLog(): Promise<void> { return Promise.resolve(); }
  clearSyncLog(): Promise<void> { return Promise.resolve(); }
  getConfig(): Promise<CostGoblinConfig> { return Promise.resolve(config); }
  getDimensions(): Promise<Dimension[]> { return Promise.resolve(mockDimensions); }
  getOrgTree(): Promise<OrgNode[]> { return Promise.resolve(orgTree); }
  getFilterValues(): Promise<{ value: string; label: string; count: number }[]> { return Promise.resolve([]); }
  /** Same empty fixture inventory for every tier, stamped with the requested
   *  provider when one is addressed (mirrors the desktop handler). */
  getDataInventory(_tier?: DataTier, providerName?: string): Promise<DataInventoryResult> {
    return Promise.resolve({
      ...(providerName === undefined ? {} : { provider: providerName }),
      periods: [],
      totalRemoteSize: 0,
      totalLocalPeriods: 0,
      totalRemotePeriods: 0,
      lastSync: null,
      local: { periods: [], diskBytes: 0, oldestPeriod: null, newestPeriod: null },
    });
  }
  /** Mirrors the desktop handler: the empty fixture, no remote involved. */
  getLocalDataInventory(tier?: DataTier, providerName?: string): Promise<DataInventoryResult> {
    return this.getDataInventory(tier, providerName);
  }
  // Property-style so the declared types keep the params (see getSyncStatus).
  syncPeriods: (files: readonly { key: string; contentHash: string; size: number }[], syncId?: string) => Promise<{ filesDownloaded: number; rowsProcessed: number }> =
    () => Promise.resolve({ filesDownloaded: 0, rowsProcessed: 0 });
  cancelSync: (syncId?: string) => Promise<void> =
    () => Promise.resolve();
  deleteLocalPeriod(): Promise<void> { return Promise.resolve(); }
  openDataFolder(): Promise<void> { return Promise.resolve(); }
  ssoLogin(): Promise<void> { return Promise.resolve(); }
  gcloudLogin(mode?: 'adc' | 'cli'): Promise<void> {
    this.gcloudLogins.push({ mode: mode ?? 'adc' });
    return Promise.resolve();
  }

  /** Every gcloud sign-in the UI asked for. The two modes are not
   *  interchangeable — re-running ADC cannot fix a stale CLI account — so a
   *  test has to be able to see which one a given error produced. */
  readonly gcloudLogins: { mode: 'adc' | 'cli' }[] = [];
  getAccountMapping(): Promise<AccountMappingStatus> { return Promise.resolve({ status: 'missing' }); }
  getSetupStatus(): Promise<{ configured: boolean; postSetup: boolean }> { return Promise.resolve({ configured: true, postSetup: false }); }
  testConnection(): Promise<{ ok: boolean; error?: string | undefined }> { return Promise.resolve({ ok: true }); }
  listAwsProfiles(): Promise<string[]> { return Promise.resolve(['default', 'prod', 'staging']); }
  listS3Buckets(): Promise<{ buckets: { name: string; region: string }[]; error?: string | undefined }> { return Promise.resolve({ buckets: [{ name: 'my-cur-bucket', region: 'eu-central-1' }] }); }
  /** Overridable so a test can drive the browse step's error path (an expired
   *  SSO token / AccessDenied surfaces as `error`, not an empty folder list). */
  s3BrowseResult: Awaited<ReturnType<CostApi['browseS3']>> = { prefixes: ['data', 'metadata'], isBillingExport: true, detectedType: 'daily', missingColumns: [], fileVersioning: 'overwrite' };
  browseS3(): ReturnType<CostApi['browseS3']> { return Promise.resolve(this.s3BrowseResult); }
  savedExportsTemplates: Parameters<CostApi['saveExportsTemplate']>[0][] = [];
  saveExportsTemplateResult: Awaited<ReturnType<CostApi['saveExportsTemplate']>> = { status: 'saved', path: '/Users/me/Downloads/costgoblin-exports.yaml' };
  saveExportsTemplate(defaults: Parameters<CostApi['saveExportsTemplate']>[0]): ReturnType<CostApi['saveExportsTemplate']> {
    this.savedExportsTemplates.push(defaults);
    return Promise.resolve(this.saveExportsTemplateResult);
  }
  hostedExportsTemplateUrl: string | null = null;
  getHostedExportsTemplateUrl(): ReturnType<CostApi['getHostedExportsTemplateUrl']> { return Promise.resolve(this.hostedExportsTemplateUrl); }
  backfillRequests: Parameters<CostApi['fileBackfillCase']>[0][] = [];
  backfillResult: Awaited<ReturnType<CostApi['fileBackfillCase']>> = { status: 'filed', caseId: 'case-171234' };
  fileBackfillCase(request: Parameters<CostApi['fileBackfillCase']>[0]): ReturnType<CostApi['fileBackfillCase']> {
    this.backfillRequests.push(request);
    return Promise.resolve(this.backfillResult);
  }
  listGcpProjects(): Promise<{ projects: readonly GcpProject[]; error?: string | undefined }> {
    return Promise.resolve(this.gcpProjectsResult);
  }

  getGcpIdentities(providerName?: string): Promise<GcpIdentityResult> {
    this.gcpIdentitiesRequestedFor.push(providerName);
    return Promise.resolve(this.gcpIdentitiesResult);
  }

  /** Every `getGcpIdentities` call, by provider name (undefined: the wizard
   *  before a provider exists). */
  readonly gcpIdentitiesRequestedFor: (string | undefined)[] = [];

  /** Overridable so a test can drive each identity warning. The default is
   *  the healthy shape: one human behind both paths, plain-user ADC. */
  gcpIdentitiesResult: GcpIdentityResult = {
    status: 'ok',
    identities: {
      listing: {
        kind: 'user',
        file: { path: '/Users/test/.config/gcloud/application_default_credentials.json', origin: 'well-known' },
        account: { status: 'known', email: 'alice@acme.com' },
      },
      download: { kind: 'gcloud', account: 'alice@acme.com', configuration: 'default' },
      reader: null,
      splitAccounts: null,
    },
  };

  listGcsBuckets(projectId: string, impersonateServiceAccount?: string): Promise<{ buckets: readonly { name: string }[]; error?: string | undefined }> {
    this.gcsBucketsListedFor.push(projectId);
    this.gcsBucketsListedAs.push(impersonateServiceAccount);
    return Promise.resolve(this.gcsBucketsResult);
  }

  browseGcs(params: Parameters<CostApi['browseGcs']>[0]): Promise<GcsBrowseResult> {
    this.gcsBrowsed.push(params);
    // Keyed by prefix so a test can walk `focus/` (the tier parent) into
    // `focus/daily/` (the export) and assert the wizard reacts to each.
    return Promise.resolve(this.gcsBrowseByPrefix[params.prefix] ?? this.gcsBrowseResult);
  }

  verifyGcsDownload(params: GcsDownloadCheckParams): Promise<GcsDownloadCheckResult> {
    this.gcsDownloadChecks.push(params);
    return Promise.resolve(this.gcsDownloadCheckByPath[params.bucketPath] ?? this.gcsDownloadCheckResult);
  }

  /** Overridable download-check answers: one for every folder, or keyed by
   *  the checked `gs://` path so a test can fail a single tier. */
  gcsDownloadCheckResult: GcsDownloadCheckResult = { ok: true };
  gcsDownloadCheckByPath: Record<string, GcsDownloadCheckResult> = {};
  /** Every download check the wizard ran, oldest first. */
  readonly gcsDownloadChecks: GcsDownloadCheckParams[] = [];

  /** Overridable GCP browse fixtures — the defaults describe the layout
   *  `scripts/gcp-focus-exporter` produces with TIERS=daily. */
  gcpProjectsResult: { projects: readonly GcpProject[]; error?: string | undefined } = {
    projects: [
      { projectId: 'acme-prod', name: 'Acme Production' },
      { projectId: 'acme-dev', name: 'Acme Dev' },
    ],
  };

  gcsBucketsResult: { buckets: readonly { name: string }[]; error?: string | undefined } = {
    buckets: [{ name: 'acme-focus-export' }],
  };

  gcsBrowseResult: GcsBrowseResult = {
    prefixes: ['focus'],
    folder: { kind: 'unknown' },
    hasParquet: false,
    truncated: false,
  };

  gcsBrowseByPrefix: Record<string, GcsBrowseResult> = {};

  readonly gcsBucketsListedFor: string[] = [];
  /** The reader each bucket listing ran as (undefined = the ADC login), in
   *  the same order as `gcsBucketsListedFor`. */
  readonly gcsBucketsListedAs: (string | undefined)[] = [];
  readonly gcsBrowsed: Parameters<CostApi['browseGcs']>[0][] = [];

  scaffoldConfig(providerType?: 'aws' | 'gcp'): Promise<void> {
    this.scaffoldedFor.push(providerType ?? 'aws');
    return Promise.resolve();
  }

  /** What the folder picker answers: a path, or null for a cancelled dialog. */
  focusFolderPick: string | null = '/Users/me/exports/azure';
  pickFocusFolder(): Promise<string | null> {
    return Promise.resolve(this.focusFolderPick);
  }

  /** What every folder check answers, and the folders it was asked about. */
  focusFolderCheck: FocusFolderCheck = {
    ok: true,
    fileCount: 2,
    periods: [{ period: '2026-05', rows: 1200 }, { period: '2026-04', rows: 1100 }],
    currencies: ['USD'],
    issues: [],
  };
  readonly focusFoldersChecked: string[] = [];
  checkFocusFolder(folder: string): Promise<FocusFolderCheck> {
    this.focusFoldersChecked.push(folder);
    return Promise.resolve(this.focusFolderCheck);
  }

  /** Provider arms `scaffoldConfig` was asked for, oldest first — the GCP
   *  setup step is only useful if it requests the GCP template. */
  readonly scaffoldedFor: ('aws' | 'gcp')[] = [];
  writeConfig(config: Parameters<CostApi['writeConfig']>[0]): Promise<void> {
    this.writtenConfigs.push(config);
    return Promise.resolve();
  }

  /** Every payload the wizard sent to `writeConfig`, oldest first — the GCP
   *  arm is only correct if it carries `type: 'gcp'` and a `gs://` path. */
  readonly writtenConfigs: Parameters<CostApi['writeConfig']>[0][] = [];
  updateAwsProfile(): Promise<void> { return Promise.resolve(); }
  getSavingsPreferences(): Promise<SavingsPreferences> { return Promise.resolve(SAVINGS_PREFERENCES_DEFAULTS); }
  /** Every save, in order, for tests to assert on. */
  readonly savedSavingsPreferences: SavingsPreferencesUpdate[] = [];
  saveSavingsPreferences(prefs: SavingsPreferencesUpdate): Promise<void> {
    this.savedSavingsPreferences.push(prefs);
    return Promise.resolve();
  }
  getUIPreferences(): Promise<UIPreferences> { return Promise.resolve({ theme: 'dark', palette: 'standard' }); }
  saveUIPreferences(): Promise<void> { return Promise.resolve(); }
  syncOrgAccounts(): Promise<{ accounts: readonly never[]; orgId: string; syncedAt: string }> { return Promise.resolve({ accounts: [], orgId: 'mock', syncedAt: new Date().toISOString() }); }
  getOrgSyncResult(): Promise<null> { return Promise.resolve(null); }
  getOrgSyncProgress(): Promise<null> { return Promise.resolve(null); }
  getRegionNamesInfo(): ReturnType<CostApi['getRegionNamesInfo']> { return Promise.resolve(null); }
  clearOrgData(): Promise<void> { return Promise.resolve(); }
  syncRegionNames(): Promise<{ count: number; syncedAt: string }> { return Promise.resolve({ count: 0, syncedAt: '' }); }
  discoverTagKeys(): Promise<{ tags: { key: string; sampleValues: string[]; rowCount: number; distinctCount: number; coveragePct: number }[]; samplePeriod: string }> { return Promise.resolve({ tags: [{ key: 'team', sampleValues: ['platform', 'payments'], rowCount: 500, distinctCount: 8, coveragePct: 45 }, { key: 'environment', sampleValues: ['production', 'staging'], rowCount: 400, distinctCount: 4, coveragePct: 36 }], samplePeriod: '2026-04' }); }
  discoverColumnValues(): Promise<ColumnValuesPreview> { return Promise.resolve({ values: [{ value: 'Usage', cost: 12345 }, { value: 'Tax', cost: 234 }, { value: 'Credit', cost: -100 }], distinctCount: 3, period: '2026-04', stripIssues: { invalid: [], slow: [], skipped: [] } }); }
  getDimensionsConfig(): Promise<DimensionsConfig> { return Promise.resolve({ builtIn: [{ name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' }], tags: [{ tagName: 'team', label: 'Team', concept: 'owner' as const }] }); }
  saveDimensionsConfig(): Promise<void> { return Promise.resolve(); }
  estimateRollupGrain(candidate: DimensionsConfig): Promise<RollupGrainEstimate> {
    // Feed the real estimator a probe-shaped fixture so the mock matches the
    // shape and thresholds the desktop handler produces. resource_id (when
    // enabled) is near-unique → flagged; the others stay navigational.
    const enabled = (d: { enabled?: boolean | undefined }): boolean => d.enabled !== false;
    const hasResourceId = candidate.builtIn.some(d => d.field === 'resource_id' && enabled(d));
    const probeLineItems = 2_100_000;
    const probeGrainRows = hasResourceId ? 1_840_000 : 92_000;
    // The handler reports tags under their SQL column, as the rollup stores them.
    const teamColumn = tagSqlColumn({ tagName: 'team' });
    // leaveOneOutGrainRows = grain with that dim removed. With resource_id
    // enabled it dominates (removing it collapses the grain ~20×); the others
    // are near-redundant (loo ≈ full grain → ≈ ×1).
    const dimCardinalities = hasResourceId
      ? [
          { column: 'account_id', cardinality: 14, leaveOneOutGrainRows: 1_800_000 },
          { column: 'service', cardinality: 38, leaveOneOutGrainRows: 1_780_000 },
          { column: teamColumn, cardinality: 22, leaveOneOutGrainRows: 1_820_000 },
          { column: 'resource_id', cardinality: 1_820_000, leaveOneOutGrainRows: 92_000 },
        ]
      : [
          { column: 'account_id', cardinality: 14, leaveOneOutGrainRows: 84_000 },
          { column: 'service', cardinality: 38, leaveOneOutGrainRows: 66_000 },
          { column: teamColumn, cardinality: 22, leaveOneOutGrainRows: 88_000 },
        ];
    return Promise.resolve(computeRollupEstimate({
      probePeriod: '2026-04',
      months: 12,
      probeGrainRows,
      probeLineItems,
      rawBytes: 4_900_000_000,
      current: { rows: 1_100_000, bytes: 17_600_000 },
      // The built rollup (current) represents the navigational grain; toggling
      // resource_id ON changes the grain → estimate, OFF → matches → actuals.
      currentMatchesCandidate: !hasResourceId,
      dimCardinalities,
    }));
  }
  getAutoSyncEnabled(): Promise<boolean> { return Promise.resolve(false); }
  setAutoSyncEnabled(): Promise<void> { return Promise.resolve(); }
  getAutoSyncIntervalMinutes(): Promise<number> { return Promise.resolve(24 * 60); }
  setAutoSyncIntervalMinutes(): Promise<void> { return Promise.resolve(); }
  getAutoSyncStatus(): Promise<{ state: 'disabled' }> { return Promise.resolve({ state: 'disabled' }); }
  getAutoPruneEnabled(): Promise<boolean> { return Promise.resolve(false); }
  setAutoPruneEnabled(): Promise<void> { return Promise.resolve(); }
  pruneNow(): Promise<PruneResult> { return Promise.resolve({ deleted: [] }); }
  getViewsConfig(): Promise<ViewsConfig> { return Promise.resolve(MOCK_VIEWS_CONFIG); }
  /** Every config `saveViewsConfig` was asked to persist, oldest first. */
  readonly savedViewsConfigs: ViewsConfig[] = [];
  saveViewsConfig(config: ViewsConfig): Promise<void> {
    this.savedViewsConfigs.push(config);
    return Promise.resolve();
  }
  resetViewsConfig(): Promise<ViewsConfig> { return Promise.resolve(MOCK_VIEWS_CONFIG); }
  revealViewsFolder(): Promise<void> { return Promise.resolve(); }
  /** What `getWorkspaceCurrency` answers. A test sets it before rendering. */
  workspaceCurrency: WorkspaceCurrency = { kind: 'single', code: 'USD' };
  getWorkspaceCurrency(): Promise<WorkspaceCurrency> { return Promise.resolve(this.workspaceCurrency); }
  getCostScope(): Promise<CostScopeConfig> { return Promise.resolve(DEFAULT_COST_SCOPE); }
  /** Every config `saveCostScope` was asked to persist, oldest first. */
  readonly savedCostScopes: CostScopeConfig[] = [];
  /** Refuses what the main process's save refuses, so an editor test can't
   *  pass on a scope the app would not write. */
  saveCostScope(config: CostScopeConfig): Promise<void> {
    return Promise.resolve().then(() => {
      validateCostScope(config);
      this.savedCostScopes.push(config);
    });
  }
  /** The workspace's budgets: what `getBudgets` answers and `saveBudgets`
   *  replaces. A test seeds it before rendering. */
  budgets: BudgetsConfig = { budgets: [] };
  getBudgets(): Promise<BudgetsConfig> { return Promise.resolve(this.budgets); }
  /** Every config `saveBudgets` was asked to persist, oldest first. */
  readonly savedBudgets: BudgetsConfig[] = [];
  /** Refuses what the main process's save refuses (the shape; main also
   *  checks each filter's dimension exists), and keeps what it accepts. */
  saveBudgets(config: BudgetsConfig): Promise<void> {
    return Promise.resolve().then(() => {
      this.budgets = validateBudgets(config);
      this.savedBudgets.push(config);
    });
  }
  /** Every request `queryBudgetStatus` received, oldest first. */
  readonly budgetStatusCalls: BudgetStatusParams[] = [];
  /** What main does, over this API's own daily costs, as `queryForecast`. */
  async queryBudgetStatus(params: BudgetStatusParams): Promise<BudgetStatusResult> {
    this.budgetStatusCalls.push(params);
    const { lagDays } = await this.getCostScope();
    const readDailyCosts: (dailyParams: DailyCostsParams) => Promise<DailyCostsResult> = this.queryDailyCosts.bind(this);
    return computeBudgetStatuses(
      { budgets: this.budgets.budgets, month: params.month, cutoff: daysAgo(lagDays ?? DEFAULT_LAG_DAYS) },
      async (dateRange, filters) => {
        const { days } = await readDailyCosts({ dateRange, filters, groupBy: asDimensionId('service'), granularity: 'daily', origin: params.origin });
        return days.filter(d => d.date >= dateRange.start && d.date <= dateRange.end);
      },
    );
  }
  /** What plugins.yaml holds: what `getPlugins` reads against this API's
   *  config, and what `setPluginEnabled` changes. A test seeds it. */
  pluginChoices: PluginChoices = {};
  /** The plugin manifest the statuses are worked out from. A test seeds one
   *  where a plugin needs another, which none does in the real manifest. */
  pluginRegistry: PluginRegistry = PLUGINS;
  private async pluginCapabilities(): Promise<WorkspaceCapabilities> {
    return workspaceCapabilities((await this.getConfig()).providers.map(p => p.type));
  }
  async getPlugins(): Promise<PluginStatuses> {
    return resolvePluginStatuses(this.pluginChoices, await this.pluginCapabilities(), this.pluginRegistry);
  }
  /** Refuses what the main process refuses: a plugin the source can't serve,
   *  and one that is always on. The message carries the prefix Electron puts
   *  on a main-process rejection, as the renderer receives it. */
  async setPluginEnabled(id: PluginId, on: boolean): Promise<PluginStatuses> {
    const capabilities = await this.pluginCapabilities();
    const refusal = pluginSwitchRefusal(id, on, capabilities);
    if (refusal !== null) throw new Error(`Error invoking remote method 'plugins:set': ConfigValidationError: ${refusal}`);
    this.pluginChoices = withPluginChoice(this.pluginChoices, id, on, this.pluginRegistry);
    return resolvePluginStatuses(this.pluginChoices, capabilities, this.pluginRegistry);
  }
  /** The period of every preview requested, oldest first. */
  readonly costScopePreviewRanges: CostScopePreviewRange[] = [];
  /** Refuses what the main process's preview refuses, as `saveCostScope`. */
  previewCostScope(config: CostScopeConfig, range: CostScopePreviewRange): Promise<CostScopePreviewResult> {
    this.costScopePreviewRanges.push(range);
    return Promise.resolve().then(() => validateCostScope(config, undefined, { preview: true })).then(() => ({
      windowDays: daysBetween(range.start, range.end),
      startDate: range.start,
      endDate: range.end,
      perRule: config.rules.filter(r => r.enabled).map(r => ({ ruleId: r.id, excludedCost: 0, excludedRows: 0 })),
      combined: { excludedCost: 0, excludedRows: 0 },
      unscopedTotalCost: 0,
      scopedTotalCost: 0,
      dailyTotals: [],
      sampleRows: [],
      sampleTotalRowCount: 0,
      tagColumns: [],
    }));
  }
  revealCostScopeFolder(): Promise<void> { return Promise.resolve(); }
  queryExplorerOverview(): Promise<ExplorerOverviewResult> {
    const today = new Date();
    const end = today.toISOString().slice(0, 10);
    const start = new Date(today.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
    const dailyTotals = Array.from({ length: 30 }, (_, i) => {
      const d = new Date(today.getTime() - (29 - i) * 86_400_000);
      return {
        date: d.toISOString().slice(0, 10),
        cost: 3_500 + Math.sin(i / 3) * 400 + Math.random() * 300,
        rows: 1_800 + Math.floor(Math.random() * 400),
      };
    });
    return Promise.resolve({
      windowDays: 30,
      startDate: start,
      endDate: end,
      dailyTotals,
      totalRows: 54_012,
      totalCost: dailyTotals.reduce((s, d) => s + d.cost, 0),
      tagColumns: [
        { id: 'tag_team', label: 'Team' },
        { id: 'tag_env', label: 'Environment' },
      ],
    });
  }
  queryExplorerRows(): Promise<ExplorerRowsResult> {
    const today = new Date();
    const end = today.toISOString().slice(0, 10);
    const start = new Date(today.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
    const mockRows = [
      { date: end, hour: '', accountId: '111', accountName: 'prod-main', region: 'eu-central-1', service: 'Amazon EC2', serviceCategory: 'Compute', chargeCategory: 'Usage', operation: 'RunInstances', skuMeter: 'EUC1-BoxUsage:t3.medium', description: '$0.0464 per On Demand Linux t3.medium Instance Hour', resourceId: 'i-0abc', usageAmount: 24, cost: 1_180.5, listCost: 1_200, tags: { tag_team: 'platform', tag_env: 'prod' } },
      { date: end, hour: '', accountId: '222', accountName: 'staging', region: 'us-east-1', service: 'Amazon RDS', serviceCategory: 'Databases', chargeCategory: 'Usage', operation: 'CreateDBInstance', skuMeter: 'RDS:db.t4g.micro', description: 'Aurora MySQL db.t4g.micro', resourceId: 'arn:rds:...', usageAmount: 12, cost: 420, listCost: 500, tags: { tag_team: 'data', tag_env: 'staging' } },
      { date: start, hour: '', accountId: '111', accountName: 'prod-main', region: 'eu-central-1', service: 'Amazon S3', serviceCategory: 'Storage', chargeCategory: 'Usage', operation: 'PutObject', skuMeter: 'EUC1-Requests-Tier1', description: 'PUT requests', resourceId: 'arn:s3:::...', usageAmount: 12_000, cost: 3.6, listCost: 3.6, tags: { tag_team: 'platform', tag_env: 'prod' } },
    ];
    return Promise.resolve({
      sampleRows: mockRows,
      tagColumns: [
        { id: 'tag_team', label: 'Team' },
        { id: 'tag_env', label: 'Environment' },
      ],
    });
  }
  queryAggregatedTable(): Promise<import('@costgoblin/core/browser').AggregatedTableResult> {
    return Promise.resolve({
      rows: [
        { values: { service: 'Amazon EC2', region: 'eu-central-1' }, cost: 1_180.5, listCost: 1_200, usageAmount: 24, rowCount: 500 },
        { values: { service: 'Amazon RDS', region: 'us-east-1' }, cost: 420, listCost: 500, usageAmount: 12, rowCount: 200 },
      ],
      totalRows: 2,
      tagColumns: [{ id: 'tag_team', label: 'Team' }, { id: 'tag_env', label: 'Environment' }],
    });
  }
  /** Every group count asked for, as asked. */
  readonly groupCountRequests: import('@costgoblin/core/browser').AggregatedGroupCountParams[] = [];
  countAggregatedGroups(params: import('@costgoblin/core/browser').AggregatedGroupCountParams): Promise<number> {
    this.groupCountRequests.push(params);
    return Promise.resolve(2);
  }
  getExplorerFilterValues(): Promise<ExplorerFilterValue[]> {
    return Promise.resolve([
      { value: 'Amazon EC2', label: 'Amazon EC2', cost: 18_000, rows: 8_400 },
      { value: 'Amazon RDS', label: 'Amazon RDS', cost: 9_500, rows: 3_200 },
      { value: 'Amazon S3', label: 'Amazon S3', cost: 6_200, rows: 12_800 },
      { value: 'AWS Lambda', label: 'AWS Lambda', cost: 4_100, rows: 1_200 },
    ]);
  }
  /** Every preferences update this mock has been asked to persist, in order.
   *  Lets a test assert the payload SHAPE — most importantly that a view
   *  which doesn't own column visibility omits `hiddenColumns`/`columnOrder`
   *  rather than echoing them back (the clobber this contract prevents). */
  readonly savedExplorerPreferences: ExplorerPreferencesUpdate[] = [];
  // Mirrors the desktop handler's first-run contract: no prefs file on disk
  // means the default hidden set, not "show everything".
  getExplorerPreferences(): Promise<ExplorerPreferences> {
    return Promise.resolve({ hiddenColumns: [...DEFAULT_EXPLORER_HIDDEN_COLUMNS], columnOrder: [] });
  }
  // Declares the parameter (rather than taking none) so this mock actually
  // type-checks against the CostApi signature — a no-arg method structurally
  // satisfies any signature, which would silently hide a boundary change.
  saveExplorerPreferences(prefs: ExplorerPreferencesUpdate): Promise<void> {
    this.savedExplorerPreferences.push(prefs);
    return Promise.resolve();
  }
  getAliasSuggestions(tagName: string): Promise<AliasSuggestion[]> {
    const suggestions: Record<string, AliasSuggestion[]> = {
      'team': [
        { canonical: 'platform', aliases: ['Platform', 'platform-eng', 'plt'] },
        { canonical: 'data', aliases: ['Data', 'data-eng', 'data-platform'] },
      ],
      'env': [
        { canonical: 'prod', aliases: ['production', 'prd', 'PROD'] },
        { canonical: 'staging', aliases: ['stage', 'stg'] },
      ],
    };
    return Promise.resolve(suggestions[tagName] ?? []);
  }
  dismissSuggestion(): Promise<void> { return Promise.resolve(); }
  acceptSuggestion(): Promise<void> { return Promise.resolve(); }
  cancelPendingQueries(): Promise<void> { return Promise.resolve(); }
  clearAllCaches(): Promise<void> { return Promise.resolve(); }
  getPerformanceInfo(): Promise<PerformanceInfo> { return Promise.resolve({ defaultMemoryGB: 4, defaultThreads: 8, defaultRollupConcurrency: 2, totalMemoryGB: 16, maxThreads: 8, maxRollupConcurrency: 8, minMemoryGB: 1, maxMemoryGB: 4, current: { memoryLimitGB: null, threads: null, rollupConcurrency: null } }); }
  setPerformanceSettings(): Promise<void> { return Promise.resolve(); }
  awaitMaterializedBase(): Promise<boolean> { return Promise.resolve(true); }
  // --- What changed digest ---
  // A digest whose numbers follow from the period asked for, so a test that
  // steps through periods sees each one change.
  private digestStatus: DigestStatus = { notificationsEnabled: true, unseen: 0 };
  private readonly digestListeners = new Set<(event: DigestEvent) => void>();
  /** Every digest asked for, oldest first. */
  readonly digestRequests: DigestParams[] = [];
  /** Every notification choice saved, oldest first. */
  readonly digestNotificationChoices: boolean[] = [];
  /** How many times the page reported its findings seen. */
  digestSeenCalls = 0;
  getDigest(params: DigestParams): Promise<DigestResult> {
    this.digestRequests.push(params);
    return Promise.resolve(mockDigest(params));
  }
  getDigestStatus(): Promise<DigestStatus> { return Promise.resolve(this.digestStatus); }
  setDigestNotifications(enabled: boolean): Promise<DigestStatus> {
    this.digestNotificationChoices.push(enabled);
    return Promise.resolve(this.setDigestStatus({ ...this.digestStatus, notificationsEnabled: enabled }));
  }
  markDigestSeen(): Promise<DigestStatus> {
    this.digestSeenCalls += 1;
    return Promise.resolve(this.setDigestStatus({ ...this.digestStatus, unseen: 0 }));
  }
  subscribeDigest(listener: (event: DigestEvent) => void): () => void {
    this.digestListeners.add(listener);
    return () => { this.digestListeners.delete(listener); };
  }
  /** Push an event as the main process would (a scan's status, a clicked
   *  notification). */
  emitDigestEvent(event: DigestEvent): void {
    if (event.type === 'status') this.digestStatus = event.status;
    for (const listener of this.digestListeners) listener(event);
  }
  private setDigestStatus(status: DigestStatus): DigestStatus {
    this.emitDigestEvent({ type: 'status', status });
    return status;
  }
  // Stateful and OFF by default, like the real opt-in.
  private mcpRunning = false;
  getMcpServerRunning(): Promise<boolean> { return Promise.resolve(this.mcpRunning); }
  setMcpServerRunning(enabled: boolean): Promise<void> {
    this.mcpRunning = enabled;
    return Promise.resolve();
  }
  getMcpToken(): Promise<string> { return Promise.resolve('mock-token-abc123'); }
  regenerateMcpToken(): Promise<string> { return Promise.resolve('mock-token-regenerated'); }
  listBaselines(): Promise<BaselinesListResult> {
    return Promise.resolve({
      items: [], totalPotentialMonthly: asDollars(0), totalRealizedMonthly: asDollars(0), total: 0,
      counts: { all: 0, open: 0, 'new': 0, tracking: 0, acting: 0, resolved: 0, dismissed: 0, ignored: 0 },
    });
  }
  getBaseline(): Promise<BaselineDetail | null> { return Promise.resolve(null); }
  createBaseline(input: BaselineCreateInput): Promise<BaselineRecord> {
    return Promise.resolve({
      spec: { id: 'mock', source: 'manual', scope: input.scope, basis: { costMetric: 'effective', rules: [] }, basisSnapshotAt: '', createdAt: '', updatedAt: '' },
      stats: null,
      current: null,
      savings: { potentialDaily: asDollars(0), realizedDaily: asDollars(0), potentialMonthly: asDollars(0), realizedMonthly: asDollars(0) },
      status: 'insufficient-data',
      triageStatus: 'new',
      effectiveLower: asDollars(0),
      effectiveUpper: asDollars(0),
      currentDaily: asDollars(0),
      potentialDaily: asDollars(0),
      realizedDaily: asDollars(0),
      bestAchieved: null,
      scopeLabel: 'mock',
      triage: { notes: [] },
    });
  }
  updateBaseline(): Promise<BaselineRecord | null> { return Promise.resolve(null); }
  deleteBaseline(): Promise<void> { return Promise.resolve(); }
  recomputeBaselines(): Promise<void> { return Promise.resolve(); }
  getBaselineSnapshots(): Promise<readonly BaselineSnapshot[]> { return Promise.resolve([]); }
  getBaselineDrift(): Promise<readonly BaselineDriftRow[]> { return Promise.resolve([]); }
  getBaselinesConfig(): Promise<BaselinesConfigState> {
    return Promise.resolve({ config: this.mockBaselinesConfig(), isCustom: false });
  }
  setBaselinesConfig(config: BaselinesDiscoveryConfig): Promise<BaselinesConfigState> {
    return Promise.resolve({ config, isCustom: true });
  }
  resetBaselinesConfig(): Promise<BaselinesConfigState> {
    return Promise.resolve({ config: this.mockBaselinesConfig(), isCustom: false });
  }
  private mockBaselinesConfig(): BaselinesDiscoveryConfig {
    return { lookbackDays: 365, windowDays: 30, lowerPct: 10, upperPct: 90, minMonthlyCost: asDollars(100), minSavings: asDollars(0), reopenPct: 15, grainDimensions: [] };
  }
  getTelemetryPreferences(): Promise<TelemetryPreferences> { return Promise.resolve({ errorReports: false, nativeCrashReports: false, performance: false, analytics: false }); }
  setTelemetryPreferences(): Promise<void> { return Promise.resolve(); }
  getTelemetryStatus(): Promise<TelemetryStatus> { return Promise.resolve({ dsnConfigured: false, active: false, preferences: { errorReports: false, nativeCrashReports: false, performance: false, analytics: false }, armed: { errorReports: false, nativeCrashReports: false, performance: false, analytics: false }, tracesSampleRate: 0 }); }
  getTelemetryOutbox(): Promise<readonly TelemetryOutboxEntry[]> { return Promise.resolve([]); }
  exportConfigBundle(): Promise<ExportConfigBundleResult> {
    return Promise.resolve({ status: 'saved', path: '/mock/costgoblin-config-2026-06-11.yaml' });
  }
  previewConfigBundleFile(): Promise<PreviewConfigBundleResult> {
    return Promise.resolve({ status: 'ok', content: 'kind: costgoblin-config-bundle', summary: MOCK_BUNDLE_SUMMARY });
  }
  // Property-style so the declared type keeps the params (see
  // checkConfigBeacon below).
  fetchConfigBundleFromS3: (params: { profile: string; location: string }) => Promise<PreviewConfigBundleResult> =
    () => Promise.resolve({ status: 'ok', content: 'kind: costgoblin-config-bundle', summary: MOCK_BUNDLE_SUMMARY });
  applyConfigBundle(): Promise<ApplyConfigBundleResult> {
    return Promise.resolve({ status: 'applied', sections: ['config', 'dimensions', 'orgTree', 'costScope', 'views'], backupDir: null });
  }
  // Property-style so the declared type keeps the params (see
  // checkConfigBeacon below).
  publishConfigBundle: (params?: { location?: string | undefined; profile?: string | undefined }) => Promise<PublishConfigBundleResult> =
    (params) => Promise.resolve({ status: 'published', location: params?.location ?? 's3://my-cur-bucket/costgoblin/org-config.yaml' });
  // Property-style so the declared type keeps the params even though this
  // default implementation ignores them — tests override with param-aware
  // functions.
  checkConfigBeacon: (params: CheckConfigBeaconParams) => Promise<CheckConfigBeaconResult> =
    () => Promise.resolve({ status: 'none' });
  getDataSharingStatus(): Promise<DataSharingStatus> {
    return Promise.resolve({ enabled: false, sharingKey: null, label: 'Mock · CostGoblin', port: null, hosts: [], fingerprint: 'ABCD-EF01-2345-6789', lastServedAt: null, filesServed: 0, lastPeer: null, bytesServed: 0, connectedClients: 0, bytesPerSecond: 0, autoStopsAt: null });
  }
  enableDataSharing(): Promise<DataSharingResult> {
    return Promise.resolve({ status: 'ok', sharing: { enabled: true, sharingKey: 'CGSHARE1-mock-sharing-key', label: 'Mock · CostGoblin', port: 53178, hosts: [MOCK_PEER_HOST], fingerprint: 'ABCD-EF01-2345-6789', lastServedAt: null, filesServed: 0, lastPeer: null, bytesServed: 0, connectedClients: 0, bytesPerSecond: 0, autoStopsAt: mockAutoStopsAt() } });
  }
  disableDataSharing(): Promise<DataSharingResult> {
    return Promise.resolve({ status: 'ok', sharing: { enabled: false, sharingKey: null, label: 'Mock · CostGoblin', port: null, hosts: [], fingerprint: 'ABCD-EF01-2345-6789', lastServedAt: null, filesServed: 0, lastPeer: null, bytesServed: 0, connectedClients: 0, bytesPerSecond: 0, autoStopsAt: null } });
  }
  rotateDataSharingKey(): Promise<DataSharingResult> {
    return Promise.resolve({ status: 'ok', sharing: { enabled: true, sharingKey: 'CGSHARE1-rotated-key', label: 'Mock · CostGoblin', port: 53178, hosts: [MOCK_PEER_HOST], fingerprint: 'ABCD-EF01-2345-6789', lastServedAt: null, filesServed: 0, lastPeer: null, bytesServed: 0, connectedClients: 0, bytesPerSecond: 0, autoStopsAt: mockAutoStopsAt() } });
  }
  getSharedPullProgress(): Promise<SharedPullProgress> {
    return Promise.resolve({ active: false, phase: 'idle', filesDone: 0, filesTotal: 0, currentPeriod: null, bytesDone: 0, bytesTotal: 0, error: null });
  }
  // Property-style so the declared type keeps the params (see checkConfigBeacon).
  previewSharedSource: (key: string) => Promise<PreviewSharedSourceResult> =
    () => Promise.resolve({ status: 'ok', preview: MOCK_SHARED_SOURCE_PREVIEW });
  previewStoredSource(): Promise<PreviewSharedSourceResult> {
    return Promise.resolve({ status: 'ok', preview: MOCK_SHARED_SOURCE_PREVIEW });
  }
  addSharedSource: (key: string, selection?: SharedPullSelection) => Promise<PullSharedSourceResult> =
    () => Promise.resolve({ status: 'ok', source: MOCK_SHARED_SOURCE, filesDownloaded: 3 });
  getSharedSource(): Promise<SharedSourceInfo | null> {
    return Promise.resolve(null);
  }
  refreshSharedSource: (selection?: SharedPullSelection) => Promise<PullSharedSourceResult> =
    () => Promise.resolve({ status: 'ok', source: MOCK_SHARED_SOURCE, filesDownloaded: 0 });
  removeSharedSource(): Promise<void> {
    return Promise.resolve();
  }
  getWorkspaces(): Promise<WorkspacesInfo> {
    return Promise.resolve(MOCK_WORKSPACES_INFO);
  }
  // Property-style so the declared type keeps the params (see checkConfigBeacon).
  createWorkspace: (name: string, source: CreateWorkspaceSource, switchTo: boolean) => Promise<WorkspacesInfo> =
    () => Promise.resolve(MOCK_WORKSPACES_INFO);
  renameWorkspace: (from: string, to: string) => Promise<WorkspacesInfo> =
    () => Promise.resolve(MOCK_WORKSPACES_INFO);
  deleteWorkspace: (name: string) => Promise<WorkspacesInfo> =
    () => Promise.resolve(MOCK_WORKSPACES_INFO);
  switchWorkspace: (name: string) => Promise<void> =
    () => Promise.resolve();
  completeSetup: (workspaceName: string | null) => Promise<void> =
    () => Promise.resolve();
}

export const MOCK_SHARED_SOURCE: SharedSourceInfo = {
  label: 'Etienne · CostGoblin',
  fingerprint: 'ABCD-EF01-2345-6789',
  host: MOCK_PEER_HOST,
  port: 53178,
  lastPulledAt: '2026-06-21T09:00:00.000Z',
  periods: ['2026-05', '2026-06'],
};

export const MOCK_SHARED_SOURCE_PREVIEW: SharedSourcePreview = {
  label: 'Etienne · CostGoblin',
  fingerprint: 'ABCD-EF01-2345-6789',
  hasConfig: true,
  configSummary: null,
  enrichment: { accounts: 12, regions: 30 },
  tiers: [
    { tier: 'daily', periods: ['2026-04', '2026-05', '2026-06'], fileCount: 6, bytes: 24_000_000 },
    { tier: 'hourly', periods: ['2026-05', '2026-06'], fileCount: 4, bytes: 80_000_000 },
    { tier: 'cost-optimization', periods: ['2026-06'], fileCount: 1, bytes: 1_200_000 },
  ],
};

export const MOCK_BUNDLE_SUMMARY: ConfigBundleSummary = {
  schemaVersion: 1,
  appVersion: '0.2.0',
  exportedAt: '2026-06-01T09:00:00.000Z',
  fingerprint: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  fingerprintValid: true,
  sections: ['config', 'dimensions', 'orgTree', 'costScope', 'views'],
  providers: [{ name: 'aws-main', dailyBucket: 's3://my-cur-bucket/daily/' }],
  builtInDimensionCount: 7,
  tagDimensionCount: 3,
  orgTreeNodeCount: 12,
  exclusionRuleCount: 6,
  viewCount: 2,
  baselineCount: 0,
};

const MOCK_VIEWS_CONFIG: ViewsConfig = {
  views: [
    {
      id: 'overview',
      name: 'Cost Overview',
      builtIn: true,
      rows: [
        {
          widgets: [
            { id: 'm-summary', type: 'summary', size: 'small', metric: 'total' },
            { id: 'm-hist', type: 'stackedBar', size: 'large', groupBy: asDimensionId('service') },
          ],
        },
        {
          widgets: [
            { id: 'm-pie-account', type: 'pie', size: 'medium', groupBy: asDimensionId('account') },
            { id: 'm-pie-region', type: 'pie', size: 'medium', groupBy: asDimensionId('region') },
            { id: 'm-pie-service', type: 'pie', size: 'medium', groupBy: asDimensionId('service') },
          ],
        },
      ],
    },
  ],
};
