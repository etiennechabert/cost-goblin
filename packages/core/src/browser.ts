export * from './types/index.js';
export type {
  TelemetryPreferences,
  TelemetryStatus,
  TelemetryEventKind,
  TelemetryOutboxEntry,
} from './telemetry/types.js';
export { TELEMETRY_DEFAULTS, isTelemetryEnabled } from './telemetry/types.js';
export * from './normalize/index.js';
export * from './models/index.js';
export { QUERY_CANCELLED_MESSAGE, isQueryCancelled } from './query/cancellation.js';
// The Trends view recomputes the change after netting its buckets, with the
// same definition the trend SQL reports it by. No Node imports.
export { trendPercentChange } from './query/trend-change.js';
// The burndown widget forecasts with the function main and the MCP server use.
// No Node imports.
export * from './forecast/index.js';
// The sign amounts are written with, the same in the views and in the MCP
// answers. No Node imports.
export { currencyAmountPrefix } from './query/billing-currency.js';
// The Budgets page reads a budget's standing and steps through months as main
// does, and validates a budget with the rules a save enforces. No Node imports.
export { budgetStanding, monthRange, shiftMonth } from './budgets/standing.js';
export { computeBudgetStatuses } from './budgets/status.js';
export { completeMonthsBefore, monthsHeldWhole, holdsSpend, roundUpBudget, suggestBudgets, suggestedBudgetName, SUGGESTION_HEADROOM, SUGGESTION_MONTHS, SUGGESTIONS_PER_DIMENSION } from './budgets/suggest.js';
export type { BudgetSuggestion, ValueMonthCost } from './budgets/suggest.js';
export { MAX_BUDGETS, MAX_BUDGET_NAME_LENGTH, validateBudgets } from './config/budgets-validator.js';
export { buildDuckDbSandboxStatements, isDuckDbSandboxOptions } from './query/duckdb-sandbox.js';
export type { DuckDbSandboxOptions } from './query/duckdb-sandbox.js';
export { validateViews } from './config/views-validator.js';
export { widgetToYaml, viewToYaml, viewsConfigToYaml } from './config/views-serialize.js';
// The widgets and the views editor show a ranked widget's default Top N, which
// its spec definition gives, and the UI half of the widget registry covers
// every type the core half has. No Node imports.
export { DEFAULT_TOP_N, WIDGET_TYPES, widgetPlugin } from './dashboards/widget-specs.js';
// The app shell decides which pages, widgets and MCP tools a workspace's
// sources can serve, with the requirements each feature declares. No Node
// imports.
export { SOURCE_CAPABILITIES, partlyMetRequirement, unmetRequirement, workspaceCapabilities } from './sources/capabilities.js';
export type { Capability, Requirement, WorkspaceCapabilities } from './sources/capabilities.js';
// The UI half of each provider type takes that type's config.
export type { ProviderConfigOf } from './sources/definition.js';
export { AWS_ONLY_COMMITMENTS_NOTE, COMMITMENTS_REQUIREMENT, GCP_COMMITMENTS_NOTE } from './commitments/requirement.js';
export { SAVINGS_REQUIREMENT } from './savings/requirement.js';
// The Settings tab lists the plugins, and the shell shows only those on. No
// Node imports.
export * from './plugins/index.js';
export { ConfigValidationError } from './config/validator.js';
export { FOCUS_FOLDER_PATH_RULE, isFocusFolderPath } from './config/focus-folder-path.js';
export { workspaceSource } from './config/workspace-source.js';
export type { WorkspaceSource } from './config/workspace-source.js';
// The wizard seeds its per-tier retention pickers from the same defaults the
// writer and prune paths use. Pure leaf module (type-only import).
export { DEFAULT_RETENTION_DAYS } from './sync/retention.js';
export { EXPORTS_STACK_LAYOUT, exportsStackPath, isValidS3BucketName } from './aws-setup/exports-stack.js';
export type { ExportsStackDefaults } from './aws-setup/exports-stack.js';
export { backfillCase, backfillCaseText } from './aws-setup/backfill.js';
export { exportsStackQuickCreateUrl } from './aws-setup/hosting.js';
export type { BackfillCaseResult, BackfillTier } from './aws-setup/backfill.js';
// Data & Sync opens the GCP wizard on a tier inside the provider's own bucket.
// Leaf module with no imports.
export { splitGcsLocation } from './sync/gcs-bucket-name.js';
// The editor validates strip patterns against the same caps the save handler
// enforces. Pure leaf module: the bounded executor that RUNS the patterns
// (normalize/strip-bounded.ts, node:vm) must never be exported from here.
export { MAX_NAME_STRIP_PATTERNS, MAX_NAME_STRIP_PATTERN_LENGTH, nameStripPatternViolations } from './config/strip-pattern-limits.js';
export {
  DEFAULT_SHORT_DESCRIPTION_LENGTH,
  MAX_SHORT_DESCRIPTION_LENGTH,
  MIN_SHORT_DESCRIPTION_LENGTH,
  SHORT_DESCRIPTION_COLUMN,
  parseShortDescriptionLength,
  shortDescriptionLength,
} from './config/short-description-length.js';
export { GCLOUD_ADC_LOGIN_COMMAND, GCLOUD_CLI_LOGIN_COMMAND } from './config/credential-commands.js';
// The wizard checks the optional reader field with the validator's own rule.
export { DEFAULT_READER_ACCOUNT_ID, SERVICE_ACCOUNT_EMAIL_RULE, isServiceAccountEmail, resolveReaderInput } from './config/service-account.js';
export type { ReaderInput } from './config/service-account.js';
// The wizard renders a GCS listing's classification and enforces the same
// tier-overlap rule the config validator applies at load time. Imported from
// the leaf module rather than the sync barrel, which pulls in node built-ins
// the renderer bundle must not see.
export type { GcsFolderKind, GcsTier } from './sync/gcs-export-layout.js';
export { gcsTiersOverlap } from './sync/gcs-export-layout.js';
// The wizard classifies GCP errors to decide whether to offer an inline
// sign-in. Same leaf-module reasoning: never re-export this from
// `gcs-client.ts`, which imports node:fs and the Cloud Storage SDK.
export { isGcpBucketListDeniedMessage, isGcpCredentialError, isGcpImpersonationError, isGcpNetworkError } from './sync/gcp-credential-errors.js';
export { GCP_PROJECT_ID_RULES, isValidGcpProjectId } from './config/gcp-project-id.js';
export { isDiscoverableBeaconLocation, splitS3Location, suggestedConfigBeaconLocation } from './config/sharing-location.js';
export { DEFAULT_COST_SCOPE, DEFAULT_MARKETPLACE_ATTRIBUTION, BUILTIN_EXCLUSION_RULES } from './config/cost-scope-seed.js';
// The UI's mock API refuses what the main process's save and preview refuse.
export { validateCostScope } from './config/cost-scope-validator.js';
export {
  DEFAULT_WORKSPACE_NAME,
  RESERVED_WORKSPACE_NAMES,
  WORKSPACE_NAME_PATTERN,
  WorkspaceNameError,
  isValidWorkspaceName,
  parseWorkspaceName,
} from './config/workspace-name.js';
export {
  PROVIDER_NAME_PATTERN,
  RESERVED_PROVIDER_NAMES,
  ProviderNameError,
  isValidProviderName,
  parseProviderName,
} from './config/provider-name.js';
export type {
  RollupGrainEstimate,
  RollupDimEstimate,
  RollupCurrentStats,
  RollupRawStats,
  RollupSizeBand,
  RollupRebuildBand,
} from './rollup/estimator.js';
export { computeRollupEstimate, emptyRollupEstimate, classifySizeBand } from './rollup/estimator.js';
export { runRateSeries } from './baseline/window.js';
// The Savings view recounts COH recommendations when the user hides an action
// type or picks a commitment term. Leaf modules with no Node imports.
export { countSavings } from './savings/count.js';
export type { SavingsCount, SavingsGroup } from './savings/count.js';
export {
  COMMITMENT_PAYMENT_LABELS,
  COMMITMENT_PAYMENT_OPTIONS,
  COMMITMENT_TERM_LABELS,
  COMMITMENT_TERMS,
  HIGHEST_SAVINGS,
  commitmentOptionLabel,
  parseCommitmentPaymentOption,
  parseCommitmentTerm,
  preferredCommitmentLabel,
} from './savings/labels.js';
export { SAVINGS_PREFERENCES_DEFAULTS } from './savings/preferences.js';
// The Commitments view derives its rates from the totals a query returns.
// Leaf module (type-only imports beyond the brands).
export { EMPTY_COMMITMENT_TOTALS, commitmentMetrics } from './commitments/metrics.js';
export type { CommitmentMetrics } from './commitments/metrics.js';
export { SAVINGS_PLAN_KINDS } from './commitments/plan-kinds.js';
export { UNUSED_COST_FLOOR } from './types/commitments.js';
export type { SavingsPlanKindSpec } from './commitments/plan-kinds.js';
// Weekly and Monthly modes: pure UTC whole-period math (ISO weeks, calendar
// months). Leaf module with no imports beyond types.
export {
  capToNewestDay,
  countPeriods,
  formatPeriodLabel,
  isPeriodGranularity,
  lastNPeriodsRange,
  periodEnd,
  periodStart,
  periodStartsInRange,
  previousPeriodRange,
  shiftPeriodStart,
  widenToPeriods,
} from './query/periods.js';
export type { PeriodGranularity } from './query/periods.js';
// The What changed view gates on the months its digest reads: the scan's and
// the strip's, as the main process works them out. Leaf module: period math
// only.
export { digestWindow } from './digest/window.js';
