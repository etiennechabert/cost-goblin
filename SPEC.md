# CostGoblin — Product Specification v1

> Cloud cost visibility that runs on your machine. No servers, no SaaS fees, no sending your billing data to a third party.
>
> **For development instructions, see `CLAUDE.md`.** This document defines WHAT to build. CLAUDE.md defines HOW to work.

## Vision

CostGoblin is a desktop application that gives engineering and finance teams full visibility into their cloud spending. It syncs billing data locally, queries it with DuckDB, and renders an analytical UI — all on the user's laptop. No infrastructure to run, no accounts to create, no third-party dependencies.

Named after the mythical creatures who guard treasure vaults and account for every coin — CostGoblin knows every dollar in yours.

### Business Model (Future)

- **Free**: Desktop app. Full cost exploration, local data, runs on your machine.
- **Paid** (deferred): Cloud platform. Always-on anomaly detection, collaborative triage, scheduled reports, AI insights, shared dashboards. Requires server infrastructure — that's what the user pays for. (The desktop app detects unusual spend locally, after each sync: the What Changed Digest.)

This spec covers the **free desktop app** only. The architecture is designed so the core logic can be shared with a future web backend.

### Feature Tiering

This document tags every feature with one of:

- **MVP** — built, shipping today. Behavior must match this spec.
- **v1** — committed for the next milestone. Design is set, code is partial or planned.
- **Maybe Later** — designed for, not built. Documented so future work doesn't paint into a corner. May be deferred indefinitely.

When a feature changes tier (MVP → done means it stays MVP; v1 → MVP when shipped; Maybe Later → v1 when prioritized), update this spec in the same change.

---

## Architecture

### Tech Stack

| Layer | Technology | Purpose |
|-------|-----------|---------|
| Desktop shell | Electron | Cross-platform desktop app (macOS + Windows) |
| Frontend | React 19 + TypeScript | Shared UI components |
| Core library | TypeScript (npm package) | DuckDB queries, S3 sync, cost logic, config |
| Query engine | DuckDB (Node.js bindings) | Analytical queries over local Parquet files |
| Local config | YAML files | Organization-shared configuration (versionable in git) |
| Local preferences | JSON file | Per-user UI state (theme, last view, hidden columns) |
| App state | JSON files | Sync manifest, telemetry outbox |
| Data format | Apache Parquet | Cloud billing data stored locally |
| AWS | `@aws-sdk/client-s3`, `@aws-sdk/client-organizations` | S3 access + AWS Organizations sync |

### Monorepo Structure

```
costgoblin/
  data/                  # .gitignore'd — real data for development only
    .gitkeep
    .gitignore
    raw/                 # real Parquet files (NEVER committed)
  packages/
    core/                # @costgoblin/core — pure TypeScript, no framework dependency
      src/
        query/           # DuckDB query builder + execution + LRU cache
        sync/            # S3 sync engine + repartitioning
        config/          # YAML config loader + validator
        normalize/       # Tag normalization + alias resolution (query-time)
        models/          # Org tree traversal, cost math
        types/           # Shared TypeScript types, branded types
        logger/          # Structured logger
        __fixtures__/    # Synthetic Parquet + config + generator
        __tests__/       # Core logic tests
    desktop/             # Electron shell — imports @costgoblin/core
      src/
        main/            # Electron main process: IPC handlers, DuckDB, S3 sync, AWS Org client, auto-sync
        preload/         # IPC bridge (contextBridge.exposeInMainWorld)
        renderer/        # React app entry point
    ui/                  # @costgoblin/ui — shared React components
      src/
        views/           # Full page views
        components/      # Reusable chart, table, filter, modal components
        hooks/           # Data fetching hooks against CostApi interface
        api/             # CostApi interface re-export + provider
        lib/             # Palette, utils, dimension helpers
        __fixtures__/    # MockCostApi + fixture data
        __tests__/       # Component tests
    mcp/                 # @costgoblin/mcp — the opt-in local MCP server and its tools
    plugins/             # @costgoblin/plugins — one folder per plugin, holding all its layers
      src/
        tags/            # api.ts, core/, ui/, main/, mcp/
        trends/          # api.ts, core/, ui/, main/, mcp/
        findings/        # api.ts, ui/, main/, mcp/
        digest/          # api.ts, ui/, main/
        baselines/       # api.ts, ui/, main/, mcp/
        explorer/        # api.ts, ui/, main/, mcp/
        commitments/     # api.ts, ui/, main/
        ai-assistant/    # api.ts, ui/, mcp/ (the server and its toggle stay in desktop)
        dashboards/      # api.ts, ui/, main/ (widget specs stay in core, the widget contract in ui; holds the burndown widget)
        budgets/         # api.ts, ui/, main/, mcp/ (uses Dashboards' burndown widget and the app's forecast)
    web-backend/         # (Maybe Later) Express/Fastify server — imports @costgoblin/core
```

### Data Access Layer

The frontend codes against an abstract `CostApi` interface. The desktop app implements it via Electron IPC. A future web mode would implement it via HTTP.

`CostApi` is assembled from one slice per plugin, in the plugin's own `api.ts` (`BudgetsApi`, `DigestApi`, `TagsApi`, …), and one per feature of the app itself (`QueryApi`, `SyncApi`, …) in `packages/core/src/api/`. Each slice file also holds the plugin's channel map: the IPC channel and argument count of every method, from which the preload builds the bridge. The sketch below lists the main methods.

```typescript
interface CostApi {
  // Cost queries
  queryCosts(params: CostQueryParams): Promise<CostResult>;
  queryDailyCosts(params: DailyCostsParams): Promise<DailyCostsResult>;
  queryForecast(params: ForecastParams): Promise<ForecastResult>;
  queryTrends(params: TrendQueryParams): Promise<TrendResult>;
  queryMissingTags(params: MissingTagsParams): Promise<MissingTagsResult>;
  querySavings(): Promise<SavingsResult>;
  queryEntityDetail(params: EntityDetailParams): Promise<EntityDetailResult>;
  getFilterValues(dimensionId, filters, dateRange?): Promise<{ value, label, count }[]>;

  // Sync
  getSyncStatus(syncId?): Promise<SyncStatus>;
  syncPeriods(files, syncId?): Promise<{ filesDownloaded; rowsProcessed }>;
  cancelSync(syncId?): Promise<void>;
  getDataInventory(tier?: DataTier): Promise<DataInventoryResult>;
  deleteLocalPeriod(period, tier?): Promise<void>;
  openDataFolder(): Promise<void>;

  // Auto-sync
  getAutoSyncEnabled(): Promise<boolean>;
  setAutoSyncEnabled(enabled): Promise<void>;
  getAutoSyncStatus(): Promise<AutoSyncStatus>;

  // AWS Organizations
  syncOrgAccounts(profile): Promise<OrgSyncResult>;
  getOrgSyncResult(): Promise<OrgSyncResult | null>;
  getOrgSyncProgress(): Promise<OrgSyncProgress | null>;
  getAccountMapping(): Promise<AccountMappingStatus>;

  // Config / dimensions
  getConfig(): Promise<CostGoblinConfig>;
  getDimensions(): Promise<Dimension[]>;
  getDimensionsConfig(): Promise<DimensionsConfig>;
  saveDimensionsConfig(config): Promise<void>;
  getOrgTree(): Promise<OrgNode[]>;
  discoverTagKeys(): Promise<{ tags: TagDiscoveryEntry[]; samplePeriod }>;

  // Setup
  getSetupStatus(): Promise<{ configured: boolean }>;
  testConnection(params): Promise<{ ok; error? }>;
  listAwsProfiles(): Promise<string[]>;
  listS3Buckets(profile): Promise<{ buckets; error? }>;
  browseS3(params): Promise<{ prefixes; isCurReport; detectedType; missingColumns }>;
  scaffoldConfig(): Promise<void>;
  writeConfig(config): Promise<void>;

  // Configuration sharing
  exportConfigBundle(): Promise<ExportConfigBundleResult>;
  previewConfigBundleFile(): Promise<PreviewConfigBundleResult>;
  applyConfigBundle(params: { content; profile }): Promise<ApplyConfigBundleResult>;
  publishConfigBundle(): Promise<PublishConfigBundleResult>;
  checkConfigBeacon(params: { profile; bucket }): Promise<CheckConfigBeaconResult>;

  // Savings preferences
  getSavingsPreferences(): Promise<SavingsPreferences>;
  saveSavingsPreferences(prefs): Promise<void>;
}

// Desktop implementation lives in the preload script via contextBridge.exposeInMainWorld.
// The renderer never sees ipcRenderer directly.
```

The interface is exported from `@costgoblin/core/browser`. The renderer accesses it through a React context (`useCostApi()`) — never through globals — so component tests can swap in `MockCostApi`.

### Worker Thread Architecture

DuckDB and S3 sync run outside the main thread so the main process stays responsive, and DuckDB runs outside the main process so a native failure in it ends a query, not the app.

```
Main Process
  ├── DuckDB Process          # All query execution (Electron utility process)
  ├── S3 Sync Worker Thread   # Download + repartition
  └── Window (Renderer)       # React UI
```

- **DuckDB process** owns the database exclusively. Queries arrive via structured-clone messages; results are serialized back to main. Connection pooling and prepared statement cache are internal to it. The main process supervises it: when it exits unexpectedly, the queries it was running fail with a clear error, a new process starts with the same settings, the rollup is re-warmed, and the window shows a notice. After 3 unexpected exits within 10 minutes it is no longer restarted, and the automatic rollup build is paused, until the user restarts it from that notice. The sandboxed MCP instance stays a worker thread of the main process.
- **Sync worker** runs S3 downloads and DuckDB repartitioning. Progress events stream back to main for UI updates. Cancellation propagates via `AbortController` signaling.
- Workers communicate via typed messages (`{ kind, id, ... }` discriminated unions). No `any` types cross the worker boundary.

### Electron Security

- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: false` — target is `true` (v1) but blocked on tooling: `electron-vite` emits an ESM (`.mjs`) preload, and Electron's sandboxed loader is CJS-only. Switching requires either replacing the preload build with esbuild (which gets clobbered every time `electron-vite dev` rebuilds) or upstream electron-vite support for CJS preload output. The two flags above already prevent the main attack vectors; sandboxing is defense-in-depth on top.
- Preload uses `contextBridge.exposeInMainWorld` to expose only the typed `CostApi`.
- Renderer has zero Node imports. No `localStorage`/`sessionStorage` for app data — see Configuration System.

---

## Data Pipeline

### Source: Cloud Billing Exports

The core schema is **FOCUS 1.2** (the FinOps Foundation's vendor-neutral
billing spec — to cloud billing what OTEL is to telemetry). The AWS source is
the **FOCUS 1.2 Data Export** (`FOCUS_1_2_AWS` table, GA Nov 2025), delivered
as Parquet to S3. Additional providers become *receivers* feeding the same
schema:

> **Upgrading from v0.6 (CUR 2.0 → FOCUS 1.2).** v0.7.0 replaced the CUR 2.0
> core schema with FOCUS 1.2 — a breaking change. Existing local CUR data can no
> longer be read, and a CUR 2.0 export no longer syncs. On first launch after
> upgrade the app detects pre-FOCUS local data (`cur-detection.ts`), and on the
> user's confirm clears it and restarts into the setup wizard so they can point
> at a FOCUS 1.2 Data Export. There is no in-place data migration: create a
> fresh FOCUS 1.2 export and re-sync.

| Provider | Export Format | Storage | Status |
|----------|-------------|---------|--------|
| AWS | FOCUS 1.2 Data Export (Parquet) | S3 | MVP |
| AWS | Cost Optimization Hub recommendations (Parquet) | S3 | MVP |
| GCP | BigQuery FOCUS 1.2 export → GCS (via `scripts/gcp-focus-exporter`) | GCS → Parquet | MVP (v0.7) |
| Azure | Cost Management FOCUS export, downloaded (Parquet/CSV) | A folder on this computer (`type: focus`) | MVP (v0.10); sync from Blob Storage: Maybe Later |
| Any FOCUS 1.2 vendor | FOCUS 1.2 files (Parquet, CSV, gzipped CSV) | A folder on this computer (`type: focus`) | MVP (v0.10) |

**One source per workspace.** A workspace reads one billing source. The
setup wizard refuses to add a second provider to a workspace that has one
(`upsertWizardProvider`), and Data & Sync's **Add Source** creates a new
workspace for the new source instead. The validator still accepts several
providers, so a workspace made before this rule loads, but nothing reads it:
the shell shows a "Recreate this workspace" screen in place of its dashboards
and analysis pages, Data & Sync shows the same notice, nothing is synced into
it (auto-sync, manual sync and prune refuse it), it gets no rollup, digest or
baselines, and a query, an MCP tool's included, fails with
`SeveralSourcesError`, whose message says how to recreate it. There is no
automatic split and no migration. Queries read the source alone (one SELECT,
no union of providers).

**The source (#516).** A workspace's source is a provider *instance* with a
validated `name` (same rules as workspace names, reserved:
`raw`/`rollup`/`meta`) that keys its on-disk tree
`{dataDir}/{providerName}/{raw,rollup,meta}`. Queries read the source's Parquet
globs, with an injected constant `provider` column. There is no Provider
dimension: with one source it would hold one value. What was saved on it
before it was retired (a budget or baseline filter, a cost-scope rule
condition) still reads the injected column, so it keeps its meaning. The *ingest contract*: a provider
adapter's only job is keeping its `raw/{tier}-{YYYY-MM}/` dirs populated with
valid FOCUS 1.2 Parquet carrying the required columns below. Everything above
`raw/` is provider-agnostic.

**Currency.** The app reads the source's `BillingCurrency` (one
distinct-value read per billing period, kept while its files stay the same)
and shows every amount in that currency, as billed, in the views and in the
MCP answers alike: a GCP workspace billed in EUR is in euros. Nothing is
converted. A source whose own files hold two currencies is *mixed*: a total
adds unlike amounts, so no sign is shown, and a header notice and the MCP
coverage banner say what it bills in.

A file with no `BillingCurrency` says nothing, and a workspace where none
names one keeps the dollar sign.

Savings recommendations are the exception: Cost Optimization Hub names its own
currency (`currency_code`), and the Savings view and the MCP savings tool write
their amounts in that one, not in the billing files' currency.

**A folder of FOCUS files (`type: focus`).** The generic receiver: the
provider's `sync.daily.bucket` is an absolute path to a folder on this
computer, and that folder is its whole remote. There is no credential, no
bucket and the daily tier only. The inventory walks the folder (any layout,
`.parquet` / `.csv` / `.csv.gz`), asks DuckDB which billing periods each file
holds (the UTC month of `BillingPeriodStart`, else of `ChargePeriodStart`;
cached per file by size and mtime in `meta/focus-index.json`) and lists them as
the periods of a bucket would be. A sync downloads nothing: it rewrites each
requested period from the folder into `raw/daily-YYYY-MM/` through the same
canonicalizer as GCP (`packages/core/src/sync/focus-canonicalize.ts`), which
types every FOCUS 1.2 column the way the query layer reads it (costs as
DOUBLE, naive-UTC timestamps, `Tags` as a VARCHAR map from a map, a
key/value list or JSON text). Missing sub-accounts fall back to the billing
account, and `x_ServiceCode` to `ServiceName`. The names the rows give their
sub-accounts are kept in `meta/account-names.json` and shown where no org
sync or account CSV names the account (an Azure subscription id is a GUID). A changed, added or removed
file marks its periods stale. Azure's export keeps one folder per run when it
is not set to overwrite, each run holding the whole month to date: only the
latest run of a date range is read. A folder's amounts stay as billed, like
every source's: one whose files hold two currencies is *mixed* (see the
currency rules above), and the wizard names a currency other than the dollar
before the folder is saved.

### Data schema: FOCUS 1.2 (AWS Data Export configuration)

When creating the export in the AWS Console (Billing and Cost Management →
Data Exports → Create export), use these settings:

| Setting | Value |
|---------|-------|
| Export type | `Standard data export` |
| Data table | `FOCUS 1.2` (`FOCUS_1_2_AWS`) |
| Time granularity | `Daily` (or `Hourly` for the hourly tier's second export) |
| Column selection | `All columns` (recommended) |
| Format | `Parquet` |
| Compression | `Snappy` (default) |
| File versioning | `Overwrite existing data export file` (required) |
| S3 path prefix | `costgoblin/daily` (`costgoblin/hourly` for the hourly export) |

The same settings come as a CloudFormation stack, `scripts/aws-exports/costgoblin-exports.yaml`,
generated from `packages/core/src/aws-setup/exports-stack.ts` (see
`docs/aws-one-click-setup-design.md`): bucket, lifecycle rules, the exports and a read-only policy.

**Required columns** (the subset the app actually reads; the setup wizard
rejects a candidate export missing any of them):

| Column | Type | Purpose |
|--------|------|---------|
| `ChargePeriodStart` | Timestamp (tz-aware on AWS) | Date/hour partitioning key (`usage_date`/`usage_hour`, in UTC) |
| `SubAccountId` | String | Account dimension |
| `SubAccountName` | String | Account display name |
| `BilledCost` | Number | `billed` metric (invoice basis) |
| `EffectiveCost` | Number | `effective` metric (amortized — the default) |
| `ListCost` | Number | `list` metric |
| `ContractedCost` | Number | `contracted` metric |
| `ServiceName` | String | Service dimension (display names) |
| `x_ServiceCode` | String | Exact service code dimension |
| `ServiceCategory` | String | Standardized cross-cloud category (~13 values) |
| `RegionId` | String | Region dimension |
| `ResourceId` | String | Resource ARN |
| `ChargeCategory` | String | Usage / Purchase / Tax / Credit / Adjustment |
| `PricingCategory` | String | Standard / Committed / Dynamic |
| `CommitmentDiscountStatus` | String | Used / Unused commitment |
| `ChargeDescription` | String | Line item description |
| `ConsumedQuantity` | Number | Usage quantity |
| `SkuMeter` | String | Usage meter (the CUR usage-type equivalent; `x_UsageType` does not exist in `FOCUS_1_2_AWS`) |
| `Tags` | Map | Tag key-value pairs (raw keys — no CUR-style `user_` prefix) |
| `x_Operation` | String | AWS operation |

Export structure in S3 (per export; note the lowercase `billing_period=`):

```
s3://bucket/prefix/<export-name>/
  data/
    billing_period=YYYY-MM/
      <export-name>-00001.snappy.parquet
  metadata/
    billing_period=YYYY-MM/
      <export-name>-Manifest.json
      <export-name>-Manifest-FOCUS.json
```

The export runs with `OVERWRITE_REPORT` semantics — AWS rewrites the same
filenames on every refresh (several times a day for the current month), so
sync change-detection keys on per-file ETags, not filenames. `CREATE_NEW_REPORT`
(console: *File versioning → Create new data export file*) is unsupported: it
delivers each refresh under `data/billing_period=YYYY-MM/<timestamp>-<execution-id>/`,
and `parsePartition` only accepts Parquet whose parent folder is the
`billing_period=` partition, so every file is skipped and nothing syncs. The
`aws s3 sync` of a partition also excludes its subfolders, so a month holding
both layouts (the setting was switched) downloads only its in-place files. Granularity
semantics (verified against a live export): the hourly export delivers clean
1-hour charge periods; the daily export merges identical-dimension rows
per day with `ChargePeriodStart` = the first usage hour (NOT day-aligned);
monthly-frequency charges (Tax, commitment purchase fees) span the whole
month in both exports and land on day 1 at daily grain.

### S3 Sync

The user configures AWS credentials and bucket paths. The app syncs Parquet files to local storage.

**Three data tiers:**

| Tier | Granularity | Default Retention | Use Case |
|------|------------|-------------------|----------|
| Daily | 1 row per day per line item | 365 days | Long-term trends |
| Hourly | 1 row per hour per line item | 30 days | Short-term drill-down |
| Cost Optimization | One row per recommendation | Latest snapshot | Savings view (RI/SP, rightsizing) |

The hourly and cost-optimization tiers are optional. Daily is mandatory.

**Sync behavior (per-period, manifest-aware):**
- The Sync view computes a per-month inventory from S3 listings (file key + size + content hash).
- For each missing or stale period, the user (or auto-sync) triggers a per-period download via `syncPeriods()`.
- Download is delegated to `aws s3 sync` (subprocess), which handles concurrency, retries, and partial-file resume natively.
- Files land directly in `{providerName}/raw/{tier}-{period}/` — **no repartitioning**, no DuckDB-side rewrite. The downloaded Parquet is the queried Parquet.
- Per-period etag manifests (`{providerName}/meta/sync-etags.json` for daily, `sync-etags-{tier}.json` for the other tiers) record what's locally present so re-sync can skip unchanged files.
- Tag columns are NOT pre-flattened at sync time. Queries extract from the FOCUS `Tags` map and apply aliases via SQL CASE expressions at query time.

**Local storage layout:**

Everything lives under Electron `userData`, organized into named **workspaces**
(fully isolated config + data + state; see *Feature: Workspaces*):

```
~/Library/Application Support/costgoblin/      # macOS ({userData})
%APPDATA%/costgoblin/                          # Windows
~/.config/costgoblin/                          # Linux (or $XDG_CONFIG_HOME/costgoblin/)
                            # Release builds take the root package name;
                            # a dev run (`npm run dev`) uses @costgoblin/desktop/.
                            # Nothing here is encrypted — see README "Security & data at rest".
  app-state.json            # Machine-level: last-used workspace, per-workspace
                            # last-used stamps, theme, chart palette
  mcp-auth-token            # Machine-level MCP shared secret
  workspaces/
    <name>/                 # One fully isolated workspace
      config/               # YAML — organization-shared, versionable
        costgoblin.yaml     # Providers, sync, defaults
        dimensions.yaml     # Dimensions + concepts + aliases
        org-tree.yaml       # Optional organizational hierarchy
        views.yaml          # Dashboards
        cost-scope.yaml     # Cost scope rules
        budgets.yaml        # Monthly budgets (absent until one is created)
        plugins.yaml        # Which plugins the user turned on or off (absent until one is switched)
        peer-*.json         # Peer-sharing identity/PSK (never copied between workspaces)
        backups/            # Pre-import config backups
      state/                # JSON — app-managed, per-workspace
        ui-preferences.json         # defaultViewId, performance, telemetry consent,
                                    # MCP opt-in (mcp.enabled), startup update
                                    # check (updates.checkOnStartup, default on)
        app-preferences.json        # auto-sync/auto-prune toggles
        explorer-preferences.json   # Explorer column prefs
        savings-preferences.json
        org-accounts.json           # AWS Org snapshot of the source
                                    # (+ org-account-tags.json, region-names.json)
        baselines.json / baselines-data.json
                                    # (replaced atomically; an unreadable one is
                                    #  moved aside to <name>.corrupt-<timestamp>-<id>)
        dismissed-suggestions.json
        telemetry-outbox.jsonl
        raw/                        # Optional account-mapping CSV drop-in
      data/
        <providerName>/     # One tree per configured provider (e.g. aws-main)
          raw/
            daily-YYYY-MM/                  # One directory per billing period, downloaded as-is from S3
              *.parquet
            hourly-YYYY-MM/
              *.parquet
            cost-opt-YYYY-MM-DD/            # Cost-opt is split by export date during sync
          rollup/                           # Pre-aggregated daily rollup + manifest
          resource-rollup/                  # Each month's costliest (resource, description) pairs, for the Table widget
          meta/
            sync-etags*.json                # Per-period file etags for diff
            sync-timestamps.json
      temp/                 # DuckDB spill directory
```

When `COSTGOBLIN_DATA_DIR` / `COSTGOBLIN_CONFIG_DIR` are set (dev scripts, e2e,
CI), the app runs in **pinned mode**: those paths are used directly (state root =
parent of the data dir, exactly the pre-workspace layout), no migration runs, and
workspace management is disabled. `COSTGOBLIN_USER_DATA_DIR` relocates the whole
`userData` tree (workspace-mode e2e). On first launch after upgrade, a legacy
`{userData}/data|config` layout is migrated automatically into
`workspaces/default/` (idempotent, resumable; `app-state.json` is written last).

**AWS Credentials:**

The app reads from existing AWS configuration in priority order:
1. AWS profile from `~/.aws/credentials` (user selects profile name in setup)
2. Environment variables (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`)
3. SSO / Identity Center (via AWS SDK's built-in flow)

No credentials are stored by the app — it delegates to the AWS SDK.

### Internal Schema

DuckDB queries run against a canonical projection over the raw FOCUS 1.2
Parquet, built at query time by `buildSource` (no sync-time rewrite). Each
canonical column is a trivial rename/cast of a FOCUS column. Days and hours are
UTC: AWS writes `ChargePeriodStart` tz-aware, and a cast of that resolves in
the DuckDB session's time zone (the machine's), so both come from
`CHARGE_PERIOD_START_UTC_SQL` = `make_timestamp(epoch_us(ChargePeriodStart))`:

| Column | Type | FOCUS source | Description |
|--------|------|-------------|-------------|
| `usage_date` | `DATE` | `CHARGE_PERIOD_START_UTC_SQL::DATE` | UTC day of usage |
| `usage_hour` | `TIMESTAMP` | `CHARGE_PERIOD_START_UTC_SQL` | UTC hour of usage (hourly tier only) |
| `account_id` | `VARCHAR` | `SubAccountId` | Cloud account/project/subscription ID |
| `account_name` | `VARCHAR` | `SubAccountName` | Friendly account name |
| `region` | `VARCHAR` | `RegionId` (GCP: `x_Location` when empty) | Cloud region; on GCP a multi-region (`us`, `europe`) or `global` |
| `service` | `VARCHAR` | `ServiceName` | Service display name (with marketplace re-attribution) |
| `service_code` | `VARCHAR` | `x_ServiceCode` | Exact provider service code |
| `service_category` | `VARCHAR` | `ServiceCategory` | Standardized cross-cloud category |
| `description` | `VARCHAR` | `ChargeDescription` | Line item description |
| `short_description` | `VARCHAR` | `ChargeDescription`, rewritten on AWS, then cut (`short-description.ts`) | What the charge is for, in few words. On AWS the unit price, region, Spot zone and ids are removed first (`$0.048 per GB Data Processed by NAT Gateways` reads `GB Data Processed by NAT Gateways`); a GCP description has none of them. Either is then cut to the dimension's `maxLength` (10 to 200 characters, 50 unless set), with `…` where it was longer, so descriptions that differ only past the cut are one value. The AWS rewrite runs once per distinct description of the files read and is joined back, never per line item |
| `resource_id` | `VARCHAR` | `ResourceId` | ARN or resource identifier |
| `usage_amount` | `DOUBLE` | `ConsumedQuantity` | Quantity of usage |
| `cost` | `DOUBLE` | metric column | Active cost metric (see Cost Scope) |
| `list_cost` | `DOUBLE` | `ListCost` | Public list price (marketplace fallback to `BilledCost`) |
| `charge_category` | `VARCHAR` | `ChargeCategory` | Usage / Purchase / Tax / Credit / Adjustment |
| `pricing_category` | `VARCHAR` | `PricingCategory` (in FOCUS casing; GCP writes it lowercase) | Standard / Committed / Dynamic |
| `commitment_status` | `VARCHAR` | `CommitmentDiscountStatus` | Used / Unused commitment |
| `sku_meter` | `VARCHAR` | `SkuMeter` | Usage meter (usage-type equivalent) |
| `operation` | `VARCHAR` | `x_Operation` | Operation type |
| `provider` | `VARCHAR` | (injected) | Which configured provider branch the row came from |
| `tag_{slug}_{hash}` | `VARCHAR` | `Tags` map | One column per configured tag dimension (`tagSqlColumn`): lowercased slug + hash of the exact key. Not the `tag_{name}` dimension id: DuckDB identifiers are case-insensitive, so `STAGE` and `stage` tags need columns that differ beyond case |

Cost metrics are direct column reads: `billed` ← `BilledCost`, `effective` ←
`EffectiveCost` (the default; amortized, including unused commitment),
`list` ← `ListCost` (queries restricted to `ChargeCategory='Usage'`),
`contracted` ← `ContractedCost`. All four columns are always present in a
FOCUS export, so there is no column probing or degraded-metric fallback. The
CUR-era `net` perspective is gone — FOCUS has no net cost columns. Legacy
config values migrate at load time (`unblended`→`billed`,
`amortized`/`blended`→`effective`; `costPerspective` is dropped).

Tags are extracted from the FOCUS `Tags` map at query time (raw keys — no
`user_` prefix). **Aliases and normalization rules are applied at query time
in SQL** — see Resolved Design Decisions.

---

## Configuration System

CostGoblin separates **organization-shared config** (YAML, can be checked into git, the same across teammates) from **per-user preferences** (JSON, machine-local, never shared).

### Organization Config (YAML)

Lives in `config/`. Edited from the app's Dimensions Editor (see Features). Atomic file writes. **The app is the only writer.** External edits while the app is running will be silently overwritten on the next app-driven save — this is intentional.

#### `costgoblin.yaml`

```yaml
providers:
  - name: aws-main            # instance name -> {dataDir}/aws-main/...
    type: aws                 # discriminates the config shape + sync adapter
    credentialsProfile: my-aws-profile
    sync:
      daily:
        bucket: s3://my-cur-bucket/daily/
        retentionDays: 365
      hourly:                              # optional
        bucket: s3://my-cur-bucket/hourly/
        retentionDays: 30
      costOptimization:                    # optional, MVP
        bucket: s3://my-cur-bucket/cost-opt/

  - name: azure-main          # a folder of FOCUS 1.2 files: no credential, daily tier only
    type: focus
    sync:
      daily:
        bucket: /Users/me/exports/azure    # absolute path on this computer
        retentionDays: 365

defaults:
  periodDays: 30
  costMetric: effective
  lagDays: 1

cache:
  ttlMinutes: 30
```

#### `dimensions.yaml`

```yaml
builtIn:
  - name: account
    label: "Account"
    field: account_id
    displayField: account_name
  - name: region
    label: "Region"
    field: region
  - name: service
    label: "Service"
    field: service
  - name: service_family
    label: "Service Family"
    field: service_family

tags:
  - tagName: "org:team"
    label: "Team"
    concept: owner
    normalize: lowercase-kebab
    fallbackTag: "team-from-account"      # When tag is missing on the row, fall back to this AWS-Org account tag
    missingValueTemplate: "no-team-{accountId}"
    aliases:
      core-banking: [core_banking, corebanking, CoreBanking]
      platform: [platform-team, platform_team]

  - tagName: "org:service-name"
    label: "Service"
    concept: product
    separator: "/"
    normalize: lowercase

  - tagName: "org:environment"
    label: "Environment"
    concept: environment
    normalize: lowercase
    aliases:
      production: [prod, prd]
      staging: [stg, stage, pre-prod]
      development: [dev, develop]
```

#### Concepts

Three behavioral hooks that change how the app treats a dimension:

| Concept | Behavior | Limit |
|---------|----------|-------|
| `owner` | Gets the organizational tree. Costs roll up through hierarchy. The "who pays" axis. | One dimension only |
| `product` | Cost driver analysis. Supports `separator` for lightweight hierarchy. The "what costs" axis. | One dimension only |
| `environment` | Cross-cutting filter chip on every view. Not a primary grouping dimension. | One dimension only |

Dimensions without a concept are regular groupable dimensions.

#### `org-tree.yaml`

Applies to whichever dimension is marked `concept: owner`.

```yaml
tree:
  - name: "Company"
    virtual: true
    children:
      - name: "Engineering"
        virtual: true
        children:
          - name: "core-banking"
          - name: "payments"
          - name: "platform"
      - name: "SRE"
        children:
          - name: "sre-emea"
          - name: "sre-us"
```

- A real (non-virtual) node matches a tag value after normalization + alias resolution.
- A virtual node's cost = sum of all descendant real nodes' costs.
- Tag values not in the tree show as "unassigned."
- If no tree is defined, costs display flat by tag value.

### Per-User Preferences (JSON)

Lives in `state/preferences.json`. Loaded at app startup. Read/written through IPC.

```json
{
  "theme": "dark",
  "colorPalette": "standard",
  "lastView": "overview",
  "windowSize": { "width": 1280, "height": 800 },
  "hiddenColumns": { "savings": ["region"] },
  "autoSync": true,
  "savings": { "hiddenActionTypes": ["Rightsize"] }
}
```

This file is **per-machine, per-user**. It is not shared across the team. It must not contain organization data.

> **Migration note (v1):** Theme is currently in `localStorage` ([App.tsx](packages/desktop/src/renderer/App.tsx)). Move to `preferences.json` via IPC. The renderer must not use `localStorage` or `sessionStorage` for any application state.

### File Editing Policy

- **Org config** — edited via the Dimensions Editor (see Features). Atomic writes. App is the sole writer at runtime; external edits during runtime will be silently overwritten on the next save. External edits while the app is closed are loaded normally on next startup.
- **Per-user preferences** — written through IPC handlers in the main process. Atomic writes.
- **No file watchers.** No file locks. No hot-reload.
- For shared org config across teammates, the workflow is git: commit YAML changes, others pull and restart the app.

---

## Features

### MVP — Shipping Today

#### Feature: Setup Wizard (MVP)

First-run experience that guides the user through initial configuration.

**Flow:**
1. **AWS profile selection** — list profiles from `~/.aws/credentials`. User picks one. The welcome step also offers "import a configuration file" for users handed a bundle by a teammate (see Configuration Sharing).
2. **S3 bucket discovery** — list buckets accessible to the selected profile. User picks the billing-export bucket. If the bucket contains a published team configuration (`costgoblin/org-config.yaml`), the wizard offers one-click setup from it instead of manual browsing. With no export yet, *Create one with CloudFormation* saves the billing-exports stack template with the user's answers (bucket name, hourly and Cost Optimization Hub exports) as defaults, links to the CloudFormation console in us-east-1, and skips straight to confirmation with the stack's paths (see `docs/aws-one-click-setup-design.md`).
3. **Prefix browsing** — browse the bucket's prefixes. The app inspects each prefix and detects whether it looks like a FOCUS 1.2 Data Export (presence of `data/` + `metadata/`, required columns in the export manifest). Detected type is shown: `daily`, `hourly`, `cost-optimization`, or `unknown`. It also lists the newest partition folder: if its latest delivery sits in a per-refresh subfolder (File versioning = Create new), the export is refused with the fix, since sync would not read it. A month holding both layouts (the setting was switched) is judged by whichever was written last.
4. **Tier selection** — user assigns each detected prefix to a tier (daily required; hourly and cost-optimization optional).
5. **Tag discovery (optional)** — sample a Parquet file to list available tag keys with their coverage. User picks which to track and assigns labels.
6. **Initial sync** — full download with progress bar. Periods download in parallel within a configurable limit.
7. **Ready** — navigate to Sync view to confirm data is loaded, then to the Cost Overview.

The wizard writes `costgoblin.yaml` and a starter `dimensions.yaml`. The org tree is added later via the Dimensions Editor or by editing YAML.

#### Feature: Configuration Sharing (MVP)

Lets one user hand their full working configuration to teammates — dimensions, tag mappings, aliases, org tree, cost scope, dashboards, and S3 data locations — so a new user skips setup entirely.

**Bundle format.** A single YAML file (`kind: costgoblin-config-bundle`) containing a manifest (schema version, app version, export date, SHA-256 fingerprint over the sections) plus up to five sections: `config` (providers minus credentials + defaults), `dimensions`, and optionally `orgTree`, `costScope`, `views`. Credentials are excluded structurally — the bundle's provider entries have no `credentials` field, and receivers pick their own AWS profile on import. The fingerprint flags files modified after export (shown as a warning on import, not a hard failure). A bundle whose `config` lists more than one source, from a workspace made before a workspace held one, is refused on import.

**Export / import.**
- Options menu → "Share configuration…": export the bundle to a file via save dialog, or publish it to S3 (below).
- Options menu → "Import configuration…" and the setup wizard's welcome-step import link: pick a bundle file or fetch one from an explicit S3 location (prefilled with the team's published beacon when a config exists), see a validated summary preview (providers + buckets, dimension/org-tree/rule/view counts, fingerprint), choose a local AWS profile, apply.
- Before an import overwrites anything, existing config files are copied to `config/backups/<timestamp>/`; the backup location is reported in the UI.
- After a successful import all caches are invalidated; in a configured app the renderer reloads.

**S3 beacon.** "Publish" writes the bundle to S3. The destination is shown in the share dialog as an editable field, prefilled with the well-known beacon key at the root of the daily export bucket: `s3://<bucket>/costgoblin/org-config.yaml` (orgs with write-locked billing buckets can point it at a sibling config bucket). The publish profile is also selectable per-action — it defaults to the configured sync profile, but publishing needs `s3:PutObject`, which day-to-day read-only profiles often lack, so an elevated profile can be chosen for just this operation without touching the sync config. When a new user's setup wizard selects a bucket, the app probes `costgoblin/org-config.yaml` at that bucket's root; when found, the wizard shows "Team configuration found" with the same summary preview and offers one-click setup. Custom destinations publish fine but are not auto-discovered — the dialog says so and the location must be shared manually. Access control rides on the IAM permissions the user must already hold: anyone who can read the billing data can read the config.

**Profile defaults.** Every sharing flow that needs an AWS profile (the import dialog's S3 fetch, the apply step, the publish action) defaults to the app's configured sync profile — the one known to reach the billing bucket — never to the alphabetically-first profile from `~/.aws`. In the unconfigured setup wizard, where no sync profile exists yet, the first available profile is used.

**Security model.**
- No credentials in bundles by construction; `credentials` keys smuggled into a hand-crafted bundle are discarded at parse time.
- Bundles are untrusted input: every section runs through the same validators as the on-disk YAML before anything is written, and `applyConfigBundle` re-parses in the main process — it never trusts the renderer's preview.
- Beacon absence, access-denied, and network errors silently fall back to manual setup (a beacon must never block the wizard); a published-but-invalid bundle surfaces an explanatory error.

#### Feature: Workspaces (MVP)

A **workspace** is a named, fully isolated bundle of config + synced data + app
state under `{userData}/workspaces/<name>/` (see *Local storage layout*). One
machine can hold several — a consultant with multiple clients, work vs personal,
prod next to a demo workspace. Workspaces share nothing except the app binary
and machine-level preferences (theme, chart palette) in `app-state.json`.

- **Naming**: `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`, Windows reserved device names
  rejected, uniqueness case-insensitive. The same rules apply to provider
  directory names later.
- **First run**: the setup wizard opens with a naming step (prefilled
  `default`, Continue) before the get-started hub ("Set up from S3" / "Import
  from a teammate"); the directory is renamed when setup completes.
- **Creating another workspace** (Settings → Workspaces, ⌘K): a name-only
  prompt (listing existing workspaces), then the app restarts into the new
  empty workspace — the same setup wizard takes over at the get-started hub,
  with a jump-back list of the other configured workspaces as the escape
  hatch.
- **Lifecycle** (Settings → Workspaces): rename and delete (with destructive
  confirmation; the active and last workspaces can't be deleted).
- **Switching = relaunch**: the app persists the target as last-used and
  restarts. Surfaces: a header chip (visible once ≥2 workspaces exist), the
  ⌘K command palette, and the Workspaces settings tab.
- **Isolation boundary**: the MCP server and peer data-sharing serve only the
  active workspace; peer identity/PSK files are per-workspace and never copied
  by config duplication. No cross-workspace queries.
- **Pinned mode**: with `COSTGOBLIN_DATA_DIR`/`COSTGOBLIN_CONFIG_DIR` set,
  workspace management is disabled and paths are used exactly as given.

#### Feature: Cost Overview Page (MVP)

The home screen — organization-wide cost data.

**Layout:**
- Top bar: current period indicator, sync status, "Sync Now" button.
- Dimension selector: toggle between any configured dimension.
- Environment filter chips (when an environment concept is configured).
- Sortable table with entity rows + cost columns (one per top-N service, plus total).
- Header row: organization total + per-service totals.
- CSV export.

**Behavior:**
- Default sort: total cost descending.
- Service columns are the top N services by total spend across all entities.
- Clicking an entity navigates to its detail view.
- Virtual org-tree nodes show with rollup costs and a drill-down arrow.

#### Feature: Cost Trends View (MVP)

Compares costs between the current period and the previous equivalent period.

**Layout:**
- Filters: owner dropdown, dimension toggle, direction toggle (Increases / Savings).
- Threshold controls: absolute delta slider ($), percentage change slider (%).
- Summary: count and dollar total of items above thresholds.
- Bubble visualization: each bubble is an entity with significant change, sized by dollar impact.

**Behavior:**
- An item's percentage change is its dollar change over the size of its previous-period cost, so it always carries the dollar change's sign, even when the previous period was a net credit: a credit growing from -$100 to -$150 is a -50% saving.
- Shows only items exceeding both thresholds. An item with no cost in the previous period (new spend, or a new credit) has no ratio to compare: it exceeds any percentage threshold, and its change shows as +100% / -100%.
- Clicking a bubble navigates to entity detail.

#### Feature: What Changed Digest (MVP)

Answers "what changed in my bill?" for any week or month, without the user picking a dimension or a threshold, and tells them after a sync when something new stands out. Everything is computed locally, from the data on the machine. The page is labelled **Digest** in the header: "What changed" is the name of a built-in dashboard.

**Layout:**
- Period navigation: Weekly / Monthly toggle (ISO weeks and calendar months, UTC like the billing days), previous / next arrows, a Latest button, and a strip of the last twelve periods' totals to jump from. A period still running shows in two parts on the strip: its spend so far, solid, and under a dashed outline what its days left add at the recent daily rate (the forecast the burndown and budgets use). The summary names the total it is on track for.
- Summary: the period's total and its change against the previous period. A period still running is counted through its newest day with data and compared with as many days of the previous one.
- Unusual days: runs of consecutive days on which one value of one dimension cost far more or less than usual, grouped by the days they cover (one event usually shows under a service, its account and its region), each with what it cost, what it usually costs and a sparkline.
- Biggest movers: the values whose cost over the period moved most against the previous one, with new and gone spend marked. The ten biggest show; a button shows the rest.
- Filters: direction (All / Increases / Decreases) and dimension.

**Behavior:**
- Every enabled dimension is looked at, one per physical column, except the resource-level ones (`resource_id`, `description`). A dimension with a single value in the data is left out: it only repeats the total.
- A day is unusual when it is off, the same way, from both the median of the same weekday over the eight weeks before and the median of the seven days before, by at least 3.5 spreads (a MAD-based spread, never read below 10% of the usual cost) and by at least 1% of a typical day's total (and $5). A weekly rhythm is therefore usual, and so is a level the value moved to a few days ago: a move to a new level is one run, which ends once most of the week before is at that level.
- A charge that also stood above usual on the same day of one of the two months before (a day either side counts) is a recurring monthly charge and is not listed.
- A day counts as having data only when the month it is in was synced: a month's export holds a few late charges dated in other months, which are no data for those months. A day without data is neither judged nor used as history, and a day is judged only against at least four earlier days of each kind. The page opens on the newest period that has data, which is older than the freshness lag when the last sync is.
- A mover is listed when it moved by at least 1% of the period's total (and $10) and by at least 10% of its own previous cost; new and gone spend have no ratio and need only the dollar amount.
- A digest is always computed from the data as it is now, capped at the cost scope's freshness lag: nothing about a past period is stored, so a changed alias, cost scope or late billing correction shows at once. One query reads every dimension (grouping sets), from the rollup when it serves the range.
- After a daily sync, once the rollup re-roll it started has settled, a scan looks at the days since the last scan (a week at least, a month at most) for unusual increases the user has not been told about. New ones show as one desktop notification naming the largest, and mark the page's header button until the page is opened. Clicking the notification opens the week it names. The notification can be turned off on the page (per workspace); what was announced is remembered in `state/digest.json`.

Out of scope here, and still part of the paid tier's anomaly detection: a triage workflow on findings (status, comments, ticket links), and anything that runs when the app is closed.

#### Feature: Missing Tags View (MVP)

Identifies cloud resources lacking cost-allocation tags.

**Layout:**
- Filters: owner dropdown, account dropdown.
- Threshold control: minimum cost slider ($).
- Summary: total untagged cost + resource count.
- Table: account, closest owner match, resource ID, service, family, cost.

**Behavior:**
- Sorted by cost descending.
- "Closest owner match" infers from account-level metadata when available.

#### Feature: Entity Detail View (MVP)

Deep-dive into one entity (team, product, account, etc.). Reached by clicking an entity name anywhere.

**Layout:**
- **Row 1:** Summary card (total + delta vs previous period) + daily histogram with dimension toggle (sub-entities, services).
- **Row 2:** Environment filter chips (when configured).
- **Row 3:** Up to three pie/donut charts (accounts, sub-entities, services).
- **Row 4:** Breakdown table (full line-item detail).
- **Row 5:** CSV export.

#### Feature: Granularity Toggle (MVP)

For any time-series visualization, switch between daily and hourly granularity when both tiers are configured.

**Behavior:**
- Daily is the default (365 days available).
- Hourly available only if configured. The toggle hides entirely if hourly is not configured (no grayed-out tease).
- Hourly auto-constrains the date-range picker to 7 days.

#### Feature: Query Cache (MVP)

In-memory LRU cache keyed on query parameters.

**Behavior:**
- Configurable TTL (default 30 minutes).
- Invalidated automatically after sync completes.
- "Clear Cache" option in the app menu.

#### Feature: Filter Bar + Entity Pop-up (MVP)

See [Interaction Model](#interaction-model) below.

#### Feature: Dark Mode + Color Palette (MVP)

Dark mode default, light available. Three chart palettes: standard, vivid and colorblind-safe. Toggled in the title bar; persisted in `preferences.json` (v1 — currently `localStorage`).

#### Feature: Dimensions Editor (MVP)

In-app editor for `dimensions.yaml`. Replaces the spec's earlier "open YAML in your editor" flow.

**Layout:**
- One panel per tag dimension showing tag name, concept, normalize rule, aliases, fallback tag, and missing-value template.
- "Add tag dimension" picker populated by `discoverTagKeys()` — sampled from the most recent Parquet file with row count, distinct count, and coverage percentage.
- Aliases edited as plain text (`canonical: alt1, alt2`), parsed into the typed config on save.
- Fallback-tag picker shows available AWS-Org account tags (from the AWS Organizations sync) so the user can fill missing row-level tags from account-level metadata.

**Behavior:**
- Save writes the entire `DimensionsConfig` atomically through `saveDimensionsConfig()`.
- Query cache invalidates on save.
- No reload prompt — the new config takes effect immediately for subsequent queries.

#### Feature: AWS Organizations Integration (MVP)

Pulls account/OU/tag metadata from the AWS Organizations API. Used for:
- Account-name resolution in the UI (no need to memorize 12-digit account IDs).
- The `fallbackTag` mechanism in dimensions: when a row's owner tag is missing, the matching account-level tag fills in.
- The Sync view's account-mapping panel.

**Sync behavior:**
- Triggered manually from the Sync view.
- Discovers all accounts, OU paths, and tags via `ListAccounts` + `ListOrganizationalUnitsForParent` + `ListTagsForResource`.
- Stored in `state/org-sync-result.json`.
- Progress streamed by phase (`accounts`, `ous`, `tags`) and item count.
- Requires the `organizations:List*` and `organizations:Describe*` IAM permissions on the management or delegated-admin account.

#### Feature: Auto-Sync (MVP)

Background billing-data sync while the app is open.

**Behavior:**
- Toggleable from the top menu (left side), alongside auto-prune and the shared schedule interval; persisted in `preferences.json`.
- When enabled, periodically checks the inventory for missing or stale periods within the retention window and downloads them. The interval is chosen in the top menu (Hourly / Daily / Weekly / Monthly; default Daily) and clamped server-side to [1 hour, 1 month].
- Status surfaced in the title bar: `disabled`, `idle`, `checking`, `syncing` (with phase + progress), or `error`.
- Single-instance gate: only one auto-sync run at a time; manual sync interlocks.
- **Auto-prune** is a separate toggle (off by default; persisted as `autoPrune` in `preferences.json`). On each scheduler run it deletes local periods that have fallen outside each configured tier's retention window. It shares the auto-sync scheduler and interval — the scheduler runs whenever auto-sync *or* auto-prune is on. Pruning is local-only, so it still reclaims disk even when S3 is unreachable, and it runs before the download pass.

#### Feature: Sync View / Data Inventory (MVP)

Replaces the spec's earlier "sync status indicator." A full view showing:
- Per-tier table of months (daily, hourly, cost-optimization) with local status (`missing`, `repartitioned`, `stale`).
- Per-month sync, delete, and inspect actions.
- A **Prune** action (with confirmation) removes, in one click, every local period that has fallen outside its tier's retention window across all configured tiers. Retention is thus enforced as deletion of stale local data, not merely as a download cutoff. A guard ignores a non-positive `retentionDays` so a misconfiguration can never wipe everything.
- Disk usage, oldest/newest period, total remote vs. local sizes.
- A nav badge on "Sync" shows the count of missing periods within the retention window.
- AWS Organizations panel (sync, view accounts, browse OU paths, inspect account tags).

#### Feature: Savings View + Cost Optimization Tier (MVP)

Surfaces AWS Cost Optimization Hub recommendations (Reserved Instances, Savings Plans, rightsizing) downloaded from the cost-optimization tier.

**Layout:**
- Sortable table, one row per resource or commitment pool: account, action type, resource or pool, monthly cost, monthly savings, savings %, effort.
- Effort-coloured chips (Very Low / Low / Medium / High).
- Per-row expand panel: parsed recommendation `configuration` and `costCalculation.usages` (e.g., suggested instance config, current usage), and the alternatives the totals don't count.
- Settings: "Hide action type" toggles per category (e.g., hide all Rightsize), and the commitment option counted (term: highest savings / 1-year / 3-year; payment: highest savings / no / partial / all upfront) — persisted in `savings-preferences.json` via `SavingsPreferences`.

**Behavior:**
- Pulls from each provider's latest cost-optimization snapshot (`cost-opt-YYYY-MM-DD/`). Older days are ignored: a recommendation missing from the latest one was implemented or superseded.
- Counts what COH's own dashboard counts (`countSavings` in `packages/core/src/savings/count.ts`): one action per resource (the highest savings), and one option per commitment pool — the preferred term and payment option, else the highest savings. A Compute Savings Plan covers the EC2 Instance Savings Plans and EC2 RIs over the same usage, so those are its alternatives. A commitment shrinks by the eligible spend the counted resource actions remove: their savings, or the resource's whole cost when it is deleted or moved off the instance family a reservation is bound to.
- Hidden action types neither count nor shrink a commitment.
- The MCP tool `list_savings_recommendations` returns the same counted list, with the view's saved settings.
- Recommendations are read-only — the app does not apply them.
- Requires a source with a recommendations export (`recommendationsExport`, AWS only): on a Google Cloud or FOCUS folder workspace the page shows the shared "not available for this source" panel, and the MCP tool answers with the same reason without reading anything.

#### Feature: Commitments View (MVP)

What the reservations and savings plans already bought are doing: how much of the usage they could cover they do cover, what they save, and what goes unused. Findings says what to buy; this page says how what was bought performs.

**Layout:**
- Five headline figures for the date range: effective savings rate, net savings, coverage, utilization, unused commitment.
- A table by commitment type (`CommitmentDiscountType`, as the provider writes it).
- Two charts over time, bucketed by the date picker's hour / day / week / month: eligible usage at on-demand cost (covered, by type, against on demand), and commitment cost (used against unused). Every day, week or month of the range has a bar, an empty one where nothing was read. By the hour the two charts sit one above the other, a bar per hour read. Hourly is offered where a provider syncs the hourly files, as on the cost pages.
- Coverage split by any enabled dimension, tags included, but the resource (each is its own group): eligible usage, covered, on demand, coverage, savings.
- Usage filters on those same dimensions, above the figures. Every figure of the page is then read under them: hourly, filtered to one service, the two charts are that service's usage against its coverage and the commitment cost behind it, hour by hour. A name in the coverage split is a button that adds it to the filters. While new filters are read, the figures of the old ones stay on screen, dimmed under an "Updating the figures" marker that stays in view; an answer that had no figure gives way to the loader.
- Three quick filters, Compute, Database and SageMaker, set the service filter to the services a savings plan of that kind covers: those AWS lists for it (`SAVINGS_PLAN_KINDS`) and any a plan of that kind paid for in the period, told by the plan's own lines. The service of the plans' own unused lines is added, which keeps a plan that paid for nothing under the filter. The filter's button stays pressed while the service filter is as it set it for the range shown. Pressed again, it takes those services back. It shows a spinner while its services are worked out.
- While the page is by the day or coarser, a badge beside the granularity toggle invites to the hourly view (a commitment is an amount per hour) and switches as the toggle's Hourly does, or says where to add the hourly export when the workspace syncs none.
- A pointer to SP Autopilot, the author's open-source Terraform module that buys savings plans toward a coverage target. Under a filter the page says its unused cost and utilization are estimates, and points there for the coverage and utilization AWS reports per plan type.
- One row per commitment (most unused first, capped at 1,000): type, purchase line, service, region, holding account, the day it ended, cost, unused, utilization, net savings. The row expands to the commitment's id, meter, term and the first and last minute its fee is billed for. The commitments that ended on or before the last day shown are left out of the list until "Show ended" is ticked: nothing can be done about them. Their cost stays in the period's figures, so the line above the list says how many of those listed have ended and how much of the unused cost listed sits on them, and the Unused commitment tile splits its figure into what sits on commitments still running and on those that ended (`CommitmentsResult.endedUnused`, counted over every commitment, by the share the filters keep). Both tables export CSV.

**Behavior:**
- Every figure derives from four sums over `ChargeCategory = 'Usage'` rows (`CommitmentTotals`, `commitmentMetrics` in `packages/core/src/commitments/`): the `EffectiveCost` of `CommitmentDiscountStatus = 'Used'` rows (used cost) and of `'Unused'` rows (unused cost), the `ContractedCost` of the `'Used'` rows (what the covered usage costs on demand, at the account's negotiated rates), and the `ContractedCost` of the eligible `PricingCategory = 'Standard'` rows.
- FOCUS has no "eligible" flag. On-demand usage is eligible when a commitment covered usage of the same provider, service code, operation and pricing unit in the range. On AWS that separates instance hours from the storage and transfer the same service bills. Spot (`Dynamic`) usage is neither covered nor eligible.
- A usage filter (`CommitmentsParams.filters`) keeps the rows that match every dimension filtered: the used cost, the covered usage and the eligible on-demand usage. It is applied after the eligible kinds are read from every commitment of the range, so on-demand usage of a kind covered only outside the filter stays eligible and a filter changes no entity's coverage.
- Unused commitment is no row of usage, and its per-day cost is worked out from every row the commitment paid for. Under a filter each commitment's unused cost counts by the share of its used cost in the range that the filter keeps (`scopeCte`): the shares of filters that split the usage add up to the whole, and a commitment's utilization is the same under each. A commitment that paid for nothing counts whole when its own unused line matches the filter, and not at all otherwise. The list holds the commitments with such a share, each with its whole figures.
- Unused cost is worked out per day, not summed from the `'Unused'` rows dated in the range. AWS writes a reservation's unused cost as one line per billing period, dated to the period's start, and while the period runs that line also holds the fee of the days not billed yet (a savings plan gets a line per day, the days ahead included). Each unused line is spread over its charge period (`ChargePeriodStart` to `ChargePeriodEnd`): the commitment's fee for the period (the line plus what the commitment paid for usage in it) accrues evenly, a day's unused part is the fee accrued less the usage paid that day, and only days up to the last full day the export has hourly or daily usage for count. A period reported whole adds up to the provider's own line, exactly; a running one is an estimate.
- By the hour the two charts are read from the hourly files, over the same whole days. A commitment is used or lost by the hour, so this is where a savings plan left idle at night shows. An hour's unused cost is its day's, worked out as above, put on the hours of that day by where the idle part falls: the fee accrued in an hour less the usage the commitment paid in it. A day's hours therefore add up to the day the daily charts show, and a savings plan's unused line of one hour stays on its hour. Only a commitment's idle days are read by the hour, those whose unused cost is more than float residue: a row per commitment and hour of a month is millions of them on a large export, more than the query engine's memory holds. The five figures and the table by type are sums of the series read, so by the hour they are of the days and the providers the hourly files hold: a day those files no longer keep, or a provider that syncs none, is in neither. When the hourly files hold no commitment of the range, the page says that, not that the period has none. The list of commitments and the coverage split are of whole days and stay on the daily files.
- Utilization = used / (used + unused). Coverage = covered / (covered + eligible on demand). Net savings = covered on-demand cost − (used + unused). Effective savings rate = net savings / (covered + eligible on demand). A rate with a zero denominator shows as "—".
- Reads the raw daily tier, and the raw hourly one for a series by the hour (`commitmentColumns` on `buildSource`): the rollup holds neither `ContractedCost` nor the commitment a row belongs to. `PricingUnit`, `ChargePeriodEnd`, `ChargeFrequency`, `SkuPriceId` and the `CommitmentDiscountId` / `CommitmentDiscountType` columns are optional: an export without the commitment columns reads as having no commitments, and a row without a charge period end as lasting a day.
- The cost scope's freshness lag applies. Its metric and exclusion rules do not: a commitment's figures are fixed columns summed over every account that drew on it.
- A commitment's description, meter, service, region and holder come from its purchase lines, read over the whole billing periods the range reads (AWS writes a reservation's fee once a month, on the 1st), then from its unused lines, then from the usage it covered.
- A billing export has no column for when a commitment ends, and nothing in it says when one still running will. It does show one that has ended. AWS bills a reservation's recurring fee once a month over the part of the month the reservation runs: the fee line of its last month stops at the second it expired, was exchanged or was sold, and it has no line the month after. A savings plan's fee is a line per day. So a commitment has ended when its recurring fee (`ChargeCategory = 'Purchase'`, `ChargeFrequency = 'Recurring'`) stops before another commitment's of the same provider does in the billing periods read, and no usage drew on it afterwards. With nothing billed later to tell it by (a provider's only commitment, the last month read), a fee that stopped reads as one still running. "Billed from" is the fee's first minute when the periods read hold it; a fee that starts with a month was already running. It is the purchase, unless the commitment was moved into the billing account later.
- The term, payment option and offering class come from the offer term code in the middle of the price id (`SkuPriceId`) on the commitment's fee line, else on its unused line: AWS's price lists use one code per offer across services (`commitmentOffer`). A price id that names no known offer, and another provider's, gives none. `ChargeFrequency` and `SkuPriceId` are optional columns: without them a commitment is listed with no end, start or term.
- AWS only. The page requires `commitmentLines`, which only AWS provides: its figures follow AWS's commitment rules, and another vendor's commitments would be a plugin of their own. On a FOCUS folder, whatever vendor wrote it and even when its files carry `CommitmentDiscount*` columns (an Azure export), the plugin is unavailable and the page shows the shared "not available for this source" panel saying "Commitments reads AWS savings plan and reservation lines only." GCP is not counted either: Google's export carries committed use discounts in `x_Credits`, not as commitment lines, and a Google Cloud workspace gets the panel with that sentence. In a legacy workspace that mixes AWS with another source the page shows, saying above its figures what it leaves out.

#### Feature: Spend Forecast (MVP)

Where a period's spend will end, from what it has cost so far.

**Method:** the spend so far, plus the median day of the last 7 days for each day left. The spend so far is kept as it is, so a one-off charge (a commitment purchase on the 1st, a credit) counts once and is not projected onto the remaining days. The range around the forecast puts each remaining day at the 10th and 90th percentile day of the last 28 days. A charge that has not landed yet is not predicted. On the billed-cost metric a straight run rate (spend so far / days elapsed) is far off early in a month, which is why the forecast does not use one.

**As of:** the forecast counts from the newest day the workspace has billing data for, never past the cost scope's freshness lag. A filtered scope that stopped spending is forecast from its quiet days; a workspace that has not synced for a week is forecast from its last synced day. A filtered scope's days before its first spend count as days without spend too, as far back as the workspace is known to have data, so a scope whose only charge is a one-off (a fee on the 1st) is not forecast at that charge per day.

**Where it shows:**
- The burndown widget (Spend pacing dashboard), for any range that ends in the future. With "This month", "This quarter" or "This year" picked, the chart runs to the period's last day, draws the forecast and its range from the newest data day, and compares with the previous month, quarter or year. A custom range may end on any later day (pick the start, then the end; only a dashboard with a burndown offers such an end): the chart runs to that day and compares with as many days just before the range. The date picker reports which period was picked: the range the queries read stops at the newest data day and does not say (in February, This quarter and This year are the same days). "Last month" is paced the same way while its last days are still within the freshness lag. Its header reads "Projected $12.4k · likely $11.8k to $13.1k": the range is written out because the band on the chart is only as tall as the days left, a few pixels on an axis that a quarter or a costly previous period stretches. Its optional budget is a dashed line, and the chart reads against it on its own: the zone above the line is tinted, and what is drawn above it changes color. Nothing above the line is a period on track. An amber part of the range is a period at risk: the forecast fits, the high end of its range does not, and the header says "$250.00 under, up to $840.00 over". A red projection, or a red line of spend, is over. A period that is over shows its total.
- The MCP tool `get_spend_forecast` (default: the month today is in, forecast from the days before it while none of its own is readable yet; takes filters).

One implementation serves both: `forecastPeriod` / `computeForecast` in `packages/core/src/forecast/`, behind `CostApi.queryForecast`. The forecast is the app's own, not a plugin: the burndown is a Dashboards widget, `query:forecast` is a core channel (`packages/core/src/api/forecast.ts`, handled in `packages/desktop/src/main/handlers/query-forecast.ts`), and `get_spend_forecast` is one of the AI assistant's core tools. Budgets draws the burndown and reads the same daily totals; the Digest's running period uses the same maths.

#### Feature: Budgets (MVP)

A monthly amount for the whole bill or for part of it, checked each month against the spend so far and the month-end forecast.

**A budget** is a name, a monthly amount and a scope. The amount is in the currency the workspace's totals are in: the one its files bill in. The scope is a dashboard filter (values of one dimension are OR-ed, dimensions AND-ed); with no filter the budget covers the whole bill. So a budget can follow a team, an account, a service, or a combination. Budgets are per workspace, in `budgets.yaml` beside the other config files, at most 100. A workspace without the file has none. A file that exists but does not load is reported and never written over.

**Standing in a month**, from the same forecast as the burndown widget, over the budget's scope:
- *Within budget* / *Over budget*: the month is over; its total against the amount.
- *On track*: even the high end of the forecast's likely range fits.
- *At risk*: the forecast fits, the high end of its range does not.
- *Forecast over budget*: the forecast is over, the spend so far is not.
- *Over budget*: the spend so far already is.

**Where it shows:**
- The Budgets page (top bar, next to Baselines): one card per budget with the spend so far, the forecast, the likely range and the standing; steps month by month into the past; adds, edits and deletes budgets. A card's meter draws the spend, the forecast and the likely range against the budget's mark, and a card that is at risk says why in words (the forecast fits, the high end of the range does not).
- A budget's name, or its chart button, opens that budget's month as the pacing chart: the burndown over the budget's scope, with the forecast, its likely range, the month before and the budget as a line. What reaches above that line is drawn in the standing's color (amber at risk, red over), so the chart shows the same standing as the card. The month arrows step it through past months.
- **Select** turns the cards into a checklist: tick several budgets (or Select all) and delete them in one save. A budget whose filter names a dimension that has since been removed shows that on its own card, and the others still answer. The editor lists a filter on a dimension that was removed or turned off under the filter bar, which has no chip for it, with a button to take it out.
- **Suggest budgets**, on that page: pick one or more dimensions (Service, Account, a team tag), and each of a dimension's 10 costliest values gets a proposed budget on that one value. The proposal is what the value cost in an average month of the last 3 complete months, plus 10%, rounded up to two significant digits. Only months the workspace holds from their first day to their last are read (one it was synced into halfway would halve the average), and the average is over those that hold any spend; a workspace without one complete month gets no suggestion; a value that already has a budget of its own is left out and the next one moves up; charges with no value for the dimension get none. The user unticks rows and adjusts amounts, then creates them in one save.
- The MCP tool `get_budgets` (default: the month today is in). Budgets are created in the app only.

A save refuses to add a filter on a dimension the workspace does not have; a filter a stored budget already has, on a dimension removed since, is kept, so the rest of the list can still be saved. Budgets are not part of a sharing bundle yet, and a workspace created from a copy of another's config starts without them: the amounts belong to one bill. The burndown widget's own `budget` number (views.yaml) is separate: it is a line on one chart.

Implementation: `packages/core/src/budgets/` (`budgetStanding`, `computeBudgetStatuses`, `suggestBudgets`) over `computeForecast`, behind `CostApi.getBudgets` / `saveBudgets` / `queryBudgetStatus`.

#### Feature: Update Notifications (MVP)

Release builds (`app.isPackaged`) use electron-updater against GitHub Releases. Dev and e2e runs never check at launch.

**Behavior:**
- **Optional startup check, on by default.** One check at launch unless the active workspace's `updates.checkOnStartup` is literally `false` (Settings → General → Update check → "Manual only") or the environment sets `COSTGOBLIN_DISABLE_UPDATE_CHECK=1`. The preference parser fails open to ON (a corrupt prefs file keeps the check); the env var is off-only and exactly `1`. A change takes effect at the next launch. Only the startup call is gated: "Check for updates" and the error modal's Retry always run.
- **Nothing happens without a click.** `autoDownload` and `autoInstallOnAppQuit` are both `false`. A found update opens the release-notes modal once per session and puts a dot on the Settings gear; **Download** and **Install and Restart** are each one click. The only unprompted request after that is a single full-download retry when a differential download the user started fails. Install-on-quit stays off: with unsigned Windows/Linux builds a bad release would install silently.
- **Status reaches the renderer by push and pull.** Transitions are pushed on `update:status-changed`; on mount the renderer also pulls `update:get-status` (`UpdateSnapshot { status, checkedThisSession }`), so an update found before the window subscribed still prompts. A check-stage error obtained by that pull (typically an offline launch) does not auto-open the "Update failed" modal — pushed errors do, once per failure (back-to-back error pushes don't re-open it after the user closes it) — and General offers "Retry update check" either way. General says "You're up to date" only after a check ran this session ("Not checked yet" / "Automatic check is off" otherwise).
- **No per-install identifier.** electron-updater sends `x-user-staging-id`, a UUID it persists in `<userData>/.updaterId`, on every check and download. CostGoblin publishes no staged rollouts, so `requestHeaders` overrides it with the fixed nil UUID.
- Fleets enforce versions through MDM; the prompt is a notification, not a patching mechanism.

### v1 — Planned Next

#### Worker Threads (v1)

Move DuckDB and S3 sync into Electron worker threads. See [Worker Thread Architecture](#worker-thread-architecture-v1).

#### Move Theme/Palette to `preferences.json` (v1)

Eliminate the renderer's `localStorage` usage. Add IPC handlers `getPreference(key)` / `setPreference(key, value)` and migrate theme + palette + any other UI prefs to the per-user preferences file.

### Maybe Later — Designed For, Not Built

These features are explicitly NOT planned but the architecture accounts for them. They represent the paid tier or future work.

#### View Templates (Maybe Later)

Pluggable widget layouts per concept (`views.yaml`). The default hardcoded layouts are working well; this becomes valuable when users want per-team customization or when we want to ship layouts as templates.

```yaml
viewTemplates:
  owner:
    rows:
      - widgets:
          - { type: summary, size: small }
          - { type: histogram, groupBy: product, size: large }
      - widgets:
          - { type: distribution, groupBy: account }
          - { type: distribution, groupBy: childOwner }
      - widgets:
          - { type: table, columns: [product, service, serviceFamily, description, cost] }
```

#### Smart Alias Suggestions (Maybe Later)

On first sync, fuzzy-match unique tag values to suggest aliases ("prod" + "prd" + "production" → group as `production`). Replaced for now by the manual Dimensions Editor, which works well.

#### Telemetry — Opt-in (Maybe Later)

Three channels (usage analytics, crash reporting, performance metrics). All opt-in, defaulted off, fully auditable. Implementations: PostHog (analytics) + Sentry (crashes + performance) with `beforeSend` hooks stripping PII.

Data principles when built:
- No cost data, tag values, account IDs, team names, or business data ever leaves the machine.
- Telemetry payloads are logged locally so the user can audit exactly what's sent.
- All endpoints configurable for self-hosted collectors.

#### Automated Anomaly Detection (Maybe Later — Paid)

Server-side scheduler running statistical analysis on (product × service) combinations, whether or not anyone has the app open. P10/P90 bands, rolling averages, potential savings. Triage workflow with comments, status, Jira links. The desktop app's local version, which runs after a sync and has no triage, is the What Changed Digest (MVP).

#### Scheduled Reports (Maybe Later — Paid)

Monthly budget reports via email. PDF generation stored in S3.

#### Collaborative Features (Maybe Later — Paid)

Shared baselines, comments, status workflows, shareable view links, team dashboards.

#### Multi-Cloud (Maybe Later)

Syncing an Azure cost-management export straight from Blob Storage. (GCP syncs from GCS, and a downloaded Azure or other FOCUS 1.2 export is read from a folder: see Data Sources.)

---

## Interaction Model

### Global Filter Bar

The filter bar is the single source of truth for the current view state. It sits at the top of every page. Every widget on the page reflects the active filters.

**Layout:**
```
[Account ▾] [Region ▾] [Service ▾] [Svc Family ▾] [Team ▾] [Product ▾] [Env ▾] ... [✕ Clear all]
```

- One chip per dimension (built-in or tag-based).
- Unset chips show the dimension label, muted style.
- Active chips show the selected value, highlighted.
- Clicking an unset chip opens a dropdown with distinct values, sorted by cost descending.
- **Dropdown values cascade**: computed from currently filtered data, so picking Team narrows the Service dropdown.
- Active chips can change value or clear.

### Three Ways to Set a Filter

1. **Click a chip** → dropdown → select.
2. **Click a widget element** (pie slice, bar segment, bubble) → entity pop-up.
3. **Click a row in the breakdown table** → set ALL dimension chips for that row at once.

### Entity Pop-Up

When a user clicks any widget element, a side panel opens showing:

- Entity name + total cost for the period.
- Mini histogram: daily trend.
- Top 5 sub-items.

Actions:
- **"Set as filter"** — closes the pop-up, sets the chip, page updates.
- **"Open full view"** — navigates to entity detail.
- **"✕ Close"** — dismisses without changing state.

### Table Row Click (Precision Zoom)

Breakdown table rows are intersections of multiple dimensions. Clicking a row sets ALL chips at once, snapping the page to that exact slice. The user then removes individual chips to broaden the view ("Is this EC2 spike just core-banking, or all teams?" → remove the Team chip).

### Table Cell Click

Individual cells in dimension columns open the entity pop-up for that one value (same UX as clicking a pie slice).

### Default View (Pre-Configuration)

On first launch after sync, before any concepts are configured, the overview page shows:

**Always-available widgets** (built-in dimensions only):
- Summary card.
- Histogram (no stacking).
- Distribution charts: account, service, region.
- Breakdown table.

**Concept widgets (grayed/disabled):**
Three placeholder widget areas, visually present but dimmed, each pointing to the Dimensions Editor for activation:

- **Owner widget**: "Configure an ownership dimension to see cost by team. Open the Dimensions Editor."
- **Product widget**: "Configure a product dimension to see cost by application or service."
- **Environment widget**: "Configure an environment dimension to filter by prod/staging/dev."

As concepts are configured, these widgets activate.

---

## UI Design Principles

- **Desktop-native feel**: not a web app in a wrapper. Window resizing, keyboard shortcuts, fast navigation.
- **Data-dense**: tables and charts maximize information density. No oversized cards or excessive whitespace.
- **Progressive disclosure**: overview → drill-down → entity detail. Never dump everything at once.
- **Instant feedback**: queries should feel fast (sub-second cached, 1–3 seconds uncached on a 7GB dataset).
- **Dark mode default**, light mode available.
- **Colorblind-friendly**: three palettes (standard, vivid, colorblind-safe), picked in Settings, persisted in preferences.

### Frontend Stack

| Library | Purpose |
|---------|---------|
| React 19 | UI framework |
| shadcn/ui + Radix primitives | Component library (copy-paste, fully owned) |
| Tailwind CSS v4 | Styling with design tokens |
| visx (Airbnb) | Charts — D3 primitives as React components |
| TanStack Table | Headless table with virtual scrolling (Maybe Later — currently using ad-hoc tables) |
| Framer Motion | Subtle animations |
| Lucide React | Icons |
| `class-variance-authority` + `clsx` + `tailwind-merge` | Style composition |

### Color System

**Semantic colors (CSS variables):**
- `--bg-primary`, `--bg-secondary`, `--bg-tertiary`
- `--text-primary`, `--text-secondary`, `--text-muted`
- `--border`, `--border-subtle`
- `--accent` (teal/emerald)
- `--positive` / `--negative`
- `--warning`

**Chart palettes** (`packages/ui/src/lib/palette.ts`): standard (20 colors), vivid (the same 20 hue families at full saturation) and colorblind-safe (12), each with a step per theme. Slot k keeps its hue family on both cards (within about 25°), so a series stays recognizable when the theme or the standard/vivid choice flips.

| Palette | Every pair at (OKLab ΔE ×100) | Under protanopia / deuteranopia | Contrast on its card |
|---|---|---|---|
| `PALETTE_STANDARD` (dark) | ≥ 14.5 | — | ≥ 3:1 |
| `PALETTE_STANDARD_LIGHT` | ≥ 13 | — | ≥ 3:1 |
| `PALETTE_VIVID` (dark) | ≥ 11.5 | — | ≥ 3:1 |
| `PALETTE_VIVID_LIGHT` | ≥ 13 | — | ≥ 3:1 |
| `PALETTE_COLORBLIND` (dark) | ≥ 14.7 | ≥ 7.9 | ≥ 3:1 |
| `PALETTE_COLORBLIND_LIGHT` | ≥ 14.7 | ≥ 7.9 | ≥ 3:1 |

**Series colors follow the entity, not its rank.** A series takes the palette slot its name hashes to; when a costlier series in the same chart holds that slot, it takes the next free one. A chart's top series therefore get distinct colors, and since a series' color depends only on the series that outrank it, every widget over the same range and filters paints a shared series alike. Series ranked past the palette are drawn in a neutral gray, and the pie's folded "Other" in a darker one. Hashing can put any two colors side by side, so every pair has to stay distinguishable (`palette.test.ts` holds the floors above). ΔE still rates two shades of one hue (a purple and a bright purple) as distinct when people read them as one color, so the assignment also keeps a chart's top series in different hue families: a slot too close to a color the chart already uses, under a distance that counts hue differences twice, passes to the next one. That keeps the top 7 series of any chart in different families (6 on the light card, 3 to 4 colorblind). Twenty colors is about as many as a dark card fits; the light card's 3:1 contrast leaves only the darker half of the gamut, so pairs sit closer there. The colorblind pair was chosen for both themes at once.

---

## Setup Requirements for Users

Before using CostGoblin:

1. **AWS FOCUS 1.2 Data Export configured** — Parquet format, exported to S3.
2. **Cost allocation tags activated** — in AWS Billing → Cost Allocation Tags.
3. **IAM permissions** — the AWS profile needs:
   - `s3:ListBucket`, `s3:GetObject` on the export bucket(s)
   - For AWS Organizations sync (optional but recommended): `organizations:List*`, `organizations:Describe*` on the management or delegated-admin account
   - For Cost Optimization Hub sync (optional): `cost-optimization-hub:List*` (or use the exported Parquet via S3)
   - For the setup wizard's optional "File it for me" backfill request: `support:CreateCase` in the account that owns the exports, on a Business, Enterprise On-Ramp or Enterprise support plan
4. **Install CostGoblin** — download the app, run the setup wizard, point it at the bucket.

---

## Engineering Standards

### TypeScript Strictness

The strictest possible TypeScript configuration. No escape hatches.

**tsconfig base:**
```json
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "forceConsistentCasingInFileNames": true,
    "verbatimModuleSyntax": true
  }
}
```

**Banned patterns (enforced by ESLint):**
- `any` type
- `@ts-ignore` and `@ts-expect-error`
- `as` type assertions (use type guards / discriminated unions)
- Non-null assertions (`!`)
- `eslint-disable` comments
- Implicit `any` in callbacks
- `console.log` (use the structured logger)

**Domain types use branded types** to prevent misuse:

```typescript
type Brand<T, B extends string> = T & { readonly __brand: B };

export type DimensionId = Brand<string, 'DimensionId'>;
export type EntityRef = Brand<string, 'EntityRef'>;
export type TagValue = Brand<string, 'TagValue'>;
export type Dollars = Brand<number, 'Dollars'>;
export type DateString = Brand<string, 'DateString'>;
```

Brand constructors (`asDimensionId`, `asEntityRef`, etc.) are exported. Internal code should call these — not `as DimensionId`.

**State uses discriminated unions** — no impossible states:

```typescript
type QueryState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error };

type SyncStatus =
  | { status: 'idle'; lastSync: Date | null }
  | { status: 'syncing'; phase: SyncPhase; progress: number; filesTotal: number; filesDone: number }
  | { status: 'completed'; lastSync: Date; filesDownloaded: number }
  | { status: 'failed'; error: Error; lastSync: Date | null };
```

**Wire-data validation:** anything crossing a trust boundary (JSON.parse, IPC, S3 manifest) must be validated by a type guard or codec — no `JSON.parse(x) as T`.

### Linting

- `@typescript-eslint/strict-type-checked`
- `@typescript-eslint/no-explicit-any`: error
- `@typescript-eslint/no-unsafe-assignment`: error
- `@typescript-eslint/no-unsafe-member-access`: error
- `@typescript-eslint/no-non-null-assertion`: error
- `no-console`: error

**Formatting:** Biome — configured once, not debated.

**The rule:** if the linter fights you, the design is wrong. Fix the design.

---

## Testing Strategy

### Principles

- Every module is testable in isolation — no test requires Electron, real S3, or user interaction.
- Full suite under 30 seconds.
- Test fixtures are deterministic and committed.
- The `CostApi` interface is the testing boundary between core and UI.

### Test Fixtures

```
packages/core/src/__fixtures__/
  generate.ts                  # Reads profile.json, writes synthetic Parquet
  profile.json                 # Statistical fingerprint of real data (committed)
  synthetic/
    aws/
      raw/
        daily-2026-01/data.parquet
        daily-2026-02/data.parquet
        hourly-2026-02/data.parquet
  config/
    costgoblin.yaml
    dimensions.yaml
    org-tree.yaml
```

Real company data lives in `data/raw/` — never committed (gitignored + pre-commit guard). The profile is committed; synthetic data is generated deterministically (seeded random) so output stays stable across machines.

### Layer 1: Core Logic (Vitest)

Pure functions: config loader, tag normalizer, alias resolver, org-tree traversal, cost math, query-builder, cache.

### Layer 2: DuckDB Queries (Vitest)

Real DuckDB queries against the synthetic Parquet fixtures. Shared instance per suite. Tests run in milliseconds.

### Layer 3: React Components (Vitest + React Testing Library)

Components tested against `MockCostApi`. No Electron, no DuckDB, no fs.

### Layer 4: Electron E2E (Playwright)

Full app launch with `--fixture-mode` pointing at fixture data. Slower (seconds). Run before commits and in CI.

### Coverage Floor

- **Sync engine** (currently 0 tests) — must reach meaningful coverage in v1.
- **Config validator** — must cover every error path.
- **AWS Org client** — at minimum a contract test against a recorded fixture.
- **UI L3 tests** — must include error states and empty states, not just happy-path renders.

---

## Development Pipeline

### The Feedback Loop

Single verification command:

```bash
npm run check
# 1. tsc --noEmit per package
# 2. eslint packages/*/src/
# 3. vitest run
```

Per-package:

```bash
cd packages/core && npm run check
cd packages/ui && npm run check
cd packages/desktop && npm run check && npm run dev
```

### Workflow

1. Read the relevant spec section.
2. Write types first (interfaces, branded types, discriminated unions).
3. `tsc --noEmit` → fix type errors.
4. Write tests for expected behavior.
5. `vitest run <test-file>` → see them fail.
6. Implement.
7. `vitest run <test-file>` → see them pass.
8. `npm run check` → full verification.
9. UI work: `npm run dev` for visual verification.

### Pre-Commit Hook

`.husky/pre-commit` blocks `data/raw/` files and runs `npm run check`. No broken code enters the repo.

---

## Technical Notes

### DuckDB Query Pattern

```typescript
const team = tagSqlColumn({ tagName: 'team' }); // tag_team_<hash>, not the tag_team id
const sql = `
  SELECT
    ${team} AS entity,
    SUM(cost) AS total_cost,
    SUM(CASE WHEN service = 'AmazonEC2' THEN cost ELSE 0 END) AS ec2_cost,
    SUM(CASE WHEN service = 'AmazonRDS' THEN cost ELSE 0 END) AS rds_cost
  FROM read_parquet('${dataDir}/${providerName}/raw/daily-*/*.parquet')
  WHERE usage_date BETWEEN ? AND ?
  GROUP BY ${team}
  ORDER BY total_cost DESC
`;
```

DuckDB reads Parquet directly with glob patterns. No import step.

> **v1 hardening:** the query builder currently interpolates several values into the SQL string. Migrate user-controlled values (date ranges, dimension/tag values, `dataDir`) to `?` parameters where DuckDB supports them; for identifiers that can't be parameterized, validate them against allow-lists derived from the dimensions config.

### Org Tree Rollup

For virtual nodes, the query expands to all descendant real nodes:

```typescript
function getDescendantTagValues(node: OrgNode): string[] {
  if (!node.virtual) return [node.name, ...(node.children ?? []).flatMap(getDescendantTagValues)];
  return (node.children ?? []).flatMap(getDescendantTagValues);
}
```

### Tag Normalization Pipeline

Applied at query time (in SQL CASE expressions):

```
"Core_Banking" → lowercase-kebab → "core-banking"
"prod"         → lowercase       → alias lookup → "production"
```

When the configured tag is missing on a row and a `fallbackTag` is set, the query joins the AWS-Org account-tags table by `account_id` to fill the value. If still missing, `missingValueTemplate` is used (e.g., `no-team-{accountId}`).

### Electron IPC Bridge

```typescript
// packages/plugins/src/budgets/api.ts
export const budgetsChannels = {
  getBudgets: { channel: 'budgets:get', args: 0 },
  // ...
} satisfies ChannelMap<BudgetsApi>;

// preload/preload.ts — every mapped method is one ipcRenderer.invoke of its channel
const api: CostApi = { ...bridge(invoke, COST_API_CHANNELS), /* subscriptions, cancel */ };
contextBridge.exposeInMainWorld('costgoblin', api);

// renderer
const result = await window.costgoblin.queryCosts(params);
// — but the renderer never reaches for `window.costgoblin` directly;
//   it uses the `useCostApi()` context so component tests can swap MockCostApi.
```

---

## Resolved Design Decisions

### Tag Normalization: At Query Time

Aliases and normalization rules are applied in SQL WHERE clauses and GROUP BY expressions, not during sync.

- Sync downloads raw Parquet as-is.
- Changing an alias takes effect on the next query — no re-sync.
- No doubled storage from maintaining raw + normalized copies.
- Slight query overhead from CASE/COALESCE — negligible on local DuckDB.

### Sync Layout: Per-Period, No Repartitioning

CostGoblin downloads the export's Parquet directly into `{providerName}/raw/{tier}-{period}/` and queries them as-is via `read_parquet('.../raw/daily-*/*.parquet')` glob patterns. No staging, no DuckDB-side rewrite.

**Why no repartitioning:**
- DuckDB pushes date filters down to row groups within Parquet files via column statistics. For typical monthly files (~1GB), filtering "last 7 days" still reads only the relevant row groups, not the full file.
- Downloading raw avoids a CPU-heavy repartition step that would otherwise stall the UI on every sync.
- `aws s3 sync` (subprocess) handles concurrency, retries, partial-file resume, and etag-based incremental updates natively — much better than a hand-rolled S3 client.
- Tag columns are extracted at query time from the FOCUS `Tags` map, with normalization rules and aliases applied in SQL CASE expressions.

### Configuration: App is the Sole Writer

Org-shared YAML and per-user JSON are both written exclusively by the app. No file watcher, no file lock.

**Why no lock:** OS-level file locks fight too many legitimate workflows — git, backup tools (Time Machine, OneDrive), manual recovery if the app is broken, peeking at YAML in an editor, teammates editing the same file in their own checkout while another teammate runs the app.

**Why no watcher:** complicates state management, races with the app's own writes, and the existing in-app editors cover all routine config changes.

**Operational consequence:** if a user edits config externally while the app is running, those edits will be overwritten on the next app-driven save. External edits while the app is closed are loaded normally on next startup. This is the expected and documented behavior.

### Worker Threads — Committed for v1

Today, DuckDB and S3 sync run on the Electron main process. v1 moves them into worker threads. The IPC layer abstraction means the renderer is unaffected by the migration; only `packages/desktop/src/main/` changes.

### Storage Split: Org Config vs. User Preferences

- **Org config** (`config/*.yaml`) is shared across teammates via git. Edits go through the Dimensions Editor.
- **Per-user preferences** (`state/preferences.json`) are machine-local. Edits go through IPC.
- The renderer must not use `localStorage`/`sessionStorage` for any application state. (v1 cleanup task: migrate the theme toggle.)

---

## Test Fixture Generation

### Approach: Profile Real Data, Generate Synthetic

The real company dataset is available locally during development. It is never committed. Instead, it's used to create realistic synthetic fixtures.

**Step 1: Profile** (run once against real data, output committed):

```bash
npx tsx packages/core/src/__fixtures__/generate.ts --profile
```

Reads real Parquet, extracts a statistical fingerprint:
```json
{
  "rowCount": 2400000,
  "dateRange": { "min": "2025-04-01", "max": "2026-03-31" },
  "services": [
    { "name": "AmazonEC2", "costShare": 0.34, "avgDailyCost": 4200 }
  ],
  "accounts": { "count": 12, "topBySpend": 5 },
  "regions": ["eu-central-1", "us-east-1"],
  "tags": {
    "team": { "distinct": 15, "missingPercent": 0.08 },
    "environment": { "distinct": 4, "missingPercent": 0.03 }
  },
  "costDistribution": { "p50": 0.02, "p90": 12.5, "p99": 340.0 }
}
```

**Step 2: Generate** (deterministic, reproducible):

```bash
npx tsx packages/core/src/__fixtures__/generate.ts --generate
```

Synthetic Parquet:
- Service names are real (AmazonEC2 is not sensitive).
- Account IDs randomized (111111111111, 222222222222).
- Tag values fictional (alpha-team, beta-team).
- Cost amounts follow the real distribution shape.
- Missing-tag percentage matches reality.
- ~1000 rows per daily file, ~200 per hourly.
- Seeded random — same seed in, same output out.

**Step 3: Protect real data:**

```gitignore
# /data/.gitignore
*
!.gitkeep
!.gitignore
```

Pre-commit hook additionally blocks `data/raw/`:

```bash
# .husky/pre-commit
if git diff --cached --name-only | grep -q "^data/raw/"; then
  echo "ERROR: Real data files must not be committed"
  exit 1
fi
npm run check
```
