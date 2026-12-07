import { useState, useEffect, useCallback, useId, useLayoutEffect, useMemo, useRef, Profiler } from 'react';
import { CostTrends, WhatChanged, MissingTags, Savings, Commitments, Baselines, Budgets, DataManagement, DimensionsView, CostScopeView, CostScopeLoadError, ExplorerView, CostApiProvider, useCostApi, SetupWizard, ErrorBoundary, CustomView, OVERVIEW_SEED_VIEW, ViewsEditor, ViewsLoadError, UnsavedChangesProvider, useConfirmLeave, useHasUnsavedChanges, PaletteProvider, CommandPalette, CoinRainLoader, Dialog, DialogContent, DialogTitle, DialogDescription, DialogClose, Button, McpView, SharingActiveBanner, QueryEngineNotice, MixedCurrencyNotice, setDisplayCurrency, currencyDisplayKey, SettingsShell, SETTINGS_TABS, isSettingsTabId, WorkspacesView, WorkspaceChip, ConfirmModal, ReleaseNotes, useModalLayerCount, ButtonTooltip } from '@costgoblin/ui';
import type { DigestTarget, NavItem, SettingsTabId } from '@costgoblin/ui';
import type { ChartPalette, CostApi, DataSharingStatus, Dimension, FilterMap, SyncStatus, ViewsConfig, ViewSpec, UpdateStatus, RollupStatus, QueryEngineStatus, BaselineRecomputeStatus, WorkspaceCurrency, WorkspacesInfo } from '@costgoblin/core/browser';
import { asDimensionId, asTagValue, DEFAULT_LAG_DAYS, tagDimColumn } from '@costgoblin/core/browser';
import { Activity, Download, RefreshCw, TrendingUp, Lightbulb, BadgePercent, Tag, Search, Gauge, Wallet, Terminal, RotateCw, Settings, ArrowLeft, GitBranch, GitPullRequest } from 'lucide-react';
import { DebugPanel, useDebugBadge } from './debug-panel.js';
import { DashboardsSidebar, resolveLastDashboard } from './dashboards-sidebar.js';
import { SyncStatusButton, type SyncActivity, type SyncTier } from './top-menu/sync-status-button.js';
import { RollupStatusButton } from './top-menu/rollup-status-button.js';
import { GeneralTab } from './settings/general-tab.js';
import { INITIAL_AUTO_OPEN_MEMORY, INITIAL_UPDATE_VIEW, applyPulledSnapshot, applyPushedStatus, decideUpdateAutoOpen, hasUpdateIndicator, isAnotherModalOpen, keepUpdateModalOpen, settingsGearTab, updateModalHasContent } from './update-view.js';
import type { AutoOpenMemory, UpdateView } from './update-view.js';
import { PerformanceTab } from './settings/performance-tab.js';
import { TelemetryTab } from './settings/telemetry-tab.js';
import { SetupTelemetryStep } from './setup-telemetry-step.js';
import { syncRendererTelemetry } from './telemetry/renderer-telemetry.js';
import { ShareTab } from './settings/share-tab.js';
import { ImportTab } from './settings/import-tab.js';

// ---------------------------------------------------------------------------
// React Profiler — collects render timings when perf mode is active
// ---------------------------------------------------------------------------
const perfEnabled = globalThis.costgoblinPerf !== undefined;
const isDev = globalThis.costgoblinDebug.isDev();
const renderTimings: RenderTiming[] = [];

function formatMemory(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${String(mb)} MB`;
}

function useMemoryMB(): number {
  const [mb, setMb] = useState(0);
  useEffect(() => {
    function update(): void {
      globalThis.costgoblinDebug.getMemoryMB().then(setMb).catch(() => undefined);
    }
    update();
    const id = setInterval(update, 1000);
    return () => { clearInterval(id); };
  }, []);
  return mb;
}

if (perfEnabled) {
  globalThis.__PERF_REACT__ = renderTimings;
}

function onPerfRender(
  id: string,
  phase: 'mount' | 'update' | 'nested-update',
  actualDuration: number,
  baseDuration: number,
  startTime: number,
  commitTime: number,
): void {
  if (perfEnabled) {
    renderTimings.push({ id, phase, actualDuration, baseDuration, startTime, commitTime });
  }
}

function getApi(): CostApi {
  return globalThis.costgoblin;
}

// "View mode" — looking at cost data. Configuration pages deliberately do NOT
// live here: they're "setting mode" (a SettingsTabId rendered in SettingsShell),
// so the compiler makes it impossible to render a config editor in the analysis
// canvas, and a reserved id like 'sync' can never hijack the custom-view path.
type View =
  | { page: 'setup' }
  | { page: 'custom'; viewId: string; initialFilter?: FilterMap }
  | { page: 'trends' }
  // `opened` re-keys the page when a clicked notification names a period
  // while it is already open, so it moves there.
  | { page: 'digest'; target?: DigestTarget; opened?: number }
  | { page: 'missing-tags' }
  | { page: 'savings' }
  | { page: 'commitments' }
  | { page: 'baselines' }
  | { page: 'budgets' }
  | { page: 'explorer' };

interface AnalyticalNavItem {
  readonly id: string;
  readonly label: string;
  /** The header tooltip's one-line explanation. */
  readonly description: string;
  readonly Icon: React.ComponentType<{ size?: number | string }>;
}

const ANALYTICAL_NAV: readonly AnalyticalNavItem[] = [
  { id: 'digest', label: 'Digest', description: 'Unusual days and the biggest moves', Icon: Activity },
  { id: 'trends', label: 'Trends', description: 'Period-over-period changes', Icon: TrendingUp },
  { id: 'savings', label: 'Findings', description: 'Savings recommendations', Icon: Lightbulb },
  { id: 'commitments', label: 'Commitments', description: 'Reservation and savings plan coverage', Icon: BadgePercent },
  { id: 'baselines', label: 'Baselines', description: 'Track drift against a baseline', Icon: Gauge },
  { id: 'budgets', label: 'Budgets', description: 'Monthly budgets against the forecast', Icon: Wallet },
  { id: 'missing-tags', label: 'Tags', description: 'Find untagged spend', Icon: Tag },
  { id: 'explorer', label: 'Explorer', description: 'Inspect the raw billing data', Icon: Search },
];

type SetupCheck =
  | { status: 'checking' }
  | { status: 'needs-setup' }
  | { status: 'telemetry' }
  | { status: 'ready' };

/** A top-bar page button: an icon, which spells out its label while its page
 *  is open. */
function navButtonClass(isActive: boolean): string {
  return [
    'flex items-center rounded-md transition-colors [-webkit-app-region:no-drag]',
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary',
    isActive
      ? 'gap-1.5 px-3 py-1.5 text-sm font-medium bg-bg-tertiary text-text-primary'
      : 'p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary/50',
  ].join(' ');
}

const FALLBACK_VIEWS: ViewsConfig = { views: [OVERVIEW_SEED_VIEW] };

/** views.yaml's dashboards. FALLBACK_VIEWS stands in until they load, and
 *  while they can't: main leaves a file that fails to load as it is, and the
 *  dashboard page shows why until a retry loads it. */
type ViewsState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly config: ViewsConfig }
  | { readonly status: 'failed'; readonly message: string };

/** Whether cost-scope.yaml loads. While it doesn't, main fails every cost
 *  query rather than run one without the user's rules, so the cost pages say
 *  why above their empty widgets until a retry loads it. */
type CostScopeState =
  | { readonly status: 'unchecked' }
  | { readonly status: 'loaded' }
  | { readonly status: 'failed'; readonly message: string };

function SyncAnnouncer({
  syncError,
  syncActivity,
  syncFilesRemaining,
  missingPeriods,
}: Readonly<{
  syncError: string | null;
  syncActivity: SyncActivity;
  syncFilesRemaining: number;
  missingPeriods: number;
}>): React.JSX.Element {
  const errorMessage = syncError === null ? '' : `Sync error: ${syncError}`;

  let statusMessage = '';
  if (syncActivity === 'downloading' && syncFilesRemaining > 0) {
    statusMessage = `Downloading ${String(syncFilesRemaining)} file${syncFilesRemaining === 1 ? '' : 's'}`;
  } else if (syncActivity === 'syncing') {
    statusMessage = 'Checking for updates';
  } else if (syncActivity === 'idle' && missingPeriods > 0) {
    statusMessage = `${String(missingPeriods)} billing period${missingPeriods === 1 ? '' : 's'} not synced`;
  }

  return (
    <>
      <div aria-live="assertive" aria-atomic="true" className="sr-only">
        {errorMessage}
      </div>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {statusMessage}
      </div>
    </>
  );
}

function formatLogTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function stageLabel(stage: 'check' | 'download' | 'install'): string {
  if (stage === 'check') return 'Checking for updates';
  if (stage === 'download') return 'Downloading update';
  return 'Installing update';
}

function ReleaseNotesModal({
  open,
  onOpenChange,
  status,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: UpdateStatus;
}>): React.JSX.Element | null {
  // The App clears `open` whenever this would render nothing
  // (keepUpdateModalOpen), so a later status can't re-mount it open.
  if (!updateModalHasContent(status)) return null;
  if (status.state === 'error') {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Update failed</DialogTitle>
          <DialogDescription>
            {stageLabel(status.stage)} did not complete. You can try again or copy the log below.
          </DialogDescription>
          <div className="mt-3 rounded-md border border-negative/40 bg-negative-muted p-3 text-sm text-text-primary">
            {status.error}
          </div>
          {status.logs.length > 0 && (
            <div className="mt-3">
              <div className="text-xs text-text-secondary mb-1">Recent events</div>
              <pre className="max-h-60 overflow-y-auto rounded-md bg-bg-primary p-3 text-xs text-text-secondary whitespace-pre-wrap break-words">
                {status.logs.map((entry, i) => {
                  let levelClass: string | undefined;
                  if (entry.level === 'error') levelClass = 'text-negative';
                  else if (entry.level === 'warn') levelClass = 'text-warning';
                  return (
                    <div key={`${String(entry.timestamp)}-${String(i)}`} className={levelClass}>
                      [{formatLogTimestamp(entry.timestamp)}] {entry.level.toUpperCase()}: {entry.message}
                    </div>
                  );
                })}
              </pre>
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <DialogClose>
              <Button variant="ghost" size="sm">Close</Button>
            </DialogClose>
            <Button
              size="sm"
              onClick={() => { globalThis.costgoblinUpdate.checkForUpdates().catch(() => undefined); }}
            >
              <RotateCw size={14} className="mr-1.5" />
              Retry
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  const { info } = status;

  let title = 'Update Available';
  if (status.state === 'downloaded') title = 'Ready to Install';
  else if (status.state === 'downloading') title = 'Downloading Update';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>
          {title} &mdash; v{info.version}
        </DialogTitle>
        <DialogDescription>
          Released {info.releaseDate}
        </DialogDescription>
        {status.state === 'downloading' && (
          <div className="mt-3">
            <div className="flex items-center justify-between text-xs text-text-secondary mb-1.5">
              <span className="flex items-center gap-1.5">
                <RefreshCw size={12} className="animate-spin" />
                {status.percent === 0 ? 'Preparing...' : 'Downloading...'}
              </span>
              {status.percent > 0 && <span>{String(status.percent)}%</span>}
            </div>
            <div className="h-2 rounded-full bg-bg-tertiary overflow-hidden">
              <div
                className="h-full rounded-full bg-accent transition-all duration-300"
                style={{ width: `${String(status.percent)}%` }}
              />
            </div>
          </div>
        )}
        {info.releaseNotes !== null && (
          <div
            className="mt-3 max-h-60 overflow-y-auto rounded-md bg-bg-primary p-3 text-sm text-text-secondary prose prose-sm prose-invert max-w-none [&_a]:text-accent [&_a]:underline [&_h2]:text-base [&_h2]:font-semibold [&_h2]:mt-2 [&_h2]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:mt-2 [&_h3]:mb-1 [&_p]:my-1 [&_ul]:my-1 [&_li]:my-0"
          >
            <ReleaseNotes html={info.releaseNotes} />
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <DialogClose>
            <Button variant="ghost" size="sm">Dismiss</Button>
          </DialogClose>
          {status.state === 'available' && (
            <Button
              size="sm"
              onClick={() => {
                globalThis.costgoblinUpdate.downloadUpdate().catch(() => undefined);
              }}
            >
              <Download size={14} className="mr-1.5" />
              Download
            </Button>
          )}
          {status.state === 'downloaded' && (
            <Button
              size="sm"
              onClick={() => { globalThis.costgoblinUpdate.quitAndInstall(); }}
            >
              <RefreshCw size={14} className="mr-1.5" />
              Install and Restart
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Top-level app shell — just establishes the context providers. All the
 *  state + navigation lives in `AppShell` below so it can call
 *  `useConfirmLeave()` from inside the UnsavedChangesProvider. */
export function App(): React.JSX.Element {
  const api = getApi();
  return (
    <ErrorBoundary>
      <CostApiProvider value={api}>
        <UnsavedChangesProvider>
          <AppShell />
        </UnsavedChangesProvider>
      </CostApiProvider>
    </ErrorBoundary>
  );
}

type SyncStatusTuple = readonly [Awaited<ReturnType<CostApi['getAutoSyncStatus']>>, ...SyncStatus[]];

function extractSyncError([autoStatus, ...statuses]: SyncStatusTuple): string | null {
  if (autoStatus.state === 'error') return autoStatus.message;
  const failed = statuses.find(s => s.status === 'failed');
  if (failed?.status === 'failed') return failed.error.message;
  return null;
}

function resolveSyncActivity([autoStatus, ...statuses]: SyncStatusTuple): SyncActivity {
  const isDownloading = statuses.some(s => s.status === 'syncing') || autoStatus.state === 'syncing';
  if (isDownloading) return 'downloading';
  if (autoStatus.state === 'checking') return 'syncing';
  return 'idle';
}

function countFilesRemaining(statuses: readonly SyncStatus[]): number {
  let remaining = 0;
  for (const s of statuses) {
    if (s.status === 'syncing') remaining += s.filesTotal - s.filesDone;
  }
  return remaining;
}

/** How long the shell's missing-periods check can be out before its retry
 *  takes it for hung and starts another. */
const INVENTORY_CHECK_HUNG_MS = 60_000;

const SYNC_TIER_LABELS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'daily', label: 'Daily' },
  { id: 'hourly', label: 'Hourly' },
  { id: 'cost-optimization', label: 'Cost optimization' },
];

function useSyncPolling(
  api: CostApi,
  setupCheck: SetupCheck,
): {
  /** The sync's own failure (auto-sync, or a tier's download) as of the last
   *  poll. Only the poll sets or clears it. */
  pollError: string | null;
  syncActivity: SyncActivity;
  syncFilesRemaining: number;
  syncTiers: readonly SyncTier[];
} {
  const [pollError, setPollError] = useState<string | null>(null);
  const [syncActivity, setSyncActivity] = useState<SyncActivity>('idle');
  const [syncFilesRemaining, setSyncFilesRemaining] = useState(0);
  const [syncTiers, setSyncTiers] = useState<readonly SyncTier[]>([]);

  useEffect(() => {
    if (setupCheck.status !== 'ready') return;
    let cancelled = false;
    async function tick(): Promise<void> {
      try {
        const [autoStatus, daily, hourly, costOpt] = await Promise.all([
          api.getAutoSyncStatus(),
          api.getSyncStatus('daily'),
          api.getSyncStatus('hourly'),
          api.getSyncStatus('cost-optimization'),
        ]);
        if (cancelled) return;
        const tiers: readonly SyncStatus[] = [daily, hourly, costOpt];
        setSyncTiers(SYNC_TIER_LABELS.map((t, i) => ({ id: t.id, label: t.label, status: tiers[i] ?? daily })));
        const tuple: SyncStatusTuple = [autoStatus, daily, hourly, costOpt];
        const errorMsg = extractSyncError(tuple);
        setPollError(errorMsg);
        if (errorMsg !== null) {
          setSyncActivity('idle');
          return;
        }
        setSyncActivity(resolveSyncActivity(tuple));
        setSyncFilesRemaining(countFilesRemaining([daily, hourly, costOpt]));
      } catch { /* transient */ }
    }
    tick().catch(() => undefined);
    const interval = syncActivity === 'idle' ? 10_000 : 2_000;
    const timer = setInterval(() => { tick().catch(() => undefined); }, interval);
    return () => { cancelled = true; clearInterval(timer); };
  }, [api, setupCheck, syncActivity]);

  return { pollError, syncActivity, syncFilesRemaining, syncTiers };
}

/** Poll publisher-side sharing status app-wide so the activity banner can show
 *  on every view while sharing is on. Polls faster when sharing is active (to
 *  keep the live throughput fresh) and backs off when it's off. */
function useDataSharingPolling(api: CostApi, setupCheck: SetupCheck): {
  sharingStatus: DataSharingStatus | null;
  setSharingStatus: React.Dispatch<React.SetStateAction<DataSharingStatus | null>>;
} {
  const [sharingStatus, setSharingStatus] = useState<DataSharingStatus | null>(null);
  const enabled = sharingStatus?.enabled === true;

  useEffect(() => {
    if (setupCheck.status !== 'ready') return undefined;
    let cancelled = false;
    async function tick(): Promise<void> {
      try {
        const status = await api.getDataSharingStatus();
        if (!cancelled) setSharingStatus(status);
      } catch { /* transient */ }
    }
    tick().catch(() => undefined);
    const timer = setInterval(() => { tick().catch(() => undefined); }, enabled ? 2_000 : 10_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [api, setupCheck, enabled]);

  return { sharingStatus, setSharingStatus };
}

const SPLASH_IMAGES = ['splash-1.png', 'splash-2.png', 'splash-3.png', 'splash-4.png', 'splash-5.png', 'splash-6.png', 'splash-7.png', 'splash-8.png', 'splash-9.png', 'splash-10.png'];
const SPLASH_INTERVAL = 500;

function shuffled<T>(arr: readonly T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const a = copy[i];
    const b = copy[j];
    if (a !== undefined && b !== undefined) {
      copy[i] = b;
      copy[j] = a;
    }
  }
  return copy;
}

function dimId(dim: Dimension): string {
  return 'field' in dim ? dim.name : tagDimColumn(dim);
}

// Upper bound on how long the splash waits for the in-memory cost_base to
// build before prewarming dimensions. Gating prewarm on the base keeps its ~8
// filter probes (and the first dashboard queries) off the slow raw-parquet
// path, so they don't pile concurrent full scans onto the materialize. If the
// base isn't ready by then we proceed anyway (probes fall back to raw parquet,
// the prior behavior) rather than hang the splash.
const BASE_READY_TIMEOUT_MS = 90_000;

/** How long the splash waits for the workspace currency. It is read from the
 *  billing files by the query engine, which a rollup build can keep busy: the
 *  app opens without it then, and shows it once it is known. */
const CURRENCY_READY_TIMEOUT_MS = 3_000;

function sameCurrency(a: WorkspaceCurrency, b: WorkspaceCurrency): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function defaultDateRange(): { start: string; end: string } {
  const end = new Date(Date.now() - DEFAULT_LAG_DAYS * 86_400_000);
  const start = new Date(end.getTime() - 30 * 86_400_000);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

function SplashScreen({ step }: Readonly<{ step: string }>): React.JSX.Element {
  const [order] = useState(() => shuffled(SPLASH_IMAGES));
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const rotate = setInterval(() => {
      setIndex(prev => (prev + 1) % SPLASH_IMAGES.length);
    }, SPLASH_INTERVAL);
    return () => { clearInterval(rotate); };
  }, []);

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center [-webkit-app-region:drag]"
      style={{ background: '#0a0a0a' }}
    >
      <div className="relative h-48 w-48 mb-6">
        {order.map((src, i) => (
          <img
            key={src}
            src={src}
            alt=""
            className="absolute inset-0 h-full w-full object-contain drop-shadow-lg transition-opacity duration-200"
            style={{ opacity: i === index ? 1 : 0 }}
          />
        ))}
      </div>
      <h1 className="text-2xl font-bold text-accent tracking-wider mb-1">CostGoblin</h1>
      <p className="text-sm text-text-muted mb-8">{step}</p>
      <div className="w-64">
        <CoinRainLoader height={120} count={6} />
      </div>
    </div>
  );
}

async function prewarmDimensions(
  api: CostApi,
  setSplashStep: (step: string) => void,
): Promise<void> {
  const dims = await api.getDimensions().catch((): Dimension[] => []);
  if (dims.length === 0) return;
  const range = defaultDateRange();
  let done = 0;
  setSplashStep(`Loading dimensions 0/${String(dims.length)}...`);
  await Promise.all(dims.map(async (dim) => {
    await api.getFilterValues(dimId(dim), {}, range, undefined, `splash:warmup:${dimId(dim)}`).catch(() => undefined);
    done++;
    setSplashStep(`Loading dimensions ${String(done)}/${String(dims.length)}...`);
  }));
}

function AppShell(): React.JSX.Element {
  const api = useCostApi();
  const confirmLeave = useConfirmLeave();
  const hasUnsaved = useHasUnsavedChanges();
  const [view, setView] = useState<View>({ page: 'custom', viewId: OVERVIEW_SEED_VIEW.id });
  // `settingsTab === null` ⇒ view mode; a tab id ⇒ setting mode (the full-canvas
  // SettingsShell). Entering settings never touches `view`, so exiting just
  // clears this and the user lands back exactly where they were.
  const [settingsTab, setSettingsTab] = useState<SettingsTabId | null>(null);
  // The dashboard the top bar's Dashboards button reopens. Kept for the
  // session only: until one is opened, the button opens the default.
  const [lastViewId, setLastViewId] = useState<string | null>(null);
  useEffect(() => {
    if (view.page === 'custom') setLastViewId(view.viewId);
  }, [view]);
  // Pinned, the dashboards sidebar keeps its column; unpinned, it shows over
  // the dashboard only when wanted. Saved with the display preferences.
  const [sidebarPinned, setSidebarPinned] = useState(true);
  // The page the unpinned sidebar was shown on: it is open only while that
  // page is, so any navigation (picking a dashboard included) closes it.
  const [sidebarOpenOn, setSidebarOpenOn] = useState<View | null>(null);
  const sidebarOpen = sidebarOpenOn === view;
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const sidebarId = useId();
  const [missingPeriods, setMissingPeriods] = useState(0);
  const [currentMonthUpdating, setCurrentMonthUpdating] = useState(false);
  const [isDark, setIsDark] = useState(true);
  const [palette, setPalette] = useState<ChartPalette>('standard');
  const [defaultViewId, setDefaultViewId] = useState<string>(OVERVIEW_SEED_VIEW.id);
  const [setupCheck, setSetupCheck] = useState<SetupCheck>({ status: 'checking' });
  const [splashStep, setSplashStep] = useState('Connecting...');
  const [viewsState, setViewsState] = useState<ViewsState>({ status: 'loading' });
  const [costScopeState, setCostScopeState] = useState<CostScopeState>({ status: 'unchecked' });
  const { pollError, syncActivity, syncFilesRemaining, syncTiers } = useSyncPolling(api, setupCheck);
  // The missing-periods check's own failure, most often expired credentials.
  // Only that check sets or clears it, so neither source wipes the other's
  // error, and a sign-in error stays up until a check passes.
  const [inventoryError, setInventoryError] = useState<string | null>(null);
  // One indicator, two sources. The check's error goes first: the popover's
  // Retry re-runs that check, so it is the error Retry can clear. The poller's
  // shows once the check passes.
  const syncError = inventoryError ?? pollError;
  const { sharingStatus, setSharingStatus } = useDataSharingPolling(api, setupCheck);
  const [stoppingSharing, setStoppingSharing] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  // The currency the synced files bill in: the sign every amount is shown
  // with (setDisplayCurrency), and the notice for a workspace that mixes two.
  const [currency, setCurrency] = useState<WorkspaceCurrency>({ kind: 'unknown' });
  const [clearingCache, setClearingCache] = useState(false);
  const [reloadConfirmOpen, setReloadConfirmOpen] = useState(false);
  const [workspacesInfo, setWorkspacesInfo] = useState<WorkspacesInfo | null>(null);
  // Workspace a switch has been requested into (chip or palette) — non-null
  // shows the restart confirm.
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  // Name chosen in the setup wizard's welcome step, claimed at completion.
  const pendingWorkspaceNameRef = useRef<string | null>(null);
  // "Run setup again" re-enters the wizard on a configured workspace — the
  // workspace-naming field is only for the true first run.
  const setupRerunRef = useRef(false);
  const inFlightCount = useDebugBadge();
  const [updateView, setUpdateView] = useState<UpdateView>(INITIAL_UPDATE_VIEW);
  const updateStatus = updateView.status;
  // Settings → General → "Update check". Starts at the default (on) until the
  // saved value loads.
  const [checkOnStartup, setCheckOnStartup] = useState(true);
  const [rollupStatus, setRollupStatus] = useState<RollupStatus>({ state: 'idle' });
  const [engineStatus, setEngineStatus] = useState<QueryEngineStatus>({ state: 'running', restartedAt: null, rollupBuildsPaused: false });
  const [baselineStatus, setBaselineStatus] = useState<BaselineRecomputeStatus>({ state: 'idle', lastRun: null });
  const [digestUnseen, setDigestUnseen] = useState(0);
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  const [devBranch, setDevBranch] = useState<string | null>(null);
  const [branchPr, setBranchPr] = useState<BranchPrInfo | null>(null);
  const memoryMB = useMemoryMB();
  const autoOpenRef = useMemo<{ current: AutoOpenMemory }>(() => ({ current: INITIAL_AUTO_OPEN_MEMORY }), []);
  const initialViewSetRef = useRef(false);
  const [headerHeight, setHeaderHeight] = useState(72);

  // Track the actual rendered header height so the debug panel and the
  // settings rail sit flush below it (the sharing banner makes it taller)
  // instead of guessing with a magic top offset. A ref callback, not a mount
  // effect: the header only renders once the splash is gone, and React calls
  // this when it attaches (the cleanup runs when it detaches).
  const measureHeader = useCallback((el: HTMLDivElement | null) => {
    if (el === null) return undefined;
    const update = (): void => { setHeaderHeight(el.offsetHeight); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => { observer.disconnect(); };
  }, []);

  // The page scrolls under the sticky header: keep anything scrolled into view
  // (an editor opened from elsewhere on the page) clear of it.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.scrollPaddingTop = `${String(headerHeight)}px`;
    return () => { root.style.scrollPaddingTop = ''; };
  }, [headerHeight]);

  useEffect(() => {
    globalThis.costgoblinUpdate.getAppVersion().then(setAppVersion).catch(() => undefined);
  }, []);

  // Start renderer-process crash capture when (and only when) crash reports are
  // already opted-in and the main reporter is active. Renderer events forward to
  // main, where they're scrubbed; this never sends anything on its own.
  useEffect(() => {
    api.getTelemetryStatus().then(syncRendererTelemetry).catch(() => undefined);
  }, [api]);

  useEffect(() => {
    globalThis.costgoblinDebug.getGitBranch().then(setDevBranch).catch(() => undefined);
    // Resolved separately (a gh subprocess, ~0.5s) so the branch label never
    // waits on the network — it upgrades to the PR title + link if/when a PR
    // is found.
    globalThis.costgoblinDebug.getBranchPr().then(setBranchPr).catch(() => undefined);
  }, []);

  useEffect(() => {
    // Subscribe BEFORE pulling: IPC is ordered, so any push that lands before
    // the pull resolves is at least as new as the snapshot (applyPulledSnapshot
    // relies on this). The pull recovers a status set before this window
    // subscribed — e.g. the launch-time check finishing while it loaded.
    const unsubscribe = globalThis.costgoblinUpdate.onStatusChanged((status) => {
      setUpdateView(prev => applyPushedStatus(prev, status));
    });
    globalThis.costgoblinUpdate.getStatus()
      .then((snapshot) => { setUpdateView(prev => applyPulledSnapshot(prev, snapshot)); })
      .catch(() => undefined);
    return unsubscribe;
  }, []);

  useEffect(() => {
    globalThis.costgoblinUpdate.getCheckOnStartup().then(setCheckOnStartup).catch(() => undefined);
  }, []);

  useEffect(() => {
    // Pull the current state on mount (a re-roll may already be running before
    // the renderer subscribes), then track transitions via the push channel.
    const apply = (status: RollupStatus): void => {
      setRollupStatus(status);
    };
    globalThis.costgoblinRollup.getStatus().then(apply).catch(() => undefined);
    return globalThis.costgoblinRollup.onStatusChanged(apply);
  }, []);

  useEffect(() => {
    // Subscribe before pulling, as for the update status: IPC is ordered, so
    // a push that lands before the pull resolves is no older than it. The
    // pull recovers a stop from before this window subscribed: one at launch,
    // while the rollup was building.
    const unsubscribe = globalThis.costgoblinEngine.onStatusChanged(setEngineStatus);
    globalThis.costgoblinEngine.getStatus().then(setEngineStatus).catch(() => undefined);
    return unsubscribe;
  }, []);

  // The scan after a sync leaves a count of unusual increases the user has
  // not opened the page for; a clicked notification asks for a period.
  useEffect(() => {
    api.getDigestStatus().then(status => { setDigestUnseen(status.unseen); }).catch(() => undefined);
    return api.subscribeDigest((event) => {
      if (event.type === 'status') {
        setDigestUnseen(event.status.unseen);
        return;
      }
      confirmLeave(() => {
        api.cancelPendingQueries().catch(() => undefined);
        setSettingsTab(null);
        setView({ page: 'digest', target: { granularity: event.granularity, day: event.day }, opened: Date.now() });
      });
    });
  }, [api, confirmLeave]);

  useEffect(() => {
    const apply = (status: BaselineRecomputeStatus): void => { setBaselineStatus(status); };
    globalThis.costgoblinBaselines.getStatus().then(apply).catch(() => undefined);
    return globalThis.costgoblinBaselines.onStatusChanged(apply);
  }, []);

  // Clear the open flag whenever the update modal has nothing to show, so it
  // can only re-open through the decision below (see keepUpdateModalOpen).
  useEffect(() => {
    const next = keepUpdateModalOpen(releaseNotesOpen, updateStatus);
    if (next !== releaseNotesOpen) setReleaseNotesOpen(next);
  }, [releaseNotesOpen, updateStatus]);

  // Every open modal layer (dialogs, the palette, ModalShell modals) — the
  // update modal waits for the last one other than itself to close.
  const modalLayerCount = useModalLayerCount();
  const otherModalOpen = isAnotherModalOpen(modalLayerCount, releaseNotesOpen && updateModalHasContent(updateStatus));

  useEffect(() => {
    if (setupCheck.status !== 'ready') return;
    // Each error episode opens the modal once (a repeated error push won't
    // re-open it after the user closed it; a pulled check error never opens
    // it); an available/downloaded update opens it once per session; neither
    // opens over another modal, and is decided again when that one closes.
    // See decideUpdateAutoOpen.
    const decision = decideUpdateAutoOpen(updateView, autoOpenRef.current, { otherModalOpen });
    autoOpenRef.current = decision.memory;
    if (decision.open) setReleaseNotesOpen(true);
  }, [setupCheck.status, updateView, autoOpenRef, otherModalOpen]);

  // A new sign remounts the views (see the view container), and a remount
  // drops a draft without asking. So an answer that changes the sign is held
  // while the page has unsaved edits, and shown once it has none.
  const hasUnsavedRef = useRef(false);
  const shownCurrencyRef = useRef<WorkspaceCurrency>({ kind: 'unknown' });
  const heldCurrencyRef = useRef<WorkspaceCurrency | null>(null);
  const showCurrency = useCallback((next: WorkspaceCurrency): void => {
    if (hasUnsavedRef.current && currencyDisplayKey(next) !== currencyDisplayKey(shownCurrencyRef.current)) {
      heldCurrencyRef.current = next;
      return;
    }
    heldCurrencyRef.current = null;
    shownCurrencyRef.current = next;
    // Before the state: the views remounted by the new key (see the view
    // container) format their amounts with it.
    setDisplayCurrency(next);
    setCurrency(prev => (sameCurrency(prev, next) ? prev : next));
  }, []);
  // A layout effect, so the ref is right before any check can land.
  useLayoutEffect(() => {
    hasUnsavedRef.current = hasUnsaved;
    const held = heldCurrencyRef.current;
    if (!hasUnsaved && held !== null) showCurrency(held);
  }, [hasUnsaved, showCurrency]);

  // Only the latest check may land, as for the cost scope below. A check that
  // fails keeps the last answer: it says nothing about the files.
  const currencyCheckRef = useRef(0);
  const checkCurrency = useCallback(async (): Promise<void> => {
    const check = ++currencyCheckRef.current;
    try {
      const next = await api.getWorkspaceCurrency();
      if (check === currencyCheckRef.current) showCurrency(next);
    } catch {
      // Nothing to show for it: amounts keep the sign they have.
    }
  }, [api, showCurrency]);

  useEffect(() => {
    async function initialize(): Promise<void> {
      setSplashStep('Checking configuration...');
      const { configured, postSetup } = await api.getSetupStatus();

      if (!configured) {
        setSetupCheck({ status: 'needs-setup' });
        return;
      }

      setSplashStep('Preparing cost data...');
      await api.awaitMaterializedBase(BASE_READY_TIMEOUT_MS);
      // Known before the first view renders, so no amount shows under the
      // wrong sign first. Bounded: a late answer still lands (checkCurrency).
      await Promise.race([
        checkCurrency(),
        new Promise<void>((resolve) => { setTimeout(resolve, CURRENCY_READY_TIMEOUT_MS); }),
      ]);
      // First launch right after the wizard (the relaunch carried a one-shot
      // flag): land on data-sync so a freshly-configured user is guided to sync,
      // rather than dropping them on an empty default dashboard.
      if (postSetup) setSettingsTab('data-sync');
      // Reveal the app as soon as the in-memory base is ready. The dimension
      // filter-value prewarm previously blocked the splash here for ~13s (~8
      // concurrent probes). Run it in the background instead: with cost_base
      // ready those probes hit the in-memory table, and filter dropdowns also
      // load fast on demand — so there's no reason to hold the splash for them.
      setSetupCheck({ status: 'ready' });
      void prewarmDimensions(api, () => undefined);
    }
    initialize().catch(() => undefined);
  }, [api, checkCurrency]);

  useEffect(() => {
    api.getUIPreferences().then(prefs => {
      setIsDark(prefs.theme === 'dark');
      setPalette(prefs.palette);
      setSidebarPinned(prefs.dashboardsSidebarPinned ?? true);
      const defaultId = prefs.defaultViewId ?? OVERVIEW_SEED_VIEW.id;
      setDefaultViewId(defaultId);
      // Only redirect to the configured default once on startup, so that
      // navigating around (or starring a different default mid-session)
      // doesn't yank the user away from the page they're looking at.
      if (!initialViewSetRef.current) {
        initialViewSetRef.current = true;
        setView({ page: 'custom', viewId: defaultId });
      }
    }).catch(() => undefined);
  }, [api]);

  useEffect(() => {
    // The needs-setup render holds for this result (the wizard's naming step
    // depends on it) — on failure fall back to pinned-style info so the app
    // can't hang on the splash screen.
    api.getWorkspaces().then(setWorkspacesInfo).catch(() => {
      setWorkspacesInfo({ mode: 'pinned', active: null, workspaces: [] });
    });
  }, [api]);

  const applyViews = useCallback((cfg: ViewsConfig): void => {
    const resolved = cfg.views.length > 0 ? cfg : FALLBACK_VIEWS;
    setViewsState({ status: 'loaded', config: resolved });
    setView(prev => {
      if (prev.page !== 'custom') return prev;
      const exists = resolved.views.some(v => v.id === prev.viewId);
      const firstId = resolved.views[0]?.id;
      return exists || firstId === undefined ? prev : { page: 'custom', viewId: firstId };
    });
  }, []);

  const loadViews = useCallback(async (): Promise<void> => {
    try {
      applyViews(await api.getViewsConfig());
    } catch (err: unknown) {
      setViewsState({ status: 'failed', message: err instanceof Error ? err.message : String(err) });
    }
  }, [api, applyViews]);

  useEffect(() => {
    if (setupCheck.status !== 'ready') return;
    void loadViews();
  }, [setupCheck, loadViews]);

  const views = viewsState.status === 'loaded' ? viewsState.config : FALLBACK_VIEWS;

  // Only the latest check may land: an older one answering late would bring
  // back the error after a retry, or hide it.
  const costScopeCheckRef = useRef(0);
  const checkCostScope = useCallback(async (): Promise<boolean> => {
    const check = ++costScopeCheckRef.current;
    try {
      await api.getCostScope();
      if (check === costScopeCheckRef.current) setCostScopeState({ status: 'loaded' });
      return true;
    } catch (err: unknown) {
      if (check === costScopeCheckRef.current) setCostScopeState({ status: 'failed', message: err instanceof Error ? err.message : String(err) });
      return false;
    }
  }, [api]);

  // Checked again on each page change (main answers from its cache once the
  // file loads), so a file broken behind a Clear cache, or fixed by hand,
  // shows on the next page.
  useEffect(() => {
    if (setupCheck.status !== 'ready') return;
    void checkCostScope();
  }, [setupCheck, checkCostScope, view, settingsTab, refreshNonce]);

  // Read again on each page change, like the cost scope: a sync or a new
  // provider can change it, and main answers from its index of the files.
  useEffect(() => {
    if (setupCheck.status !== 'ready') return;
    void checkCurrency();
  }, [setupCheck, checkCurrency, view, settingsTab, refreshNonce]);

  async function retryCostScope(): Promise<void> {
    // The page's queries failed on the file: remount it so they run again.
    if (await checkCostScope()) setRefreshNonce(n => n + 1);
  }

  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  function handleToggleTheme() {
    const next = !isDark;
    setIsDark(next);
    api.saveUIPreferences({ theme: next ? 'dark' : 'light', palette, defaultViewId }).catch(() => undefined);
  }

  function handleSetPalette(next: ChartPalette) {
    setPalette(next);
    api.saveUIPreferences({ theme: isDark ? 'dark' : 'light', palette: next, defaultViewId }).catch(() => undefined);
  }

  function handleSetDefaultView(id: string) {
    setDefaultViewId(id);
    api.saveUIPreferences({
      theme: isDark ? 'dark' : 'light',
      palette,
      defaultViewId: id,
    }).catch(() => undefined);
  }

  function handleSetSidebarPinned(pinned: boolean) {
    setSidebarPinned(pinned);
    // Only the pin: echoing the theme or default dashboard from here would
    // write the boot defaults over the saved ones when they failed to load.
    api.saveUIPreferences({ dashboardsSidebarPinned: pinned }).catch(() => undefined);
  }

  function handleCheckForUpdates() {
    globalThis.costgoblinUpdate.checkForUpdates().catch(() => undefined);
  }

  function handleSetCheckOnStartup(next: boolean) {
    const previous = checkOnStartup;
    setCheckOnStartup(next);
    globalThis.costgoblinUpdate.setCheckOnStartup(next).catch(() => {
      // Save failed: undo the optimistic flip, then re-read what's on disk.
      setCheckOnStartup(previous);
      globalThis.costgoblinUpdate.getCheckOnStartup().then(setCheckOnStartup).catch(() => undefined);
    });
  }

  function handleClearCache() {
    if (clearingCache) return;
    setClearingCache(true);
    api.clearAllCaches()
      .catch(() => undefined)
      .finally(() => {
        // Wipe the debug panel's query log too — after clearing the cache,
        // only the queries that the refresh triggers are interesting.
        globalThis.costgoblinDebug.clearLog().catch(() => undefined);
        setClearingCache(false);
        setRefreshNonce(n => n + 1);
      });
  }

  // Numbers each missing-periods check so that only the latest one writes: a
  // slow check started before a sign-in must not overwrite a newer result.
  const inventoryCheckRef = useRef(0);
  // When the latest check started, while it is out (null once it settled),
  // for the retry below. An older check that is still out does not count:
  // its result will be dropped anyway.
  const latestCheckOutSinceRef = useRef<number | null>(null);

  const checkMissingPeriods = useCallback(async (): Promise<void> => {
    if (setupCheck.status !== 'ready') return;
    inventoryCheckRef.current += 1;
    const check = inventoryCheckRef.current;
    latestCheckOutSinceRef.current = Date.now();
    try {
      const [inv, config] = await Promise.all([api.getDataInventory(), api.getConfig()]);
      if (check !== inventoryCheckRef.current) return;
      const retentionDays = config.providers[0]?.sync.daily.retentionDays ?? 365;
      const now = new Date();
      const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
      const cutoffPeriod = `${String(cutoff.getFullYear())}-${String(cutoff.getMonth() + 1).padStart(2, '0')}`;
      const currentPeriod = `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      // "Behind" = no local data ('missing'), or a *closed* month whose remote
      // files changed since we synced ('stale'). The current month is almost
      // always 'stale' (CUR re-publishes all month), so it's surfaced as a soft
      // "updating" note instead of nagging as un-synced — matching the Data &
      // Sync view, which already lists stale periods under "Available".
      const inWindow = inv.periods.filter(p => p.period >= cutoffPeriod);
      const missing = inWindow.filter(p =>
        p.localStatus === 'missing' || (p.localStatus === 'stale' && p.period < currentPeriod)).length;
      setMissingPeriods(missing);
      setCurrentMonthUpdating(inWindow.some(p => p.localStatus === 'stale' && p.period === currentPeriod));
      setInventoryError(null);
    } catch (err: unknown) {
      if (check !== inventoryCheckRef.current) return;
      // Most common cause is expired credentials — surface the message on the
      // sync indicator. Swallowed silently before, which left the user on a
      // screen that looked fine while sync was completely broken.
      setInventoryError(err instanceof Error ? err.message : String(err));
    } finally {
      if (check === inventoryCheckRef.current) latestCheckOutSinceRef.current = null;
    }
  }, [api, setupCheck]);

  // Re-check on view / settings-tab change (leaving the Data & Sync tab after a
  // download must refresh the missing-periods badge), whenever the sync's
  // activity changes (a download starting means the bucket is reachable again,
  // which clears a sign-in renewed outside the app; one ending changes what is
  // missing), and on demand from the sync popover's recheck button.
  useEffect(() => { checkMissingPeriods().catch(() => undefined); }, [checkMissingPeriods, view, settingsTab, syncActivity]);

  // While the check's error stands, run it again at the poller's idle pace:
  // a sign-in renewed elsewhere (a terminal, the Data & Sync tab's own
  // sign-in) then clears without a Retry, and a one-off failure doesn't stick.
  // Never under the latest check while it is out. Each one lists the whole
  // bucket, and a newer check makes an older one's result stale: started every
  // 10 s under checks that take longer, every result would be dropped and the
  // error would never clear. A check out for longer than a minute is taken for
  // hung (the listing has no timeout of its own), so the retry goes on.
  useEffect(() => {
    if (inventoryError === null) return undefined;
    const timer = setInterval(() => {
      const outSince = latestCheckOutSinceRef.current;
      if (outSince !== null && Date.now() - outSince < INVENTORY_CHECK_HUNG_MS) return;
      checkMissingPeriods().catch(() => undefined);
    }, 10_000);
    return () => { clearInterval(timer); };
  }, [inventoryError, checkMissingPeriods]);

  function handleNavClick(id: string) {
    const inSettings = settingsTab !== null;
    const alreadyActive = !inSettings && (view.page === 'custom' ? view.viewId === id : view.page === id);
    if (alreadyActive) return;
    confirmLeave(() => {
      api.cancelPendingQueries().catch(() => undefined);
      setSettingsTab(null);
      switch (id) {
        case 'trends': setView({ page: 'trends' }); break;
        case 'digest': setView({ page: 'digest' }); break;
        case 'missing-tags': setView({ page: 'missing-tags' }); break;
        case 'savings': setView({ page: 'savings' }); break;
        case 'commitments': setView({ page: 'commitments' }); break;
        case 'baselines': setView({ page: 'baselines' }); break;
        case 'budgets': setView({ page: 'budgets' }); break;
        case 'explorer': setView({ page: 'explorer' }); break;
        default:
          // Anything else is a custom view id (every left-nav entry that
          // isn't one of the well-known static analysis pages above).
          setView({ page: 'custom', viewId: id });
      }
    });
  }

  function enterSettings(tab: SettingsTabId) {
    if (settingsTab === tab) return;
    confirmLeave(() => {
      api.cancelPendingQueries().catch(() => undefined);
      setSettingsTab(tab);
    });
  }

  /** Run the current page's queries again, after the query engine dropped
   *  them: a remount, without the cache clear (and rollup rebuild) of a full
   *  reload. Asks first when the page holds unsaved edits. */
  function handleReloadView(done: () => void) {
    confirmLeave(() => {
      setRefreshNonce(n => n + 1);
      done();
    });
  }

  function exitSettings() {
    confirmLeave(() => {
      api.cancelPendingQueries().catch(() => undefined);
      setSettingsTab(null);
    });
  }

  function toggleSettings() {
    // The gear carries only the update dot (sync has its own icon): while the
    // dot shows, opening lands on General, where the update controls are;
    // otherwise on Data & Sync.
    if (settingsTab === null) enterSettings(settingsGearTab(updateStatus));
    else exitSettings();
  }

  // Single entry point for the command palette: routes settings tabs and
  // global actions, falling through to ordinary view navigation.
  function handleCommand(id: string) {
    if (id === 'action:reload') { setReloadConfirmOpen(true); return; }
    if (id === 'workspace:new') { enterSettings('workspaces'); return; }
    if (id.startsWith('workspace:switch:')) {
      setPendingSwitch(id.slice('workspace:switch:'.length));
      return;
    }
    if (id.startsWith('settings:')) {
      const tab = id.slice('settings:'.length);
      if (isSettingsTabId(tab)) enterSettings(tab);
      return;
    }
    handleNavClick(id);
  }

  function handleEntityClick(entity: string, dimension: string) {
    confirmLeave(() => {
      api.cancelPendingQueries().catch(() => undefined);
      setSettingsTab(null);
      const firstId = views.views[0]?.id ?? OVERVIEW_SEED_VIEW.id;
      const initialFilter: FilterMap = { [asDimensionId(dimension)]: [asTagValue(entity)] };
      setView({ page: 'custom', viewId: firstId, initialFilter });
    });
  }

  // Finishing the wizard restarts the app. Telemetry choices can only arm at
  // boot (before Electron's `ready` event), and a clean restart also avoids the
  // in-place data reload after a config rewrite (which otherwise cancels the
  // in-flight rollup rebuild and looks like a freeze). After relaunch, the normal
  // startup flow re-checks setup and materialises data.
  function handleSetupComplete() {
    const chosenName = pendingWorkspaceNameRef.current;
    if (chosenName !== null && workspacesInfo?.mode === 'workspace' && chosenName !== workspacesInfo.active) {
      // Claims the chosen name for the initial workspace (dir renamed just
      // before the restart), then relaunches with the post-setup flag. If the
      // claim fails, fall back to a plain relaunch — setup itself succeeded.
      api.completeSetup(chosenName).catch(() => { globalThis.costgoblinUpdate.relaunch(true); });
      return;
    }
    // postSetup=true → the next launch resumes on the data-sync screen.
    globalThis.costgoblinUpdate.relaunch(true);
  }

  // Re-run the first-run wizard on demand (Settings → General). The wizard
  // funnels into the telemetry step and then back to the dashboard; existing
  // config is preserved (setup:write-config merges).
  function handleRerunSetup() {
    setupRerunRef.current = true;
    setSettingsTab(null);
    setSetupCheck({ status: 'needs-setup' });
  }

  const viewsReady = viewsState.status !== 'loading';
  const customNav: { id: string; name: string }[] = views.views.map(v => ({ id: v.id, name: v.name }));
  // A dashboard id can name a view that no longer exists (deleted by hand, or a
  // retired built-in the views migration dropped). That view renders the
  // overview, so it counts as the overview for Home, the star and the active
  // item. The saved default preference is left as is.
  function shownViewId(id: string): string {
    return viewsReady && !customNav.some(c => c.id === id) ? OVERVIEW_SEED_VIEW.id : id;
  }
  const homeViewId = shownViewId(defaultViewId);

  const paletteItems: NavItem[] = useMemo(() => [
    ...customNav.map(n => ({ id: n.id, label: n.name, group: 'Dashboards' })),
    ...ANALYTICAL_NAV.map(n => ({ id: n.id, label: n.label, group: 'Analysis' })),
    ...SETTINGS_TABS.map(t => ({ id: `settings:${t.id}`, label: t.label, group: 'Settings', keywords: [...t.keywords] })),
    { id: 'action:reload', label: 'Reload data', group: 'Actions', keywords: ['refresh', 'clear cache'] },
    ...(workspacesInfo?.mode === 'workspace'
      ? [
          ...workspacesInfo.workspaces
            .filter(w => !w.active)
            .map(w => ({ id: `workspace:switch:${w.name}`, label: `Switch to workspace: ${w.name}`, group: 'Workspaces', keywords: ['workspace', 'switch'] })),
          { id: 'workspace:new', label: 'New workspace…', group: 'Workspaces', keywords: ['workspace', 'create'] },
        ]
      : []),
  ], [customNav, workspacesInfo]);

  if (setupCheck.status === 'checking') {
    return <SplashScreen step={splashStep} />;
  }

  if (setupCheck.status === 'needs-setup') {
    // The wizard's shape (naming step, workspace label, jump-back list)
    // depends on the workspaces info — hold on the splash until it arrives
    // so the wizard mounts once, with its final props.
    if (workspacesInfo === null) {
      return <SplashScreen step={splashStep} />;
    }
    // Offer the workspace-name step only on the true first run of a fresh
    // install (initial 'default' workspace, not a settings-triggered re-run,
    // never in pinned/e2e mode).
    const allowNaming = !setupRerunRef.current
      && workspacesInfo.mode === 'workspace'
      && workspacesInfo.active === 'default';
    const otherWorkspaces = workspacesInfo.mode === 'workspace'
      ? workspacesInfo.workspaces.filter(w => !w.active && w.configured).map(w => w.name)
      : [];
    return (
      <SetupWizard
        {...(allowNaming ? { workspaceNaming: { initialName: 'default' } } : {})}
        {...(workspacesInfo.mode === 'workspace' && workspacesInfo.active !== null
          ? { workspaceLabel: workspacesInfo.active }
          : {})}
        {...(otherWorkspaces.length > 0 ? { otherWorkspaces } : {})}
        onComplete={(result) => {
          pendingWorkspaceNameRef.current = result?.workspaceName ?? null;
          setSetupCheck({ status: 'telemetry' });
        }}
      />
    );
  }

  if (setupCheck.status === 'telemetry') {
    return <SetupTelemetryStep onDone={handleSetupComplete} />;
  }

  function activeNavId(): string | null {
    if (settingsTab !== null) return null;
    if (view.page === 'custom') return shownViewId(view.viewId);
    if (view.page === 'trends') return 'trends';
    if (view.page === 'digest') return 'digest';
    if (view.page === 'missing-tags') return 'missing-tags';
    if (view.page === 'savings') return 'savings';
    if (view.page === 'commitments') return 'commitments';
    if (view.page === 'baselines') return 'baselines';
    if (view.page === 'budgets') return 'budgets';
    if (view.page === 'explorer') return 'explorer';
    return null;
  }
  const active = activeNavId();

  function findViewSpec(id: string): ViewSpec | null {
    return views.views.find(v => v.id === id) ?? null;
  }

  function handleStopSharing(): void {
    setStoppingSharing(true);
    api.disableDataSharing()
      .then(result => { if (result.status === 'ok') setSharingStatus(result.sharing); })
      .catch(() => undefined)
      .finally(() => { setStoppingSharing(false); });
  }

  // Render the active settings tab's content. Each config view is mounted lazily
  // (only while its tab is active), so opening Settings doesn't fan out every
  // page's self-fetch at once and view mode no longer pays for their polling.
  function renderSettingsTab(): React.JSX.Element | null {
    switch (settingsTab) {
      case 'general':
        return (
          <GeneralTab
            isDark={isDark}
            onToggleTheme={handleToggleTheme}
            palette={palette}
            onSetPalette={handleSetPalette}
            dashboards={customNav.map(c => ({ id: c.id, name: c.name }))}
            defaultViewId={homeViewId}
            onSetDefaultView={handleSetDefaultView}
            appVersion={appVersion}
            updateStatus={updateStatus}
            updateChecked={updateView.checked}
            checkOnStartup={checkOnStartup}
            onSetCheckOnStartup={handleSetCheckOnStartup}
            onCheckForUpdates={handleCheckForUpdates}
            onShowReleaseNotes={() => { setReleaseNotesOpen(true); }}
            onRerunSetup={handleRerunSetup}
          />
        );
      case 'data-sync':
        return <DataManagement />;
      case 'workspaces':
        return <WorkspacesView onChanged={setWorkspacesInfo} />;
      case 'cost-scope':
        return <CostScopeView onConfigLoaded={() => { setCostScopeState({ status: 'loaded' }); }} />;
      case 'dimensions':
        return <DimensionsView />;
      case 'dashboards':
        return (
          <ViewsEditor
            onConfigLoaded={applyViews}
            onConfigPersisted={(config) => { setViewsState({ status: 'loaded', config }); }}
          />
        );
      case 'share':
        return <ShareTab />;
      case 'import':
        return (
          <ImportTab
            onApplied={() => {
              // The whole org config just changed under the renderer — a full
              // reload re-runs the boot path (setup check, views, dimensions
              // prewarm) so nothing serves stale state.
              globalThis.location.reload();
            }}
          />
        );
      case 'ai-assistant':
        return <McpView />;
      case 'performance':
        return <PerformanceTab />;
      case 'telemetry':
        return <TelemetryTab />;
      case null:
        return null;
    }
  }

  // The build indicator prefers a PR link, falls back to the git branch, then to
  // the app version — rendered as a flat sequence rather than a nested ternary.
  function renderBuildIndicator(): React.JSX.Element | false {
    if (branchPr !== null) {
      return (
        <a
          href={branchPr.url}
          target="_blank"
          rel="noreferrer"
          className="flex min-w-0 max-w-[320px] items-center gap-1 font-medium text-accent hover:underline [-webkit-app-region:no-drag]"
          title={`#${String(branchPr.number)} ${branchPr.title} — open on GitHub`}
        >
          <GitPullRequest size={10} className="shrink-0" />
          <span className="truncate">#{branchPr.number} {branchPr.title}</span>
        </a>
      );
    }
    if (devBranch !== null) {
      return (
        <span className="flex min-w-0 items-center gap-1 font-medium text-accent" title={`Running from git branch ${devBranch}`}>
          <GitBranch size={10} className="shrink-0" />
          <span className="truncate">{devBranch}</span>
        </span>
      );
    }
    return appVersion !== '' && <span className="shrink-0">v{appVersion}</span>;
  }

  return (
    <PaletteProvider palette={palette} theme={isDark ? 'dark' : 'light'}>
      <CommandPalette items={paletteItems} onNavigate={handleCommand} />
      <div className="min-h-screen bg-bg-primary text-text-primary">
        <SyncAnnouncer
          syncError={syncError}
          syncActivity={syncActivity}
          syncFilesRemaining={syncFilesRemaining}
          missingPeriods={missingPeriods}
        />
        {/* Title bar + nav */}
        <div ref={measureHeader} className="sticky top-0 z-50 bg-bg-primary/80 backdrop-blur-sm border-b border-border [-webkit-app-region:drag]">
        {sharingStatus?.enabled === true && (
          <SharingActiveBanner status={sharingStatus} onStop={handleStopSharing} stopping={stoppingSharing} />
        )}
        <QueryEngineNotice
          status={engineStatus}
          onRestart={() => { globalThis.costgoblinEngine.restart().catch(() => undefined); }}
          onResumeRollupBuilds={() => { globalThis.costgoblinEngine.resumeRollupBuilds().catch(() => undefined); }}
          onReload={handleReloadView}
          onOpenPerformance={() => { enterSettings('performance'); }}
        />
        <MixedCurrencyNotice currency={currency} />
        {/* The side columns never shrink below their content, the centre takes
            what is left and truncates. With a plain `1fr auto 1fr` a wide
            centre (a dev build's PR title, a long workspace name) squeezed the
            left column, whose nav then spilled under the centre cell — later
            in the DOM, so it won hit-testing, and a window drag region: nav
            clicks opened the PR link or dragged the window. */}
        <nav className="grid grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center px-4 pt-7 pb-2">
          {settingsTab === null ? (
          <div className="flex items-center gap-3 min-w-0">
          <nav className="flex items-center gap-1" aria-label="Dashboards and analysis">
            {(() => {
              const isActiveDefault = view.page === 'custom' && shownViewId(view.viewId) === homeViewId;
              // Names the dashboard Home opens, which the default setting picks.
              const home = customNav.find(c => c.id === homeViewId);
              return (
                <ButtonTooltip name="Home" description={home === undefined ? 'Your default dashboard' : `Your default dashboard: ${home.name}`}>
                  <button
                    type="button"
                    onClick={() => { handleNavClick(homeViewId); }}
                    className="rounded-md p-1 [-webkit-app-region:no-drag] cursor-pointer"
                    aria-label="Home"
                    aria-current={isActiveDefault ? 'page' : undefined}
                  >
                    <img src="goblin.png" alt="" className="h-7 w-auto object-contain" />
                  </button>
                </ButtonTooltip>
              );
            })()}
            {(() => {
              const isActive = view.page === 'custom';
              // On a dashboard with the sidebar unpinned, the button shows the
              // hidden sidebar instead: the keyboard's way to it.
              const showsSidebar = isActive && !sidebarPinned;
              return (
                <ButtonTooltip name="Dashboards" description={showsSidebar ? 'Show the dashboards list' : 'Open the last dashboard'}>
                  <button
                    ref={sidebarToggleRef}
                    type="button"
                    onClick={() => {
                      if (showsSidebar) setSidebarOpenOn(sidebarOpen ? null : view);
                      else handleNavClick(resolveLastDashboard(lastViewId, customNav, homeViewId));
                    }}
                    className={navButtonClass(isActive)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-expanded={showsSidebar ? sidebarOpen : undefined}
                    aria-controls={showsSidebar ? sidebarId : undefined}
                    aria-label={isActive ? undefined : 'Dashboards'}
                  >
                    <Gauge size={isActive ? 14 : 18} />
                    {isActive && 'Dashboards'}
                  </button>
                </ButtonTooltip>
              );
            })()}
            {ANALYTICAL_NAV.map((item) => {
              const Icon = item.Icon;
              const isActive = active === item.id;
              // New findings wait on the page until it is opened.
              const hasNews = item.id === 'digest' && digestUnseen > 0 && !isActive;
              const inactiveLabel = hasNews ? `${item.label}, new findings` : item.label;
              return (
                <ButtonTooltip key={item.id} name={item.label} description={item.description}>
                  <button
                    type="button"
                    onClick={() => { handleNavClick(item.id); }}
                    className={`relative ${navButtonClass(isActive)}`}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={isActive ? undefined : inactiveLabel}
                  >
                    <Icon size={isActive ? 14 : 18} />
                    {isActive && item.label}
                    {hasNews && <span data-testid="digest-news" className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-accent" />}
                  </button>
                </ButtonTooltip>
              );
            })}
          </nav>
          </div>
          ) : (
            <div className="flex items-center gap-2 [-webkit-app-region:no-drag]">
              <ButtonTooltip name="Done" description="Back to dashboards">
                <button
                  type="button"
                  onClick={exitSettings}
                  className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary"
                  aria-label="Done, return to dashboards"
                >
                  <ArrowLeft size={16} />Done
                </button>
              </ButtonTooltip>
              <span className="text-sm font-medium text-text-primary">Settings</span>
            </div>
          )}
          {/* min-w-0 at every level lets the centre shrink to its track, and
              the clip keeps anything that still overflows from covering the
              side columns. */}
          <div className="flex min-w-0 flex-col items-center justify-center overflow-x-clip px-4">
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <span className="shrink-0 text-sm font-bold text-accent tracking-wider leading-tight">CostGoblin</span>
              {workspacesInfo !== null && (
                <WorkspaceChip
                  info={workspacesInfo}
                  onSwitch={(name) => { setPendingSwitch(name); }}
                  onManage={() => { enterSettings('workspaces'); }}
                />
              )}
            </div>
            <div className="flex min-w-0 max-w-full items-center gap-1.5 text-[10px] text-text-muted">
              {renderBuildIndicator()}
              {isDev && memoryMB > 0 && <span className="shrink-0 whitespace-nowrap">{formatMemory(memoryMB)}</span>}
            </div>
          </div>
          <nav className="flex items-center justify-end gap-1 [-webkit-app-region:no-drag]" aria-label="Sync and settings">
            <ButtonTooltip name="Debug panel" description="Queries and logs">
              <button
                type="button"
                onClick={() => { setDebugOpen(prev => !prev); }}
                className={[
                  'relative rounded-md p-1.5 transition-colors',
                  debugOpen
                    ? 'bg-bg-tertiary text-text-primary'
                    : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
                ].join(' ')}
                aria-label="Debug panel"
                aria-pressed={debugOpen}
              >
                <Terminal size={16} />
                {inFlightCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-white">
                    {String(inFlightCount)}
                  </span>
                )}
              </button>
            </ButtonTooltip>
            <ButtonTooltip name="Reload data" description="Clear cache and refetch">
              <button
                type="button"
                onClick={() => { setReloadConfirmOpen(true); }}
                disabled={clearingCache}
                className={[
                  'rounded-md p-1.5 transition-colors',
                  clearingCache
                    ? 'text-text-muted cursor-wait'
                    : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
                ].join(' ')}
                aria-label="Reload data"
              >
                <RotateCw size={16} className={clearingCache ? 'animate-spin' : undefined} />
              </button>
            </ButtonTooltip>
            <SyncStatusButton
              activity={syncActivity}
              error={syncError}
              filesRemaining={syncFilesRemaining}
              missingPeriods={missingPeriods}
              currentMonthUpdating={currentMonthUpdating}
              tiers={syncTiers}
              inSettingsData={settingsTab === 'data-sync'}
              onManageData={() => { enterSettings('data-sync'); }}
              onRecheck={checkMissingPeriods}
            />
            <RollupStatusButton status={rollupStatus} />
            {(() => {
              // Sync/missing/error now live on the dedicated sync icon; the gear is
              // the Settings entry point and carries only the update dot.
              const showUpdate = hasUpdateIndicator(updateStatus);
              const inSettings = settingsTab !== null;
              return (
                <ButtonTooltip name="Settings" description={showUpdate ? 'Update available' : 'App and workspace settings'}>
                  <button
                    type="button"
                    onClick={toggleSettings}
                    className={[
                      'relative rounded-md p-1.5 transition-colors',
                      inSettings
                        ? 'bg-bg-tertiary text-text-primary'
                        : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
                    ].join(' ')}
                    aria-label="Settings"
                    aria-expanded={inSettings}
                    data-update-available={showUpdate ? 'true' : undefined}
                  >
                    <Settings size={16} className={inSettings ? 'text-accent' : undefined} />
                    {showUpdate && (
                      <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
                    )}
                  </button>
                </ButtonTooltip>
              );
            })()}
          </nav>
        </nav>
      </div>

      {/* View content — wrapped in a keyed container so "clear cache"
          forces every mounted view to remount and refetch. A change of
          currency sign remounts it too: amounts are formatted outside React
          (formatDollars), so nothing else would write them again. That one
          waits for a page with unsaved edits (showCurrency). */}
      <div key={`refresh-${String(refreshNonce)}-${currencyDisplayKey(currency)}`}>
        {settingsTab === null ? (
          <>
            {/* Savings reads recommendations, which no cost scope applies to. */}
            {costScopeState.status === 'failed' && view.page !== 'savings' && (
              <div className="px-6 pt-6">
                <CostScopeLoadError message={costScopeState.message} onRetry={retryCostScope} showOpenFolder />
              </div>
            )}
            {view.page === 'custom' && viewsReady && (() => {
              // shownViewId: a dashboard that no longer exists shows the user's
              // own overview, the one the menu marks active.
              const spec = findViewSpec(shownViewId(view.viewId)) ?? OVERVIEW_SEED_VIEW;
              return (
                <div className="flex items-start">
                  <DashboardsSidebar
                    items={customNav}
                    activeId={spec.id}
                    defaultId={homeViewId}
                    onSelect={handleNavClick}
                    onSetDefault={handleSetDefaultView}
                    topOffset={headerHeight}
                    pinned={sidebarPinned}
                    onPinnedChange={handleSetSidebarPinned}
                    open={sidebarOpen}
                    onOpenChange={(open) => { setSidebarOpenOn(open ? view : null); }}
                    toggleRef={sidebarToggleRef}
                    id={sidebarId}
                  />
                  <div className="min-w-0 flex-1">
                    {viewsState.status === 'failed' && (
                      <div className="px-6 pt-6">
                        <ViewsLoadError message={viewsState.message} onRetry={loadViews} showOpenFolder />
                      </div>
                    )}
                    <Profiler id={`custom:${view.viewId}`} onRender={onPerfRender}>
                      <CustomView spec={spec} headerSubtitle={spec.description ?? 'Cloud spending visibility'} initialFilter={view.initialFilter} rollupStatus={rollupStatus} />
                    </Profiler>
                  </div>
                </div>
              );
            })()}
            {view.page === 'trends' && (
              <Profiler id="trends" onRender={onPerfRender}>
                <CostTrends onEntityClick={handleEntityClick} rollupStatus={rollupStatus} />
              </Profiler>
            )}
            {view.page === 'digest' && (
              <Profiler id="digest" onRender={onPerfRender}>
                <WhatChanged key={view.opened ?? 0} target={view.target} onEntityClick={handleEntityClick} rollupStatus={rollupStatus} />
              </Profiler>
            )}
            {view.page === 'missing-tags' && (
              <Profiler id="missing-tags" onRender={onPerfRender}>
                <MissingTags onEntityClick={handleEntityClick} />
              </Profiler>
            )}
            {view.page === 'savings' && (
              <Profiler id="savings" onRender={onPerfRender}>
                <Savings />
              </Profiler>
            )}
            {view.page === 'commitments' && (
              <Profiler id="commitments" onRender={onPerfRender}>
                <Commitments />
              </Profiler>
            )}
            {view.page === 'baselines' && (
              <Profiler id="baselines" onRender={onPerfRender}>
                <Baselines baselineStatus={baselineStatus} />
              </Profiler>
            )}
            {view.page === 'budgets' && (
              <Profiler id="budgets" onRender={onPerfRender}>
                <Budgets />
              </Profiler>
            )}
            {view.page === 'explorer' && (
              <Profiler id="explorer" onRender={onPerfRender}>
                <ExplorerView />
              </Profiler>
            )}
          </>
        ) : (
          <SettingsShell
            tabs={SETTINGS_TABS}
            activeTab={settingsTab}
            onTabChange={enterSettings}
            topOffset={headerHeight}
          >
            <Profiler id={`settings:${settingsTab}`} onRender={onPerfRender}>
              {renderSettingsTab()}
            </Profiler>
          </SettingsShell>
        )}
      </div>
      {debugOpen && <DebugPanel onClose={() => { setDebugOpen(false); }} topOffset={headerHeight} />}
      {pendingSwitch !== null && (
        <ConfirmModal
          title="Switch workspace"
          message={
            `Switch to workspace "${pendingSwitch}"? CostGoblin will restart.` +
            (syncActivity !== 'idle' ? ' A sync is currently running and will be interrupted.' : '')
          }
          confirmLabel="Switch & Restart"
          onConfirm={() => {
            const name = pendingSwitch;
            setPendingSwitch(null);
            api.switchWorkspace(name).catch(() => undefined);
          }}
          onCancel={() => { setPendingSwitch(null); }}
        />
      )}
      <ReleaseNotesModal open={releaseNotesOpen} onOpenChange={setReleaseNotesOpen} status={updateStatus} />
      <Dialog open={reloadConfirmOpen} onOpenChange={setReloadConfirmOpen}>
        <DialogContent>
          <DialogTitle>Reload data?</DialogTitle>
          <DialogDescription>
            This clears cached query results and refreshes the current view. Any pending queries will be cancelled.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <DialogClose>
              <Button variant="ghost" size="sm">Cancel</Button>
            </DialogClose>
            <Button
              size="sm"
              onClick={() => {
                setReloadConfirmOpen(false);
                handleClearCache();
              }}
            >
              <RotateCw size={14} className="mr-1.5" />
              Reload
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      </div>
    </PaletteProvider>
  );
}
