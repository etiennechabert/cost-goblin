import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CostApi,
  DataInventoryResult,
  DataSharingResult,
  DataSharingStatus,
  QueryEngineStatus,
  SyncStatus,
  UpdateInfo,
  UpdateStatus,
  ViewsConfig,
  WorkspaceCurrency,
  WorkspaceSummary,
  WorkspacesInfo,
} from '@costgoblin/core/browser';
import { asBucketPath, asDateString, asProviderName, GCLOUD_ADC_LOGIN_COMMAND } from '@costgoblin/core/browser';
import { ANALYSIS_PAGES, MockCostApi, setDisplayCurrency } from '@costgoblin/ui';
import { App } from '../renderer/App.js';
import { fakeDebug, fakeEngine, fakeUpdate } from './helpers/renderer-bridges.js';

type User = ReturnType<typeof userEvent.setup>;

// Dashboards without widgets: the shell is under test here, not the charts.
const VIEWS: ViewsConfig = {
  views: [
    { id: 'overview', name: 'Cost Overview', builtIn: true, rows: [] },
    { id: 'teams', name: 'Team costs', rows: [] },
  ],
};

const DEFAULT_WORKSPACE: WorkspaceSummary = { name: 'default', active: true, configured: true, sizeBytes: null, lastUsedAt: null };
const ACME_WORKSPACE: WorkspaceSummary = { name: 'client-acme', active: false, configured: true, sizeBytes: null, lastUsedAt: null };
const ONE_WORKSPACE: WorkspacesInfo = { mode: 'workspace', active: 'default', workspaces: [DEFAULT_WORKSPACE] };
const TWO_WORKSPACES: WorkspacesInfo = { mode: 'workspace', active: 'default', workspaces: [DEFAULT_WORKSPACE, ACME_WORKSPACE] };

const INFO: UpdateInfo = { version: '1.4.0', releaseDate: '2026-01-20', releaseNotes: '<p>Faster sync</p>' };

const IDLE: SyncStatus = { status: 'idle', lastSync: null };

class AppApi extends MockCostApi {
  views: ViewsConfig = VIEWS;
  workspaces: WorkspacesInfo = ONE_WORKSPACE;
  override getViewsConfig(): Promise<ViewsConfig> { return Promise.resolve(this.views); }
  override getWorkspaces(): Promise<WorkspacesInfo> { return Promise.resolve(this.workspaces); }
}

function deferred<T = undefined>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

/** `YYYY-MM` of the month `monthsAgo` before the current one. */
function periodAgo(monthsAgo: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - monthsAgo, 1);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function inventoryOf(periods: DataInventoryResult['periods']): DataInventoryResult {
  return {
    periods,
    totalRemoteSize: 0,
    totalLocalPeriods: 0,
    totalRemotePeriods: periods.length,
    lastSync: null,
    local: { periods: [], diskBytes: 0, oldestPeriod: null, newestPeriod: null },
  };
}

function renderApp(api: MockCostApi): User {
  globalThis.costgoblin = api;
  const user = userEvent.setup();
  render(<App />);
  return user;
}

/** Boot to the default dashboard. */
async function bootApp(api: MockCostApi = new AppApi()): Promise<User> {
  const user = renderApp(api);
  await screen.findByRole('heading', { name: 'Cost Overview' });
  return user;
}

function headerButton(name: string): HTMLButtonElement {
  const el = screen.getByRole('button', { name });
  if (!(el instanceof HTMLButtonElement)) throw new Error(`${name} is not a button`);
  return el;
}

function dashboardsSidebar(): HTMLElement | null {
  return screen.queryByRole('navigation', { name: 'Dashboards' });
}

function sidebarButton(name: string): HTMLElement {
  return within(screen.getByRole('navigation', { name: 'Dashboards' })).getByRole('button', { name });
}

function sidebarRows(): (string | null)[] {
  return within(screen.getByRole('navigation', { name: 'Dashboards' })).getAllByRole('listitem').map(i => i.textContent);
}

async function openSettingsTab(user: User, label: string): Promise<void> {
  if (screen.queryByRole('navigation', { name: 'Settings sections' }) === null) {
    await user.click(headerButton('Settings'));
  }
  const rail = await screen.findByRole('navigation', { name: 'Settings sections' });
  await user.click(within(rail).getByRole('button', { name: label }));
}

async function runCommand(user: User, label: string): Promise<void> {
  await user.keyboard('{Meta>}k{/Meta}');
  await screen.findByPlaceholderText('Type to search...');
  await user.click(screen.getByRole('option', { name: label }));
}

/** The polite live region the shell announces sync progress in. */
function syncAnnouncement(): string {
  const region = document.querySelector('[aria-live="polite"][aria-atomic="true"]');
  return region?.textContent ?? '';
}

function syncErrorAnnouncement(): string {
  const region = document.querySelector('[aria-live="assertive"][aria-atomic="true"]');
  return region?.textContent ?? '';
}

/** jsdom lays nothing out, so every element is 0 px tall. Report `px(element)`
 *  as each element's offsetHeight instead — the shell only measures its header. */
function stubOffsetHeight(px: (element: HTMLElement) => number): void {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return px(this);
  });
}

/** Swap the setup's ResizeObserver, which reports each element once when it is
 *  observed, for one that reports only when the test says the layout changed. */
class ManualResizeObserver implements ResizeObserver {
  static readonly live = new Set<ManualResizeObserver>();
  private readonly callback: ResizeObserverCallback;
  private readonly targets = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ManualResizeObserver.live.add(this);
  }

  observe(target: Element): void { this.targets.add(target); }
  unobserve(target: Element): void { this.targets.delete(target); }
  disconnect(): void {
    this.targets.clear();
    ManualResizeObserver.live.delete(this);
  }

  /** Report every observed element, as a browser does after a layout change. */
  static resizeAll(): void {
    act(() => {
      for (const observer of ManualResizeObserver.live) {
        const entries = [...observer.targets].map(target => ({
          target,
          contentRect: target.getBoundingClientRect(),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        }));
        if (entries.length > 0) observer.callback(entries, observer);
      }
    });
  }
}

function installManualResizeObservers(): void {
  ManualResizeObserver.live.clear();
  vi.stubGlobal('ResizeObserver', ManualResizeObserver);
}

/** The debug panel's distance from the top of the window. */
async function debugPanelTop(): Promise<string> {
  const heading = await screen.findByRole('heading', { name: 'Query Log' });
  // The panel's root is the heading's nearest ancestor positioned by `top`.
  let el: HTMLElement | null = heading;
  while (el !== null && el.style.top === '') el = el.parentElement;
  if (el === null) throw new Error('debug panel root not found');
  return el.style.top;
}

function settingsRailTop(): string {
  return screen.getByRole('navigation', { name: 'Settings sections' }).style.top;
}

describe('App shell — header actions', () => {
  it('reloads data after confirming: clears caches and the query log, and locks the button meanwhile', async () => {
    const api = new AppApi();
    const clearing = deferred();
    const clearAllCaches = vi.spyOn(api, 'clearAllCaches').mockReturnValue(clearing.promise);
    const clearLog = vi.spyOn(fakeDebug, 'clearLog');
    const user = await bootApp(api);

    await user.click(headerButton('Reload data'));
    const dialog = await screen.findByRole('dialog', { name: 'Reload data?' });
    await user.click(within(dialog).getByRole('button', { name: 'Reload' }));

    expect(clearAllCaches).toHaveBeenCalledOnce();
    await waitFor(() => { expect(headerButton('Reload data').disabled).toBe(true); });

    // A second reload while the first runs is ignored.
    await runCommand(user, 'Reload data');
    await user.click(within(await screen.findByRole('dialog', { name: 'Reload data?' })).getByRole('button', { name: 'Reload' }));
    expect(clearAllCaches).toHaveBeenCalledOnce();

    await act(async () => { clearing.resolve(undefined); await clearing.promise; });
    await waitFor(() => { expect(headerButton('Reload data').disabled).toBe(false); });
    expect(clearLog).toHaveBeenCalledOnce();
    expect(await screen.findByRole('heading', { name: 'Cost Overview' })).toBeDefined();
  });

  it('cancelling the reload clears nothing', async () => {
    const api = new AppApi();
    const clearAllCaches = vi.spyOn(api, 'clearAllCaches');
    const user = await bootApp(api);

    await user.click(headerButton('Reload data'));
    const dialog = await screen.findByRole('dialog', { name: 'Reload data?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Reload data?' })).toBeNull(); });
    expect(clearAllCaches).not.toHaveBeenCalled();
  });

  it('toggles the debug panel from the header, and closes it from its own button', async () => {
    const user = await bootApp();

    await user.click(headerButton('Debug panel'));
    expect(headerButton('Debug panel').getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Query Log' })).toBeDefined();

    await user.click(headerButton('Debug panel'));
    expect(screen.queryByRole('heading', { name: 'Query Log' })).toBeNull();

    await user.click(headerButton('Debug panel'));
    await screen.findByRole('heading', { name: 'Query Log' });
    // The panel's icon-only close button is the one without a name.
    await user.click(screen.getByRole('button', { name: '' }));
    expect(screen.queryByRole('heading', { name: 'Query Log' })).toBeNull();
    expect(headerButton('Debug panel').getAttribute('aria-pressed')).toBe('false');
  });

  it('badges the debug button with the IPC calls in flight', async () => {
    fakeDebug.inFlightCount = 4;
    await bootApp();
    await waitFor(() => { expect(headerButton('Debug panel').textContent).toBe('4'); });
  });

  it('sits the debug panel and the settings rail right under the header it measured', async () => {
    // The header mounts only once the splash is gone; 72 px was the guess
    // used when nothing had been measured.
    stubOffsetHeight(() => 60);
    const user = await bootApp();

    await user.click(headerButton('Debug panel'));
    expect(await debugPanelTop()).toBe('60px');

    await openSettingsTab(user, 'Performance');
    expect(settingsRailTop()).toBe('60px');
  });

  it('goes home to the default dashboard, naming it in the tooltip', async () => {
    const user = await bootApp();
    expect(headerButton('Home').getAttribute('aria-current')).toBe('page');
    await user.hover(headerButton('Home'));
    expect(within(await screen.findByRole('tooltip')).getByText('Your default dashboard: Cost Overview')).toBeDefined();
    await user.unhover(headerButton('Home'));

    await runCommand(user, 'Team costs');
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();
    expect(headerButton('Home').getAttribute('aria-current')).toBeNull();

    await user.click(headerButton('Home'));
    expect(await screen.findByRole('heading', { name: 'Cost Overview' })).toBeDefined();
  });

  it('marks the analysis page that is open', async () => {
    const user = await bootApp();
    await user.click(headerButton('Explorer'));
    // The active entry spells out its label, and still explains itself.
    const explorer = await screen.findByRole('button', { name: 'Explorer' });
    await waitFor(() => { expect(explorer.getAttribute('aria-current')).toBe('page'); });
    await user.unhover(explorer);
    await user.hover(explorer);
    expect(within(await screen.findByRole('tooltip')).getByText('Inspect the raw billing data')).toBeDefined();
    expect(headerButton('Trends').getAttribute('aria-current')).toBeNull();
  });

  it('marks the Digest when a scan found news, until the page is opened', async () => {
    const api = new AppApi();
    const user = await bootApp(api);
    expect(screen.queryByTestId('digest-news')).toBeNull();
    act(() => { api.emitDigestEvent({ type: 'status', status: { notificationsEnabled: true, unseen: 2 } }); });
    const entry = await screen.findByRole('button', { name: 'Digest, new findings' });
    expect(within(entry).getByTestId('digest-news')).toBeDefined();

    await user.click(entry);
    expect(await screen.findByRole('heading', { level: 1, name: 'W13 2026' })).toBeDefined();
    // Opening the page tells the main process its findings were seen.
    await waitFor(() => { expect(screen.queryByTestId('digest-news')).toBeNull(); });
    expect(screen.getByRole('button', { name: 'Digest' }).getAttribute('aria-current')).toBe('page');
  });

  it('keeps the Digest apart from the built-in "What changed" dashboard', async () => {
    // The dashboard's id is `what-changed`: a page with the same id took its
    // place when the dashboard was picked in the sidebar.
    const api = new AppApi();
    api.views = { views: [...VIEWS.views, { id: 'what-changed', name: 'What changed', builtIn: true, rows: [] }] };
    const user = await bootApp(api);
    await user.click(sidebarButton('What changed'));
    expect(await screen.findByRole('heading', { name: 'What changed' })).toBeDefined();
    expect(sidebarButton('What changed').getAttribute('aria-current')).toBe('page');
    expect(headerButton('Digest').getAttribute('aria-current')).toBeNull();
    expect(screen.queryByText(/^Unusual days and the biggest moves/)).toBeNull();

    await user.click(headerButton('Digest'));
    expect(await screen.findByText(/^Unusual days and the biggest moves/)).toBeDefined();
    expect(dashboardsSidebar()).toBeNull();
  });

  it('starts with the news a scan left before this window opened', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'getDigestStatus').mockResolvedValue({ notificationsEnabled: true, unseen: 1 });
    await bootApp(api);
    expect(await screen.findByRole('button', { name: 'Digest, new findings' })).toBeDefined();
  });

  it('opens the period a clicked notification names, from any page', async () => {
    const api = new AppApi();
    const user = await bootApp(api);
    await openSettingsTab(user, 'General');
    act(() => { api.emitDigestEvent({ type: 'open', granularity: 'weekly', day: asDateString('2026-03-04') }); });
    expect(await screen.findByRole('heading', { level: 1, name: 'W10 2026' })).toBeDefined();
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
    // A second notification moves the open page to its period.
    act(() => { api.emitDigestEvent({ type: 'open', granularity: 'weekly', day: asDateString('2026-02-18') }); });
    expect(await screen.findByRole('heading', { level: 1, name: 'W8 2026' })).toBeDefined();
  });

  it('opens the Commitments page from the header', async () => {
    const user = await bootApp();
    await user.click(headerButton('Commitments'));
    expect(await screen.findByRole('heading', { name: 'Commitments' })).toBeDefined();
    expect(await screen.findByRole('group', { name: 'Effective savings rate' })).toBeDefined();
    expect(headerButton('Commitments').getAttribute('aria-current')).toBe('page');
  });

  it('falls back to the Cost Overview when the saved default no longer exists', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getUIPreferences').mockResolvedValue({ theme: 'dark', palette: 'standard', defaultViewId: 'deleted-view' });
    const user = renderApp(api);

    expect(await screen.findByRole('heading', { name: 'Cost Overview' })).toBeDefined();
    // A dashboard that no longer exists counts as the overview for Home too.
    expect(headerButton('Home').getAttribute('aria-current')).toBe('page');
    await user.hover(headerButton('Home'));
    expect(within(await screen.findByRole('tooltip')).getByText('Your default dashboard: Cost Overview')).toBeDefined();
  });

  it('falls back to the seed dashboard when none are configured', async () => {
    const api = new AppApi();
    api.views = { views: [] };
    await bootApp(api);
    expect(sidebarRows()).toEqual(['Cost Overview']);
  });

  it('still boots when the dashboards, preferences or update status cannot be read', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'getViewsConfig').mockRejectedValue(new Error('views.yaml is corrupt'));
    vi.spyOn(api, 'getUIPreferences').mockRejectedValue(new Error('ipc down'));
    vi.spyOn(fakeUpdate, 'getStatus').mockRejectedValue(new Error('ipc down'));
    await bootApp(api);

    expect(sidebarRows()).toEqual(['Cost Overview']);
  });

  it('shows the dashboards sidebar only on a dashboard', async () => {
    const user = await bootApp();
    expect(dashboardsSidebar()).not.toBeNull();
    expect(headerButton('Dashboards').getAttribute('aria-current')).toBe('page');

    await user.click(headerButton('Explorer'));
    await waitFor(() => { expect(dashboardsSidebar()).toBeNull(); });
    expect(headerButton('Dashboards').getAttribute('aria-current')).toBeNull();
  });

  it('switches dashboards from the sidebar', async () => {
    const user = await bootApp();
    await user.click(sidebarButton('Team costs'));
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();
    expect(sidebarButton('Team costs').getAttribute('aria-current')).toBe('page');
    expect(sidebarButton('Cost Overview').getAttribute('aria-current')).toBeNull();
  });

  it('the Dashboards button reopens the last dashboard', async () => {
    const user = await bootApp();
    await user.click(sidebarButton('Team costs'));
    await screen.findByRole('heading', { name: 'Team costs' });
    await user.click(headerButton('Trends'));
    await waitFor(() => { expect(dashboardsSidebar()).toBeNull(); });

    await user.click(headerButton('Dashboards'));
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();
  });

  it('the Dashboards button opens the default dashboard first', async () => {
    const user = await bootApp();
    await user.click(headerButton('Trends'));
    await waitFor(() => { expect(dashboardsSidebar()).toBeNull(); });

    await user.click(headerButton('Dashboards'));
    expect(await screen.findByRole('heading', { name: 'Cost Overview' })).toBeDefined();
  });

  it('unpinned, the sidebar stays hidden until the Dashboards button shows it', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getUIPreferences').mockResolvedValue({ theme: 'dark', palette: 'standard', dashboardsSidebarPinned: false });
    const user = await bootApp(api);
    await waitFor(() => { expect(dashboardsSidebar()).toBeNull(); });
    expect(headerButton('Dashboards').getAttribute('aria-expanded')).toBe('false');
    // A hidden element has no accessible name, so find the list by its id.
    const controls = headerButton('Dashboards').getAttribute('aria-controls');
    const controlled = controls === null ? null : document.getElementById(controls);
    expect(controlled?.getAttribute('aria-label')).toBe('Dashboards');
    await user.hover(headerButton('Dashboards'));
    expect(within(await screen.findByRole('tooltip')).getByText('Show the dashboards list')).toBeDefined();

    await user.click(headerButton('Dashboards'));
    expect(headerButton('Dashboards').getAttribute('aria-expanded')).toBe('true');
    await user.click(headerButton('Dashboards'));
    expect(dashboardsSidebar()).toBeNull();
    expect(headerButton('Dashboards').getAttribute('aria-expanded')).toBe('false');

    await user.click(headerButton('Dashboards'));
    await user.click(sidebarButton('Team costs'));
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();
    expect(dashboardsSidebar()).toBeNull();

    // Away from the dashboards, the button still reopens the last one.
    await user.click(headerButton('Trends'));
    expect(headerButton('Dashboards').getAttribute('aria-expanded')).toBeNull();
    await user.click(headerButton('Dashboards'));
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();
    expect(dashboardsSidebar()).toBeNull();
  });

  it('unpinned, the sidebar shown from the left edge is closed again after Settings', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getUIPreferences').mockResolvedValue({ theme: 'dark', palette: 'standard', dashboardsSidebarPinned: false });
    const user = await bootApp(api);
    await waitFor(() => { expect(dashboardsSidebar()).toBeNull(); });
    fireEvent.pointerEnter(screen.getByTestId('dashboards-sidebar-edge'));
    await waitFor(() => { expect(dashboardsSidebar()).not.toBeNull(); });

    // Settings opens over the dashboard, which stays the current page.
    await user.click(headerButton('Settings'));
    await user.click(await screen.findByRole('button', { name: 'Done, return to dashboards' }));
    await screen.findByRole('heading', { name: 'Cost Overview' });
    expect(dashboardsSidebar()).toBeNull();
  });

  it('saves the sidebar\'s pin with the other display preferences', async () => {
    const api = new AppApi();
    const save = vi.spyOn(api, 'saveUIPreferences');
    const user = await bootApp(api);

    // Only the pin: the theme, palette and default dashboard stay as saved.
    await user.click(sidebarButton('Pin sidebar'));
    expect(save).toHaveBeenLastCalledWith({ dashboardsSidebarPinned: false });
    await waitFor(() => { expect(dashboardsSidebar()).toBeNull(); });

    await user.click(headerButton('Dashboards'));
    await user.click(sidebarButton('Pin sidebar'));
    expect(save).toHaveBeenLastCalledWith({ dashboardsSidebarPinned: true });
    expect(dashboardsSidebar()).not.toBeNull();
    expect(headerButton('Dashboards').getAttribute('aria-expanded')).toBeNull();
  });
});

describe('App shell — analysis pages', () => {
  function analysisNav(): HTMLElement {
    return screen.getByRole('navigation', { name: 'Dashboards and analysis' });
  }

  /** A page's header button: named by its label, which it spells out while
   *  its page is open. */
  function pageButton(label: string): HTMLElement {
    return within(analysisNav()).getByRole('button', { name: label });
  }

  function openPage(id: string): Element | null {
    return document.querySelector(`[data-page="${id}"]`);
  }

  it('puts every registered page in the header and the command palette, in the registry\'s order', async () => {
    const user = await bootApp();
    const labels = ANALYSIS_PAGES.map(p => p.label);
    // Home and Dashboards come first.
    const header = within(analysisNav()).getAllByRole('button').slice(2).map(b => b.getAttribute('aria-label'));
    expect(header).toEqual(labels);

    await user.keyboard('{Meta>}k{/Meta}');
    await screen.findByPlaceholderText('Type to search...');
    const group = screen.getByRole('group', { name: 'Analysis' });
    expect(within(group).getAllByRole('option').map(o => o.textContent)).toEqual(labels);
  });

  it('opens every registered page from its header button, and marks it open', async () => {
    const user = await bootApp();
    for (const page of ANALYSIS_PAGES) {
      await user.click(pageButton(page.label));
      await waitFor(() => { expect(openPage(page.id)).not.toBeNull(); });
      expect(pageButton(page.label).getAttribute('aria-current')).toBe('page');
      expect(document.querySelectorAll('[data-page]')).toHaveLength(1);
    }
  });

  it('opens every registered page from the command palette', async () => {
    const user = await bootApp();
    for (const page of ANALYSIS_PAGES) {
      await runCommand(user, page.label);
      await waitFor(() => { expect(openPage(page.id)).not.toBeNull(); });
    }
    // Back to a dashboard: a dashboard id is no page.
    await runCommand(user, 'Team costs');
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();
    expect(document.querySelector('[data-page]')).toBeNull();
  });

  it('says why costs are missing while cost-scope.yaml fails to load, on every page whose data the scope applies to', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'getCostScope').mockRejectedValue(new Error('cost-scope.yaml: unexpected end of stream'));
    const user = await bootApp(api);
    // The load has failed before any page is opened, so a page without the
    // error is one that hides it, whatever the registry's order.
    expect(await screen.findByText('Couldn\'t load your cost scope')).toBeDefined();
    for (const page of ANALYSIS_PAGES) {
      await user.click(pageButton(page.label));
      await waitFor(() => { expect(openPage(page.id)).not.toBeNull(); });
      if (page.appliesCostScope === false) {
        expect(screen.queryByText('Couldn\'t load your cost scope')).toBeNull();
      } else {
        expect(await screen.findByText('Couldn\'t load your cost scope')).toBeDefined();
      }
    }
  });

  it('leaves a page a Google Cloud workspace can\'t serve out of the header, and keeps the others', async () => {
    const api = new AppApi();
    const config = await api.getConfig();
    vi.spyOn(api, 'getConfig').mockResolvedValue({
      ...config,
      providers: [{ name: asProviderName('gcp-main'), type: 'gcp', sync: { daily: { bucket: asBucketPath('gs://bucket/focus'), retentionDays: 365 }, intervalMinutes: 60 } }],
    });
    vi.spyOn(api, 'getCostScope').mockRejectedValue(new Error('cost-scope.yaml: unexpected end of stream'));
    const commitments = vi.spyOn(api, 'queryCommitments');
    const user = await bootApp(api);
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Commitments' })).toBeNull(); });
    expect(screen.queryByRole('button', { name: 'Findings' })).toBeNull();
    expect(commitments).not.toHaveBeenCalled();
    // A page the source serves still says why its costs are missing.
    await user.click(pageButton('Trends'));
    expect(await screen.findByText('Couldn\'t load your cost scope')).toBeDefined();
  });

  it('leaves a page whose plugin is off out of the header', async () => {
    const api = new AppApi();
    api.pluginChoices = { trends: false };
    await bootApp(api);
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Trends' })).toBeNull(); });
    expect(pageButton('Budgets')).toBeDefined();
  });

  it('opens a page whose plugin is off from a notification as the panel that says so, and says nothing of its cost scope', async () => {
    const api = new AppApi();
    api.pluginChoices = { digest: false };
    vi.spyOn(api, 'getCostScope').mockRejectedValue(new Error('cost-scope.yaml: unexpected end of stream'));
    await bootApp(api);
    await waitFor(() => { expect(screen.queryByRole('button', { name: /^Digest/ })).toBeNull(); });
    act(() => { api.emitDigestEvent({ type: 'open', granularity: 'weekly', day: asDateString('2026-03-04') }); });
    const panel = await screen.findByRole('region', { name: 'Digest is not available' });
    expect(panel.textContent).toContain('This plugin is off');
    expect(screen.queryByText('Couldn\'t load your cost scope')).toBeNull();
  });
});

describe('App shell — header tooltips', () => {
  it.each([
    { button: 'Home', name: 'Home', line: 'Your default dashboard: Cost Overview' },
    { button: 'Dashboards', name: 'Dashboards', line: 'Open the last dashboard' },
    { button: 'Trends', name: 'Trends', line: 'Period-over-period changes' },
    { button: 'Findings', name: 'Findings', line: 'Savings recommendations' },
    { button: 'Commitments', name: 'Commitments', line: 'Reservation and savings plan coverage' },
    { button: 'Baselines', name: 'Baselines', line: 'Track drift against a baseline' },
    { button: 'Budgets', name: 'Budgets', line: 'Monthly budgets against the forecast' },
    { button: 'Tags', name: 'Tags', line: 'Find untagged spend' },
    { button: 'Explorer', name: 'Explorer', line: 'Inspect the raw billing data' },
    { button: 'Debug panel', name: 'Debug panel', line: 'Queries and logs' },
    { button: 'Reload data', name: 'Reload data', line: 'Clear cache and refetch' },
    { button: 'Data sync', name: 'Data sync', line: 'Billing data downloads' },
    { button: 'Rollup status', name: 'Rollup', line: 'Pre-aggregated data for fast dashboards' },
    { button: 'Settings', name: 'Settings', line: 'App and workspace settings' },
  ])('names $button and what it does on hover, with no native title', async ({ button, name, line }) => {
    const user = await bootApp();
    expect(headerButton(button).getAttribute('title')).toBeNull();
    await user.hover(headerButton(button));
    const tip = await screen.findByRole('tooltip');
    expect(within(tip).getByText(name)).toBeDefined();
    expect(within(tip).getByText(line)).toBeDefined();
  });

  it('explains Done while Settings is open', async () => {
    const user = await bootApp();
    await openSettingsTab(user, 'Performance');
    const done = headerButton('Done, return to dashboards');
    expect(done.getAttribute('title')).toBeNull();
    await user.hover(done);
    const tip = await screen.findByRole('tooltip');
    expect(within(tip).getByText('Done')).toBeDefined();
    expect(within(tip).getByText('Back to dashboards')).toBeDefined();
  });

  it('pops no tooltip on the button the palette hands focus back to, after a keyboard pick', async () => {
    const user = await bootApp();
    await user.click(headerButton('Explorer'));
    await user.unhover(headerButton('Explorer'));
    expect(document.activeElement).toBe(headerButton('Explorer'));

    await user.keyboard('{Meta>}k{/Meta}');
    await user.type(await screen.findByPlaceholderText('Type to search...'), 'Team costs');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();

    await waitFor(() => { expect(document.activeElement).toBe(headerButton('Explorer')); });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('App shell — reload and startup', () => {
  it('finishes a reload even when clearing the caches fails', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'clearAllCaches').mockRejectedValue(new Error('cache dir locked'));
    const clearLog = vi.spyOn(fakeDebug, 'clearLog');
    const user = await bootApp(api);

    await user.click(headerButton('Reload data'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Reload data?' })).getByRole('button', { name: 'Reload' }));

    await waitFor(() => { expect(clearLog).toHaveBeenCalledOnce(); });
    await waitFor(() => { expect(headerButton('Reload data').disabled).toBe(false); });
  });

  it('rotates the splash artwork while it connects', () => {
    vi.useFakeTimers();
    const api = new AppApi();
    vi.spyOn(api, 'getSetupStatus').mockReturnValue(new Promise(() => undefined));
    renderApp(api);
    const shown = (): string | undefined => [...document.querySelectorAll('img')].find(img => img.style.opacity === '1')?.getAttribute('src') ?? undefined;
    expect(screen.getByText('Checking configuration...')).toBeDefined();
    const first = shown();
    expect(first).toMatch(/^splash-\d+\.png$/);

    act(() => { vi.advanceTimersByTime(500); });

    expect(shown()).toMatch(/^splash-\d+\.png$/);
    expect(shown()).not.toBe(first);
  });

  it('lands on Data & Sync on the first launch after setup', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'getSetupStatus').mockResolvedValue({ configured: true, postSetup: true });
    renderApp(api);
    expect(await screen.findByRole('heading', { name: 'Data Management' })).toBeDefined();
    expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeDefined();
  });

  it('warms every dimension\'s filter values in the background once the app is up', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    const probe = vi.spyOn(asCostApi, 'getFilterValues');
    const dimensions = await api.getDimensions();
    await bootApp(api);

    await waitFor(() => {
      const warmups = probe.mock.calls.filter(call => call[4]?.startsWith('splash:warmup:') === true);
      expect(warmups).toHaveLength(dimensions.length);
    });
    const warmups = probe.mock.calls.filter(c => c[4]?.startsWith('splash:warmup:') === true);
    // One unfiltered probe per dimension, each tagged with the dimension it warms…
    expect(new Set(warmups.map(c => c[0])).size).toBe(dimensions.length);
    for (const [dimension, filters, range, , origin] of warmups) {
      expect(origin).toBe(`splash:warmup:${dimension}`);
      expect(filters).toEqual({});
      // …over the default 30-day window.
      if (range === undefined) throw new Error('warm-up probe without a date range');
      expect(Date.parse(range.end) - Date.parse(range.start)).toBe(30 * 86_400_000);
    }
  });

  it('skips the warm-up when there are no dimensions', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    const listDimensions = vi.spyOn(api, 'getDimensions').mockResolvedValue([]);
    const probe = vi.spyOn(asCostApi, 'getFilterValues');
    await bootApp(api);
    await waitFor(() => { expect(listDimensions).toHaveBeenCalled(); });
    await act(async () => { await listDimensions.mock.results[0]?.value; });
    expect(probe.mock.calls.filter(call => call[4]?.startsWith('splash:warmup:') === true)).toEqual([]);
  });
});

describe('App shell — settings', () => {
  it.each([
    { tab: 'Performance', heading: 'Performance' },
    { tab: 'Telemetry', heading: 'Telemetry' },
    { tab: 'Share', heading: 'Share configuration' },
    { tab: 'Import', heading: 'Import configuration' },
    { tab: 'AI Assistant', heading: 'AI Assistant' },
    { tab: 'Dimensions', heading: 'Dimensions' },
    { tab: 'Dashboards', heading: 'Views' },
    { tab: 'Cost Scope', heading: 'Exclusion rules' },
  ])('opens the $tab tab', async ({ tab, heading }) => {
    const user = await bootApp();
    await openSettingsTab(user, tab);
    expect(await screen.findByRole('heading', { name: heading })).toBeDefined();
  });

  it('reloads the whole renderer once a teammate\'s configuration is imported', async () => {
    const reload = vi.fn();
    // jsdom cannot navigate; the import path only ever calls reload().
    vi.stubGlobal('location', { reload });
    const user = await bootApp();
    await openSettingsTab(user, 'Import');

    await user.click(await screen.findByRole('button', { name: 'Choose bundle file…' }));
    await user.click(await screen.findByRole('button', { name: 'Apply configuration' }));
    await screen.findByText('Configuration applied.');
    expect(reload).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Done' }));

    expect(reload).toHaveBeenCalledOnce();
  });

  it('returns to the dashboards with Done', async () => {
    const user = await bootApp();
    await openSettingsTab(user, 'Performance');
    await screen.findByRole('heading', { name: 'Performance' });

    await user.click(headerButton('Done, return to dashboards'));

    expect(await screen.findByRole('heading', { name: 'Cost Overview' })).toBeDefined();
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
  });

  it('saves the palette and default-dashboard choices made in General', async () => {
    const api = new AppApi();
    const save = vi.spyOn(api, 'saveUIPreferences');
    const user = await bootApp(api);
    await openSettingsTab(user, 'General');

    await user.click(await screen.findByRole('button', { name: 'Colorblind' }));
    expect(save).toHaveBeenLastCalledWith({ theme: 'dark', palette: 'colorblind', defaultViewId: 'overview' });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Default dashboard' }), 'Team costs');
    expect(save).toHaveBeenLastCalledWith({ theme: 'dark', palette: 'colorblind', defaultViewId: 'teams' });

    await user.click(screen.getByRole('button', { name: 'Light' }));
    expect(save).toHaveBeenLastCalledWith({ theme: 'light', palette: 'colorblind', defaultViewId: 'teams' });
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('saves against the light theme and back to the standard palette too', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getUIPreferences').mockResolvedValue({ theme: 'light', palette: 'colorblind', defaultViewId: 'overview' });
    const save = vi.spyOn(api, 'saveUIPreferences');
    const user = await bootApp(api);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    await openSettingsTab(user, 'General');

    await user.click(await screen.findByRole('button', { name: 'Standard' }));
    expect(save).toHaveBeenLastCalledWith({ theme: 'light', palette: 'standard', defaultViewId: 'overview' });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Default dashboard' }), 'Team costs');
    expect(save).toHaveBeenLastCalledWith({ theme: 'light', palette: 'standard', defaultViewId: 'teams' });
  });

  it('keeps a new default dashboard for the session when saving it fails', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'saveUIPreferences').mockRejectedValue(new Error('EROFS: read-only file system'));
    const user = await bootApp(api);
    await openSettingsTab(user, 'General');

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Default dashboard' }), 'Team costs');
    await user.click(headerButton('Done, return to dashboards'));

    await screen.findByRole('heading', { name: 'Cost Overview' });
    await user.hover(headerButton('Home'));
    expect(within(await screen.findByRole('tooltip')).getByText('Your default dashboard: Team costs')).toBeDefined();
    await user.click(headerButton('Home'));
    expect(await screen.findByRole('heading', { name: 'Team costs' })).toBeDefined();
  });

  it('checks for updates from General', async () => {
    const check = vi.spyOn(fakeUpdate, 'checkForUpdates');
    const user = await bootApp();
    await openSettingsTab(user, 'General');

    await user.click(await screen.findByRole('button', { name: 'Check for updates' }));

    expect(check).toHaveBeenCalledOnce();
  });

  it('reverts the update-check preference when saving it fails', async () => {
    vi.spyOn(fakeUpdate, 'setCheckOnStartup').mockRejectedValue(new Error('read-only workspace'));
    const reread = vi.spyOn(fakeUpdate, 'getCheckOnStartup');
    const user = await bootApp();
    await openSettingsTab(user, 'General');
    await screen.findByRole('button', { name: 'Manual only' });
    const readsBefore = reread.mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'Manual only' }));

    await waitFor(() => { expect(screen.getByRole('button', { name: 'Automatic' }).getAttribute('aria-pressed')).toBe('true'); });
    expect(reread).toHaveBeenCalledTimes(readsBefore + 1);
  });

  it('opens the release notes from the General tab', async () => {
    fakeUpdate.snapshot = { status: { state: 'available', info: INFO }, checkedThisSession: true };
    const user = renderApp(new AppApi());
    // The available update prompts once on its own; dismiss that first.
    const prompt = await screen.findByRole('dialog', { name: /Update Available/ });
    await user.click(within(prompt).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });

    // The gear carries the update dot, says so on hover, and lands on General.
    expect(headerButton('Settings').getAttribute('data-update-available')).toBe('true');
    await user.hover(headerButton('Settings'));
    expect(within(await screen.findByRole('tooltip')).getByText('Update available')).toBeDefined();
    await user.click(headerButton('Settings'));
    await user.click(await screen.findByRole('button', { name: 'v1.4.0 available' }));

    expect(await screen.findByRole('dialog', { name: /Update Available — v1.4.0/ })).toBeDefined();
  });

  it('re-runs the setup wizard from General, without the first-run naming step', async () => {
    const user = await bootApp();
    await openSettingsTab(user, 'General');

    await user.click(await screen.findByRole('button', { name: 'Run setup again' }));

    expect(await screen.findByLabelText('Set up from Google Cloud')).toBeDefined();
    expect(screen.queryByLabelText('Workspace name')).toBeNull();
  });
});

describe('App shell — command palette', () => {
  it('opens settings tabs and the workspaces page', async () => {
    const user = await bootApp();

    await runCommand(user, 'Performance');
    expect(await screen.findByRole('heading', { name: 'Performance' })).toBeDefined();

    await runCommand(user, 'New workspace…');
    expect(await screen.findByRole('heading', { name: 'Workspaces' })).toBeDefined();
  });

  it('asks before switching workspace, and restarts into it on confirm', async () => {
    const api = new AppApi();
    api.workspaces = TWO_WORKSPACES;
    const switchWorkspace = vi.spyOn(api, 'switchWorkspace');
    const user = await bootApp(api);

    await runCommand(user, 'Switch to workspace: client-acme');

    expect(await screen.findByText('Switch to workspace "client-acme"? CostGoblin will restart.')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Switch & Restart' }));
    expect(switchWorkspace).toHaveBeenCalledWith('client-acme');
    await waitFor(() => { expect(screen.queryByText(/CostGoblin will restart/)).toBeNull(); });
  });

  it('warns that switching workspace interrupts a running sync', async () => {
    const api = new AppApi();
    api.workspaces = TWO_WORKSPACES;
    api.getSyncStatus = (syncId) => Promise.resolve(syncId === 'daily'
      ? { status: 'syncing', phase: 'downloading', progress: 0.3, filesTotal: 10, filesDone: 3, bytesTotal: 0, bytesDone: 0, message: '' }
      : IDLE);
    const user = await bootApp(api);
    await waitFor(() => { expect(headerButton('Data sync').textContent).toBe('7'); });

    await user.click(screen.getByTestId('workspace-chip'));
    await user.click(screen.getByRole('button', { name: 'client-acme' }));

    expect(await screen.findByText(/A sync is currently running and will be interrupted\./)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => { expect(screen.queryByText(/A sync is currently running/)).toBeNull(); });
  });

  it('manages workspaces from the workspace chip', async () => {
    const api = new AppApi();
    api.workspaces = TWO_WORKSPACES;
    const user = await bootApp(api);

    await user.click(screen.getByTestId('workspace-chip'));
    await user.click(screen.getByRole('button', { name: 'Manage workspaces…' }));

    expect(await screen.findByRole('heading', { name: 'Workspaces' })).toBeDefined();
  });
});

describe('App shell — updates', () => {
  it('prompts for an available update and follows it through download to install', async () => {
    const download = vi.spyOn(fakeUpdate, 'downloadUpdate');
    const install = vi.spyOn(fakeUpdate, 'quitAndInstall');
    const user = await bootApp();

    act(() => { fakeUpdate.statusPushes.emit({ state: 'available', info: INFO }); });
    const available = await screen.findByRole('dialog', { name: /Update Available — v1\.4\.0/ });
    expect(within(available).getByText('Released 2026-01-20')).toBeDefined();
    expect(within(available).getByText('Faster sync')).toBeDefined();
    await user.click(within(available).getByRole('button', { name: 'Download' }));
    expect(download).toHaveBeenCalledOnce();

    act(() => { fakeUpdate.statusPushes.emit({ state: 'downloading', percent: 0, info: INFO }); });
    expect(await screen.findByRole('dialog', { name: /Downloading Update — v1\.4\.0/ })).toBeDefined();
    expect(screen.getByText('Preparing...')).toBeDefined();
    expect(screen.queryByText('0%')).toBeNull();

    act(() => { fakeUpdate.statusPushes.emit({ state: 'downloading', percent: 42, info: INFO }); });
    expect(await screen.findByText('Downloading...')).toBeDefined();
    expect(screen.getByText('42%')).toBeDefined();

    act(() => { fakeUpdate.statusPushes.emit({ state: 'downloaded', info: { ...INFO, releaseNotes: null } }); });
    const ready = await screen.findByRole('dialog', { name: /Ready to Install — v1\.4\.0/ });
    expect(within(ready).queryByText('Faster sync')).toBeNull();
    await user.click(within(ready).getByRole('button', { name: 'Install and Restart' }));
    expect(install).toHaveBeenCalledOnce();
  });

  it.each([
    { stage: 'check' as const, label: 'Checking for updates' },
    { stage: 'download' as const, label: 'Downloading update' },
    { stage: 'install' as const, label: 'Installing update' },
  ])('explains a failed $stage, with its recent events, and retries', async ({ stage, label }) => {
    const retry = vi.spyOn(fakeUpdate, 'checkForUpdates');
    const user = await bootApp();
    const at = (s: number): number => new Date(2026, 0, 15, 9, 5, s).getTime();
    const error: UpdateStatus = {
      state: 'error',
      error: 'net::ERR_INTERNET_DISCONNECTED',
      stage,
      logs: [
        { timestamp: at(7), level: 'info', message: 'Starting' },
        { timestamp: at(8), level: 'warn', message: 'Slow response' },
        { timestamp: at(9), level: 'error', message: 'Timed out' },
      ],
    };

    act(() => { fakeUpdate.statusPushes.emit(error); });

    const dialog = await screen.findByRole('dialog', { name: 'Update failed' });
    expect(within(dialog).getByText(`${label} did not complete. You can try again or copy the log below.`)).toBeDefined();
    expect(within(dialog).getByText('net::ERR_INTERNET_DISCONNECTED')).toBeDefined();
    expect(within(dialog).getByText('[09:05:07] INFO: Starting')).toBeDefined();
    expect(within(dialog).getByText('[09:05:08] WARN: Slow response')).toBeDefined();
    expect(within(dialog).getByText('[09:05:09] ERROR: Timed out')).toBeDefined();

    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('leaves out the event list when a failure logged nothing', async () => {
    await bootApp();
    act(() => { fakeUpdate.statusPushes.emit({ state: 'error', error: 'ENOSPC', stage: 'download', logs: [] }); });
    const dialog = await screen.findByRole('dialog', { name: 'Update failed' });
    expect(within(dialog).queryByText('Recent events')).toBeNull();
  });
});

describe('App shell — workspace currency', () => {
  const USD_AND_EUR: WorkspaceCurrency = {
    kind: 'mixed',
    codes: ['EUR', 'USD'],
    providers: [{ provider: asProviderName('aws-main'), codes: ['USD'] }, { provider: asProviderName('gcp-main'), codes: ['EUR'] }],
  };

  // The sign is module state of the formatter: no test hands it to the next.
  afterEach(() => { setDisplayCurrency({ kind: 'unknown' }); });

  /** Opens Trends and gives back the label of its minimum-change field,
   *  which names the currency sign amounts are written with. */
  async function trendsAmountLabel(user: User): Promise<string | null> {
    await user.click(headerButton('Trends'));
    const field = await screen.findByRole('spinbutton', { name: /^Min(?! %)/ });
    return field.closest('label')?.querySelector('span')?.textContent ?? null;
  }

  it('shows amounts in the currency the files bill in, from the first view on', async () => {
    const api = new AppApi();
    api.workspaceCurrency = { kind: 'single', code: 'EUR' };
    const user = await bootApp(api);
    expect(await trendsAmountLabel(user)).toBe('Min €');
    expect(screen.queryByText(/mixes currencies/)).toBeNull();
  });

  it('says so, and drops the sign, when the workspace mixes currencies', async () => {
    const api = new AppApi();
    api.workspaceCurrency = USD_AND_EUR;
    const user = await bootApp(api);
    expect(await screen.findByText(/This workspace mixes currencies: aws-main bills in USD, gcp-main in EUR\./)).toBeDefined();
    expect(await trendsAmountLabel(user)).toBe('Min amount');
  });

  it('follows a currency that changes under the open app, on the next page', async () => {
    const api = new AppApi();
    const user = await bootApp(api);
    expect(await trendsAmountLabel(user)).toBe('Min $');
    // A sync replaced the files with ones billed in euros.
    api.workspaceCurrency = { kind: 'single', code: 'EUR' };
    await user.click(headerButton('Explorer'));
    await waitFor(async () => { expect(await trendsAmountLabel(user)).toBe('Min €'); });
  });

  it('holds a new sign while the page has unsaved edits, and shows it once they are gone', async () => {
    const api = new AppApi();
    const user = await bootApp(api);
    // The next check answers late and in euros: by then the page it was
    // started for holds a draft, which the remount for a new sign would drop.
    const answer = deferred<WorkspaceCurrency>();
    vi.spyOn(api, 'getWorkspaceCurrency').mockReturnValue(answer.promise);
    await openSettingsTab(user, 'Performance');
    const memoryLimit = async (): Promise<HTMLInputElement> => {
      const field = await screen.findByLabelText('Memory limit (GB)');
      if (!(field instanceof HTMLInputElement)) throw new Error('Memory limit is not an input');
      return field;
    };
    const drafted = await memoryLimit();
    await user.type(drafted, '3');

    await act(async () => { answer.resolve({ kind: 'single', code: 'EUR' }); await Promise.resolve(); });
    expect(await memoryLimit()).toBe(drafted);
    expect(drafted.value).toBe('3');

    // The draft is taken back: nothing is left to lose, so the page is
    // written again, and amounts carry the new sign from here on.
    await user.clear(drafted);
    await waitFor(async () => { expect(await memoryLimit()).not.toBe(drafted); });
    await user.click(screen.getByRole('button', { name: 'Done, return to dashboards' }));
    expect(await trendsAmountLabel(user)).toBe('Min €');
  });

  it('opens with the dollar sign when the currency cannot be read', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'getWorkspaceCurrency').mockRejectedValue(new Error('The query engine was shut down.'));
    const user = await bootApp(api);
    expect(await trendsAmountLabel(user)).toBe('Min $');
  });

  it('opens without the currency when it is slow to come, and takes it when it lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = new AppApi();
    const answer = deferred<WorkspaceCurrency>();
    vi.spyOn(api, 'getWorkspaceCurrency').mockReturnValue(answer.promise);
    renderApp(api);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await screen.findByRole('heading', { name: 'Cost Overview' });
    expect(await trendsAmountLabel(user)).toBe('Min $');

    await act(async () => { answer.resolve({ kind: 'single', code: 'EUR' }); await Promise.resolve(); });
    await waitFor(() => { expect(screen.getByRole('spinbutton', { name: 'Min €' })).toBeDefined(); });
  });
});

describe('App shell — sync status', () => {
  function syncingDaily(filesTotal: number, filesDone: number): (syncId?: string) => Promise<SyncStatus> {
    return (syncId) => Promise.resolve(syncId === 'daily'
      ? { status: 'syncing', phase: 'downloading', progress: 0, filesTotal, filesDone, bytesTotal: 0, bytesDone: 0, message: '' }
      : IDLE);
  }

  it.each([
    { filesTotal: 10, filesDone: 3, announced: 'Downloading 7 files' },
    { filesTotal: 4, filesDone: 3, announced: 'Downloading 1 file' },
  ])('announces "$announced" and badges the sync button', async ({ filesTotal, filesDone, announced }) => {
    const api = new AppApi();
    api.getSyncStatus = syncingDaily(filesTotal, filesDone);
    await bootApp(api);

    await waitFor(() => { expect(syncAnnouncement()).toBe(announced); });
    expect(headerButton('Data sync').textContent).toBe(String(filesTotal - filesDone));
  });

  it('announces a check for new data', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getAutoSyncStatus').mockResolvedValue({ state: 'checking' });
    await bootApp(api);
    await waitFor(() => { expect(syncAnnouncement()).toBe('Checking for updates'); });
  });

  it('surfaces an auto-sync failure on the sync button and to screen readers', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getAutoSyncStatus').mockResolvedValue({ state: 'error', message: 'Rate exceeded', lastRun: null });
    await bootApp(api);

    await waitFor(() => { expect(syncErrorAnnouncement()).toBe('Sync error: Rate exceeded'); });
    expect(headerButton('Data sync').textContent).toBe('!');
  });

  it('surfaces a failed tier download', async () => {
    const api = new AppApi();
    api.getSyncStatus = (syncId) => Promise.resolve(syncId === 'hourly'
      ? { status: 'failed', error: new Error('AccessDenied: hourly bucket'), lastSync: null }
      : IDLE);
    await bootApp(api);
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe('Sync error: AccessDenied: hourly bucket'); });
    expect(headerButton('Data sync').textContent).toBe('!');
  });

  const GCP_SIGN_IN = `GCP credentials are missing or expired. Run: ${GCLOUD_ADC_LOGIN_COMMAND}`;
  const SIGN_IN_ERROR = `Sync error: ${GCP_SIGN_IN}`;

  /** A closed month with no local data, `monthsAgo` before the current one. */
  function gap(monthsAgo: number): DataInventoryResult['periods'][number] {
    return { period: periodAgo(monthsAgo), files: [], totalSize: 0, localStatus: 'missing' };
  }

  it('keeps the poller\'s error on the sync button when a missing-periods check passes', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getAutoSyncStatus').mockResolvedValue({ state: 'error', message: 'Rate exceeded', lastRun: null });
    let inventory = inventoryOf([gap(1)]);
    vi.spyOn(api, 'getDataInventory').mockImplementation(() => Promise.resolve(inventory));
    const user = await bootApp(api);
    await waitFor(() => { expect(syncAnnouncement()).toBe('1 billing period not synced'); });
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe('Sync error: Rate exceeded'); });

    // Every view change checks again. A passing check says nothing about the
    // sync, so the poller's error stays until the poller itself clears it.
    inventory = inventoryOf([gap(1), gap(2)]);
    await user.click(headerButton('Explorer'));
    await waitFor(() => { expect(syncAnnouncement()).toBe('2 billing periods not synced'); });
    expect(syncErrorAnnouncement()).toBe('Sync error: Rate exceeded');
    expect(headerButton('Data sync').textContent).toBe('!');
  });

  it('shows the missing-periods check\'s own error first, and the poller\'s once that check passes', async () => {
    const api = new AppApi();
    const asCostApi: CostApi = api;
    vi.spyOn(asCostApi, 'getAutoSyncStatus').mockResolvedValue({ state: 'error', message: 'Rate exceeded', lastRun: null });
    const inventory = vi.spyOn(api, 'getDataInventory').mockRejectedValue(new Error(GCP_SIGN_IN));
    const user = await bootApp(api);
    // The popover's Retry re-runs the check, so its error is the one shown.
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR); });

    await user.click(headerButton('Data sync'));
    inventory.mockResolvedValue(inventoryOf([]));
    await user.click(await screen.findByRole('button', { name: 'Retry' }));

    await waitFor(() => { expect(syncErrorAnnouncement()).toBe('Sync error: Rate exceeded'); });
  });

  it('keeps a Google sign-in error from the missing-periods check through the sync polls, until a check passes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = new AppApi();
    const asCostApi: CostApi = api;
    const polls = vi.spyOn(asCostApi, 'getAutoSyncStatus');
    const inventory = vi.spyOn(api, 'getDataInventory').mockRejectedValue(new Error(GCP_SIGN_IN));
    const user = await bootApp(api);
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR); });

    // Two idle polls find the sync itself fine; the check, run again while it
    // fails, still fails.
    const pollsBefore = polls.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(polls.mock.calls.length).toBeGreaterThanOrEqual(pollsBefore + 2);
    expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR);

    // The sign-in remedy is still offered; a check passing is what clears it.
    await user.click(headerButton('Data sync'));
    expect(await screen.findByRole('button', { name: 'Open Google Sign-in' })).toBeDefined();
    inventory.mockResolvedValue(inventoryOf([]));
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(''); });
  });

  it('ignores a missing-periods check that finishes after a newer one', async () => {
    const api = new AppApi();
    const checks: { resolve: (inventory: DataInventoryResult) => void; reject: (err: Error) => void }[] = [];
    vi.spyOn(api, 'getDataInventory').mockImplementation(() => new Promise<DataInventoryResult>((resolve, reject) => { checks.push({ resolve, reject }); }));
    const user = await bootApp(api);
    await waitFor(() => { expect(checks.length).toBeGreaterThan(0); });
    const started = checks.length;
    // A view change checks again while the first check is still out.
    await user.click(headerButton('Explorer'));
    await waitFor(() => { expect(checks).toHaveLength(started + 1); });
    const [stale] = checks;
    const latest = checks.at(-1);
    if (stale === undefined || latest === undefined) throw new Error('no checks recorded');

    latest.resolve(inventoryOf([gap(1)]));
    await waitFor(() => { expect(syncAnnouncement()).toBe('1 billing period not synced'); });
    // The first check fails late, with credentials that have since been fixed.
    await act(async () => {
      stale.reject(new Error(GCP_SIGN_IN));
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    });

    expect(syncErrorAnnouncement()).toBe('');
    expect(syncAnnouncement()).toBe('1 billing period not synced');
  });

  it('keeps checking while the missing-periods check fails, so a sign-in renewed elsewhere clears without a Retry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = new AppApi();
    const inventory = vi.spyOn(api, 'getDataInventory').mockRejectedValue(new Error(GCP_SIGN_IN));
    await bootApp(api);
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR); });

    // Signed in from the Data & Sync tab or a terminal; no sync runs.
    inventory.mockResolvedValue(inventoryOf([]));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(''); });
  });

  it('starts no other check under one that is still out, so a check slower than the retry pace still clears its error', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = new AppApi();
    const inventory = vi.spyOn(api, 'getDataInventory').mockRejectedValue(new Error(GCP_SIGN_IN));
    await bootApp(api);
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR); });

    // Signed in again, but listing the bucket now takes longer than the 10 s
    // between two retries.
    const out: ((inventory: DataInventoryResult) => void)[] = [];
    inventory.mockImplementation(() => new Promise<DataInventoryResult>((resolve) => { out.push(resolve); }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(out).toHaveLength(1);

    // Two more retries come due. A check started now would make the one that
    // is out stale, and its result would be dropped: every 10 s, for ever.
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
    expect(out).toHaveLength(1);
    expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR);

    const [finish] = out;
    if (finish === undefined) throw new Error('no check recorded');
    await act(async () => {
      finish(inventoryOf([]));
      await Promise.resolve();
    });
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(''); });
  });

  it('takes a check out for over a minute for hung, and checks again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = new AppApi();
    const inventory = vi.spyOn(api, 'getDataInventory').mockRejectedValue(new Error(GCP_SIGN_IN));
    await bootApp(api);
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR); });

    // The next listing never settles: the bucket listing has no timeout of its own.
    inventory.mockReturnValueOnce(new Promise<DataInventoryResult>(() => undefined));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    const calls = inventory.mock.calls.length;
    // Signed in again meanwhile. Within the minute the retry waits for the hung check.
    inventory.mockResolvedValue(inventoryOf([]));
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    expect(inventory.mock.calls).toHaveLength(calls);
    expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR);

    // Past it, the retry checks again, and that check clears the error.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(''); });
    expect(inventory.mock.calls.length).toBeGreaterThan(calls);
  });

  it('checks again once a sync starts, so a sign-in renewed outside the app clears', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = new AppApi();
    const inventory = vi.spyOn(api, 'getDataInventory').mockRejectedValue(new Error(GCP_SIGN_IN));
    await bootApp(api);
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(SIGN_IN_ERROR); });

    // Signed in from a terminal; the next scheduled sync starts downloading.
    inventory.mockResolvedValue(inventoryOf([]));
    api.getSyncStatus = syncingDaily(10, 3);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

    await waitFor(() => { expect(syncAnnouncement()).toBe('Downloading 7 files'); });
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(''); });
  });

  it('counts closed months with no or outdated local data as not synced', async () => {
    const api = new AppApi();
    vi.spyOn(api, 'getDataInventory').mockResolvedValue(inventoryOf([
      { period: periodAgo(3), files: [], totalSize: 0, localStatus: 'repartitioned' },
      { period: periodAgo(2), files: [], totalSize: 0, localStatus: 'missing' },
      { period: periodAgo(1), files: [], totalSize: 0, localStatus: 'stale' },
      // The open month is always being re-published: "updating", not missing.
      { period: periodAgo(0), files: [], totalSize: 0, localStatus: 'stale' },
    ]));
    const user = await bootApp(api);

    await waitFor(() => { expect(syncAnnouncement()).toBe('2 billing periods not synced'); });
    expect(headerButton('Data sync').textContent).toBe('2');
    await user.click(headerButton('Data sync'));
    expect(await screen.findByText('2 periods not synced')).toBeDefined();
  });

  const GAPS = inventoryOf([gap(6), gap(1)]);

  it('only counts months inside the daily retention window', async () => {
    // The fixture provider keeps 90 days: the six-month-old gap is out of scope.
    const api = new AppApi();
    vi.spyOn(api, 'getDataInventory').mockResolvedValue(GAPS);
    await bootApp(api);

    await waitFor(() => { expect(syncAnnouncement()).toBe('1 billing period not synced'); });
    expect(headerButton('Data sync').textContent).toBe('1');
  });

  it('closes the pages of a workspace that lists several sources, and checks none of them for missing periods', async () => {
    const api = new AppApi();
    const config = await api.getConfig();
    const [source] = config.providers;
    if (source === undefined) throw new Error('the mock config has no source');
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...config, providers: [source, { ...source, name: asProviderName('aws-second') }] });
    const inventory = vi.spyOn(api, 'getDataInventory').mockResolvedValue(GAPS);
    const user = renderApp(api);

    const panel = await screen.findByRole('region', { name: 'Recreate this workspace' });
    expect(panel.textContent).toContain(`This workspace reads 2 billing sources`);
    expect(panel.textContent).toContain(`${String(source.name)} and aws-second`);
    expect(screen.queryByRole('heading', { name: 'Cost Overview' })).toBeNull();
    expect(inventory).not.toHaveBeenCalled();
    expect(syncAnnouncement()).toBe('');

    await user.click(within(panel).getByRole('button', { name: 'Open Data & Sync' }));
    expect(await screen.findByRole('heading', { name: 'Data Management' })).toBeDefined();
  });

  it.each([
    { name: 'an Error', thrown: new Error('The security token included in the request is expired'), shown: 'The security token included in the request is expired' },
    { name: 'a plain value', thrown: 'inventory unavailable', shown: 'inventory unavailable' },
  ])('reports $name thrown while checking for missing periods', async ({ thrown, shown }) => {
    const api = new AppApi();
    vi.spyOn(api, 'getDataInventory').mockRejectedValue(thrown);
    await bootApp(api);
    await waitFor(() => { expect(syncErrorAnnouncement()).toBe(`Sync error: ${shown}`); });
    expect(headerButton('Data sync').textContent).toBe('!');
  });

  it('opens Data & Sync from the sync popover', async () => {
    const user = await bootApp();
    await user.click(headerButton('Data sync'));
    await user.click(await screen.findByRole('button', { name: 'Manage data' }));
    expect(await screen.findByRole('heading', { name: 'Data Management' })).toBeDefined();
  });
});

describe('App shell — data sharing banner', () => {
  const SHARING: DataSharingStatus = {
    enabled: true,
    sharingKey: 'CGSHARE1-test-key',
    label: 'Test · CostGoblin',
    port: 53178,
    hosts: ['peer.local'],
    fingerprint: 'ABCD-EF01-2345-6789',
    lastServedAt: null,
    filesServed: 0,
    lastPeer: null,
    bytesServed: 0,
    connectedClients: 0,
    bytesPerSecond: 0,
    autoStopsAt: null,
  };
  const STOPPED: DataSharingStatus = { ...SHARING, enabled: false, sharingKey: null, port: null, hosts: [] };

  class SharingApi extends AppApi {
    sharing: DataSharingStatus = SHARING;
    stopResult: DataSharingResult = { status: 'ok', sharing: STOPPED };
    override getDataSharingStatus(): Promise<DataSharingStatus> { return Promise.resolve(this.sharing); }
    override disableDataSharing(): Promise<DataSharingResult> {
      if (this.stopResult.status === 'ok') this.sharing = this.stopResult.sharing;
      return Promise.resolve(this.stopResult);
    }
  }

  it('shows while sharing is on, and Stop sharing turns it off', async () => {
    const api = new SharingApi();
    const user = await bootApp(api);

    await user.click(await screen.findByRole('button', { name: 'Stop sharing' }));

    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull(); });
    expect(api.sharing.enabled).toBe(false);
  });

  it('re-enables Stop sharing when the request itself fails', async () => {
    const api = new SharingApi();
    vi.spyOn(api, 'disableDataSharing').mockRejectedValue(new Error('ipc down'));
    const user = await bootApp(api);

    await user.click(await screen.findByRole('button', { name: 'Stop sharing' }));

    expect(await screen.findByRole('button', { name: 'Stop sharing' })).toHaveProperty('disabled', false);
  });

  it('keeps the banner when stopping fails', async () => {
    const api = new SharingApi();
    api.stopResult = { status: 'error', message: 'port busy' };
    const disable = vi.spyOn(api, 'disableDataSharing');
    const user = await bootApp(api);

    await user.click(await screen.findByRole('button', { name: 'Stop sharing' }));

    await waitFor(() => { expect(disable).toHaveBeenCalledOnce(); });
    expect(await screen.findByRole('button', { name: 'Stop sharing' })).toBeDefined();
  });

  it('moves the debug panel down when the banner makes the header taller', async () => {
    installManualResizeObservers();
    // The banner adds a row to the header.
    stubOffsetHeight(el => (within(el).queryByText('Sharing your data') === null ? 60 : 96));
    const user = await bootApp(new SharingApi());
    await screen.findByRole('button', { name: 'Stop sharing' });
    await user.click(headerButton('Debug panel'));
    // Measured when the header mounted, before the first sharing poll.
    expect(await debugPanelTop()).toBe('60px');

    ManualResizeObserver.resizeAll();

    expect(await debugPanelTop()).toBe('96px');
  });
});

describe('App shell — query engine notice', () => {
  const RESTARTED: QueryEngineStatus = { state: 'running', restartedAt: 1_700_000_000_000, rollupBuildsPaused: false };
  const STOPPED: QueryEngineStatus = { state: 'stopped', deaths: 3, windowMinutes: 10, rollupBuildsPaused: true };

  function engineNotice(): HTMLElement | null {
    return screen.queryByText(/query engine|rollup build is paused/i);
  }

  it('says nothing while the engine has never stopped', async () => {
    await bootApp();
    expect(engineNotice()).toBeNull();
  });

  it('tells of a restart pushed by main, and runs the view again on request', async () => {
    const api = new AppApi();
    const user = await bootApp(api);
    const dimensions = vi.spyOn(api, 'getDimensions');

    act(() => { fakeEngine.statusPushes.emit(RESTARTED); });
    expect(await screen.findByText('The query engine restarted.')).toBeDefined();
    // The page under the notice is still there, and still usable.
    expect(screen.getByRole('heading', { name: 'Cost Overview' })).toBeDefined();
    dimensions.mockClear();

    await user.click(screen.getByRole('button', { name: 'Reload view' }));

    // The dashboard was mounted again: it asks for what it needs again.
    await waitFor(() => { expect(dimensions).toHaveBeenCalled(); });
    expect(await screen.findByRole('heading', { name: 'Cost Overview' })).toBeDefined();
    expect(engineNotice()).toBeNull();
  });

  it('shows a stop that happened before the window was listening', async () => {
    // At launch, while the rollup was building: nothing was pushed to a
    // window that did not exist yet, so the state is pulled.
    fakeEngine.status = STOPPED;
    await bootApp();

    expect((await screen.findByRole('alert')).textContent).toContain('The query engine stopped 3 times in 10 minutes.');
  });

  it('restarts a stopped engine, then asks main for the rollup again', async () => {
    fakeEngine.status = STOPPED;
    const user = await bootApp();

    await user.click(await screen.findByRole('button', { name: 'Restart the query engine' }));
    expect(fakeEngine.restartCalls).toBe(1);

    act(() => { fakeEngine.statusPushes.emit({ state: 'running', restartedAt: 1_700_000_050_000, rollupBuildsPaused: true }); });
    await user.click(await screen.findByRole('button', { name: 'Rebuild the rollup' }));
    expect(fakeEngine.resumeCalls).toBe(1);

    act(() => { fakeEngine.statusPushes.emit({ state: 'running', restartedAt: 1_700_000_050_000, rollupBuildsPaused: false }); });
    await waitFor(() => { expect(engineNotice()).toBeNull(); });
  });

  it('keeps the alert when the restart fails, and opens Performance from it', async () => {
    fakeEngine.status = STOPPED;
    fakeEngine.restartError = new Error('The query engine stopped 3 times in 10 minutes and was not restarted.');
    const user = await bootApp();

    await user.click(await screen.findByRole('button', { name: 'Restart the query engine' }));
    expect(fakeEngine.restartCalls).toBe(1);
    expect(screen.getByRole('alert')).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Performance settings' }));
    expect(await screen.findByRole('navigation', { name: 'Settings sections' })).toBeDefined();
    // Still there on the settings page: it is the app's state, not a page's.
    expect(screen.getByRole('alert')).toBeDefined();
  });

  it('boots without the notice when the engine status cannot be read', async () => {
    vi.spyOn(fakeEngine, 'getStatus').mockRejectedValue(new Error('ipc down'));
    await bootApp();
    expect(engineNotice()).toBeNull();
  });
});

describe('App shell — first run', () => {
  class FirstRunApi extends AppApi {
    override getSetupStatus(): Promise<{ configured: boolean; postSetup: boolean }> {
      return Promise.resolve({ configured: false, postSetup: false });
    }
  }

  /** Finish the wizard the shortest way — the hand-written GCP config — and
   *  then the telemetry step that follows it. */
  async function completeSetup(user: User): Promise<void> {
    await user.click(await screen.findByLabelText('Set up from Google Cloud'));
    await user.click(screen.getByText('Write the config by hand instead'));
    await user.click(await screen.findByText("I've saved it — restart"));
    expect(await screen.findByRole('heading', { name: 'Help improve CostGoblin?' })).toBeDefined();
    const finish = screen.getByRole('button', { name: 'Finish' });
    await waitFor(() => { expect(finish).toHaveProperty('disabled', false); });
    await user.click(finish);
  }

  it('holds the splash until the workspaces are known, then opens on the naming step', async () => {
    const api = new FirstRunApi();
    const workspaces = deferred<WorkspacesInfo>();
    vi.spyOn(api, 'getWorkspaces').mockReturnValue(workspaces.promise);
    renderApp(api);

    expect(await screen.findByText('Checking configuration...')).toBeDefined();
    await act(async () => { workspaces.resolve(api.workspaces); await workspaces.promise; });

    expect(await screen.findByLabelText('Workspace name')).toHaveProperty('value', 'default');
  });

  it('claims the chosen workspace name when setup completes', async () => {
    const api = new FirstRunApi();
    const claim = vi.spyOn(api, 'completeSetup');
    const relaunch = vi.spyOn(fakeUpdate, 'relaunch');
    const user = renderApp(api);
    const name = await screen.findByLabelText('Workspace name');
    await user.clear(name);
    await user.type(name, 'acme');
    expect(name).toHaveProperty('value', 'acme');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await completeSetup(user);

    await waitFor(() => { expect(claim).toHaveBeenCalledWith('acme'); });
    expect(relaunch).not.toHaveBeenCalled();
  });

  it('relaunches anyway when the name cannot be claimed', async () => {
    const api = new FirstRunApi();
    api.completeSetup = () => Promise.reject(new Error('EEXIST'));
    const relaunch = vi.spyOn(fakeUpdate, 'relaunch');
    const user = renderApp(api);
    const name = await screen.findByLabelText('Workspace name');
    await user.clear(name);
    await user.type(name, 'acme');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await completeSetup(user);

    await waitFor(() => { expect(relaunch).toHaveBeenCalledWith(true); });
  });

  it('relaunches onto Data & Sync when the default name is kept', async () => {
    const api = new FirstRunApi();
    const claim = vi.spyOn(api, 'completeSetup');
    const relaunch = vi.spyOn(fakeUpdate, 'relaunch');
    const user = renderApp(api);
    await user.click(await screen.findByRole('button', { name: 'Continue' }));

    await completeSetup(user);

    await waitFor(() => { expect(relaunch).toHaveBeenCalledWith(true); });
    expect(claim).not.toHaveBeenCalled();
  });

  it('offers the other configured workspaces to jump back into', async () => {
    const api = new FirstRunApi();
    api.workspaces = TWO_WORKSPACES;
    const user = renderApp(api);
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Jump back into an existing workspace:')).toBeDefined();
    expect(screen.getByRole('button', { name: 'client-acme' })).toBeDefined();
  });

  it('skips the naming step when the workspaces cannot be listed', async () => {
    const api = new FirstRunApi();
    vi.spyOn(api, 'getWorkspaces').mockRejectedValue(new Error('ipc down'));
    renderApp(api);
    expect(await screen.findByLabelText('Set up from Google Cloud')).toBeDefined();
    expect(screen.queryByLabelText('Workspace name')).toBeNull();
  });
});
