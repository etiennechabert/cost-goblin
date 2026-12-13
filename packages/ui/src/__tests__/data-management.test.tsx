import { act, fireEvent, render, screen, waitFor, within, cleanup } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { GCLOUD_ADC_LOGIN_COMMAND, asProviderName } from '@costgoblin/core/browser';
import type { ProviderConfig } from '@costgoblin/core/browser';
import { MOCK_FOCUS_PROVIDER, MOCK_GCP_PROVIDER, MOCK_MIXED_PROVIDER_CONFIG, MOCK_MULTI_PROVIDER_CONFIG, MockCostApi } from '../__fixtures__/mock-api.js';
import { DataManagement } from '../views/data-management.js';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover.js';
import { backdropOf, expectTopLayer } from './modal-dom.js';
import { appRegionOf } from './app-region.js';

function renderDataManagement(api?: MockCostApi) {
  const mockApi = api ?? new MockCostApi();
  const user = userEvent.setup();
  return {
    api: mockApi,
    user,
    ...render(
      <CostApiProvider value={mockApi}>
        <DataManagement />
      </CostApiProvider>,
    ),
  };
}

afterEach(cleanup);

describe('DataManagement', () => {
  it.each([
    { name: 'renders heading', text: 'Data Management' },
    { name: 'shows org sync prompt when not synced', text: 'AWS Organizations not synced' },
    { name: 'shows daily tier panel', text: 'Daily' },
  ])('$name', async ({ text }) => {
    renderDataManagement();
    await waitFor(() => {
      expect(screen.getByText(text)).toBeDefined();
    });
  });

  it('shows cost optimization tier as not configured', async () => {
    renderDataManagement();
    await waitFor(() => {
      expect(screen.getByText('Cost Optimization')).toBeDefined();
      const elements = screen.getAllByText('Not configured');
      expect(elements.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('shows no data source configured when config has no providers', async () => {
    const api = new MockCostApi();
    api.getConfig = () => Promise.reject(new Error('No config found'));
    renderDataManagement(api);
    await waitFor(() => {
      expect(screen.getByText('No data source configured')).toBeDefined();
    });
  });

  it('refresh button triggers data reload', async () => {
    const api = new MockCostApi();
    const spy = vi.spyOn(api, 'getDataInventory');
    const { user } = renderDataManagement(api);
    await waitFor(() => {
      expect(screen.getByText('Refresh')).toBeDefined();
    });
    const callsBefore = spy.mock.calls.length;
    await user.click(screen.getByText('Refresh'));
    await waitFor(() => {
      expect(spy.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it('prune button is clickable even when nothing is outside retention', async () => {
    // Prune is an on-demand action: always clickable so the user can re-check
    // and remove anything outside retention. With nothing expired it opens the
    // confirmation rather than being inert.
    const { user } = renderDataManagement();
    const pruneBtn = await screen.findByRole('button', { name: /^Prune$/ });
    expect(pruneBtn).toHaveProperty('disabled', false);
    await user.click(pruneBtn);
    await waitFor(() => {
      expect(screen.getByText('Prune old data')).toBeDefined();
    });
  });

  it('prune button shows confirmation when data is outside retention', async () => {
    const api = new MockCostApi();
    // Daily retention in the mock config is 90 days; a 2020 period is well
    // outside it, so the Prune action should offer to remove it.
    api.getDataInventory = () => Promise.resolve({
      periods: [],
      totalRemoteSize: 0,
      totalLocalPeriods: 1,
      totalRemotePeriods: 0,
      lastSync: null,
      local: { periods: ['2020-01'], diskBytes: 1024, oldestPeriod: '2020-01', newestPeriod: '2020-01' },
    });
    const { user } = renderDataManagement(api);
    const pruneBtn = await screen.findByRole('button', { name: /Prune \(1\)/ });
    await user.click(pruneBtn);
    await waitFor(() => {
      expect(screen.getByText('Prune old data')).toBeDefined();
    });
  });

  it('explains an empty bucket as an export still waiting for its first delivery', async () => {
    // Right after the one-click AWS setup, the bucket stays empty for up to
    // three days: that must not read as a broken setup.
    const api = new MockCostApi();
    api.getDataInventory = () => Promise.resolve({
      periods: [],
      totalRemoteSize: 0,
      totalLocalPeriods: 0,
      totalRemotePeriods: 0,
      lastSync: null,
      local: { periods: [], diskBytes: 0, oldestPeriod: null, newestPeriod: null },
    });
    renderDataManagement(api);
    expect((await screen.findAllByText('No data in the bucket yet.')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/first data within about a day/).length).toBeGreaterThan(0);
    // ...without inviting an endless wait on a path that will never fill.
    expect(screen.getAllByText(/If it stays empty, check the bucket path/).length).toBeGreaterThan(0);
  });

  it('confirming prune calls pruneNow and refreshes inventory', async () => {
    const api = new MockCostApi();
    api.getDataInventory = () => Promise.resolve({
      periods: [],
      totalRemoteSize: 0,
      totalLocalPeriods: 1,
      totalRemotePeriods: 0,
      lastSync: null,
      local: { periods: ['2020-01'], diskBytes: 1024, oldestPeriod: '2020-01', newestPeriod: '2020-01' },
    });
    const spy = vi.spyOn(api, 'pruneNow');
    const { user } = renderDataManagement(api);
    const pruneBtn = await screen.findByRole('button', { name: /Prune \(1\)/ });
    await user.click(pruneBtn);
    await user.click(await screen.findByRole('button', { name: /^Prune$/ }));
    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  it('sync button is clickable even when all tiers are up to date', async () => {
    // Sync is on-demand: always clickable (except mid-sync) so a click re-checks
    // S3 and pulls anything new, rather than being hard-disabled off a possibly
    // stale snapshot.
    const api = new MockCostApi();
    const spy = vi.spyOn(api, 'getDataInventory');
    const { user } = renderDataManagement(api);
    const syncBtn = await screen.findByRole('button', { name: /^Sync$/ });
    expect(syncBtn).toHaveProperty('disabled', false);
    const callsBefore = spy.mock.calls.length;
    await user.click(syncBtn);
    // The click re-checks the configured tier(s) against S3.
    await waitFor(() => {
      expect(spy.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it('sync button shows count and syncs missing/stale periods on demand', async () => {
    const api = new MockCostApi();
    // A far-future period is always within the retention cutoff, and 'missing'
    // marks it as needing a sync — so the toolbar offers "Sync (1)".
    api.getDataInventory = () => Promise.resolve({
      periods: [
        {
          period: '2099-12',
          files: [{ key: 'cur/BILLING_PERIOD=2099-12/file.parquet', contentHash: 'h', size: 1 }],
          totalSize: 1,
          localStatus: 'missing',
        },
      ],
      totalRemoteSize: 1,
      totalLocalPeriods: 0,
      totalRemotePeriods: 1,
      lastSync: null,
      local: { periods: [], diskBytes: 0, oldestPeriod: null, newestPeriod: null },
    });
    const spy = vi.spyOn(api, 'syncPeriods');
    const { user } = renderDataManagement(api);
    const syncBtn = await screen.findByRole('button', { name: /Sync \(1\)/ });
    await user.click(syncBtn);
    // Only the daily tier is configured in the mock, so the on-demand sync
    // fans out to exactly one syncPeriods call.
    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  it('renders one section per provider with the two-provider config', async () => {
    const api = new MockCostApi();
    api.getConfig = () => Promise.resolve(MOCK_MULTI_PROVIDER_CONFIG);
    renderDataManagement(api);
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Provider aws-main' })).toBeDefined();
      expect(screen.getByRole('region', { name: 'Provider aws-secondary' })).toBeDefined();
    });
    // Each provider section carries its own credentials profile chip and its
    // own Change AWS Profile + Remove actions.
    expect(screen.getByText('secondary')).toBeDefined();
    expect(screen.getAllByText('Change AWS Profile')).toHaveLength(2);
    expect(screen.getAllByText('Remove')).toHaveLength(2);
  });

  it('hides the Remove action when only one provider is configured', async () => {
    renderDataManagement();
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Provider aws-main' })).toBeDefined();
    });
    expect(screen.queryByText('Remove')).toBeNull();
  });

  it('polls sync status with composite provider:tier ids and per-provider inventory', async () => {
    const api = new MockCostApi();
    api.getConfig = () => Promise.resolve(MOCK_MULTI_PROVIDER_CONFIG);
    const statusSpy = vi.spyOn(api, 'getSyncStatus');
    const inventorySpy = vi.spyOn(api, 'getDataInventory');
    renderDataManagement(api);
    await waitFor(() => {
      const statusIds = statusSpy.mock.calls.map(c => c[0]);
      expect(statusIds).toContain('aws-main:daily');
      expect(statusIds).toContain('aws-secondary:daily');
      const inventoryCalls = inventorySpy.mock.calls.map(c => `${String(c[0])}|${String(c[1])}`);
      expect(inventoryCalls).toContain('daily|aws-main');
      expect(inventoryCalls).toContain('daily|aws-secondary');
    });
  });

  it('remove flow confirms and calls removeProvider for that provider', async () => {
    const api = new MockCostApi();
    api.getConfig = () => Promise.resolve(MOCK_MULTI_PROVIDER_CONFIG);
    const removeSpy = vi.spyOn(api, 'removeProvider');
    const { user } = renderDataManagement(api);
    await waitFor(() => {
      expect(screen.getAllByText('Remove')).toHaveLength(2);
    });
    const removeButtons = screen.getAllByText('Remove');
    const secondRemove = removeButtons[1];
    expect(secondRemove).toBeDefined();
    if (secondRemove === undefined) return;
    await user.click(secondRemove);
    await waitFor(() => {
      expect(screen.getByText('Remove provider "aws-secondary"')).toBeDefined();
    });
    // The modal's confirm button is also labeled Remove — the last one on screen.
    const confirmButtons = screen.getAllByRole('button', { name: 'Remove' });
    const confirm = confirmButtons.at(-1);
    if (confirm === undefined) return;
    await user.click(confirm);
    await waitFor(() => {
      expect(removeSpy).toHaveBeenCalledWith('aws-secondary');
    });
  });
});

// The wizard modals and the profile swap used to sit inside an
// aria-hidden="true" overlay, which hid them — controls included — from
// assistive tech, so none of these role queries could reach them.
describe('DataManagement — modal dialogs', () => {
  async function openAddSource() {
    const rendered = renderDataManagement();
    const trigger = await screen.findByRole('button', { name: 'Add Source' });
    await rendered.user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    return { ...rendered, trigger, dialog };
  }

  it('Add Source is a modal dialog whose Close button is named and dismisses it', async () => {
    const { user, dialog } = await openAddSource();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Add a source' })).toBeNull(); });
  });

  it('moves focus into the dialog on open and returns it to the trigger on close', async () => {
    const { user, trigger, dialog } = await openAddSource();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Add a source' })).toBeNull(); });
    expect(document.activeElement).toBe(trigger);
  });

  it('pulls focus that lands on the page behind back into the dialog', async () => {
    // aria-modal declares the page inert — Tab must not walk onto it.
    const { dialog } = await openAddSource();
    // The page behind is hidden from assistive tech while the modal is up.
    act(() => { screen.getByRole('button', { name: 'Refresh', hidden: true }).focus(); });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('leaves Escape to a layer opened over it, and ignores one that cancels an IME composition', async () => {
    const api = new MockCostApi();
    const user = userEvent.setup();
    const page = (menu: boolean) => (
      <CostApiProvider value={api}>
        <DataManagement />
        {menu && (
          <Popover defaultOpen>
            <PopoverTrigger>Workspaces</PopoverTrigger>
            <PopoverContent><div role="group" aria-label="Workspace menu" /></PopoverContent>
          </Popover>
        )}
      </CostApiProvider>
    );
    const { rerender } = render(page(false));
    await user.click(await screen.findByRole('button', { name: 'Add Source' }));
    await screen.findByRole('dialog', { name: 'Add a source' });

    // A layer above it (e.g. a Radix popover) takes the Escape.
    rerender(page(true));
    const menu = screen.getByRole('group', { name: 'Workspace menu' }).parentElement;
    if (menu === null) throw new Error('popover not found');
    await expectTopLayer(menu);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Workspace menu' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Add a source' })).toBeDefined();

    // A real keydown is cancelable.
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape', isComposing: true });
    expect(screen.getByRole('dialog', { name: 'Add a source' })).toBeDefined();
  });

  it('closes on a backdrop click but not on a click inside the dialog', async () => {
    const { user, dialog } = await openAddSource();
    await user.click(within(dialog).getByText(/Each workspace reads one billing source/));
    expect(screen.getByRole('dialog', { name: 'Add a source' })).toBeDefined();
    await user.click(backdropOf(dialog));
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Add a source' })).toBeNull(); });
  });

  // The modal covers the app header, a window drag region. Its own surface
  // opts out: a drag region there turns clicks on its controls into window
  // drags.
  it('the Add Source modal has no window drag region anywhere inside it', async () => {
    const { dialog } = await openAddSource();
    const backdrop = backdropOf(dialog);
    expect(appRegionOf(backdrop)).toBe('no-drag');
    for (const el of backdrop.querySelectorAll('*')) expect(appRegionOf(el)).not.toBe('drag');
  });

  it('the Configure modal has no window drag region anywhere inside it', async () => {
    const { user } = renderDataManagement();
    const section = await screen.findByRole('region', { name: 'Provider aws-main' });
    await user.click(await within(section).findByTitle('Configure daily'));
    const dialog = await screen.findByRole('dialog', { name: 'Configure daily data source for aws-main' });
    const backdrop = backdropOf(dialog);
    expect(appRegionOf(backdrop)).toBe('no-drag');
    for (const el of backdrop.querySelectorAll('*')) expect(appRegionOf(el)).not.toBe('drag');
  });

  it('the tier gear opens a Configure dialog named for the tier and provider', async () => {
    const { user } = renderDataManagement();
    const section = await screen.findByRole('region', { name: 'Provider aws-main' });
    const gear = await within(section).findByTitle('Configure daily');
    await user.click(gear);
    const dialog = await screen.findByRole('dialog', { name: 'Configure daily data source for aws-main' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
  });

  it('Change AWS Profile opens a named dialog that Escape and Cancel dismiss', async () => {
    const { user } = renderDataManagement();
    const swap = await screen.findByRole('button', { name: 'Change AWS Profile' });

    await user.click(swap);
    const dialog = await screen.findByRole('dialog', { name: 'Change AWS Profile' });
    await within(dialog).findByRole('group', { name: 'AWS profiles' });
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Change AWS Profile' })).toBeNull(); });

    await user.click(swap);
    const reopened = await screen.findByRole('dialog', { name: 'Change AWS Profile' });
    await user.click(within(reopened).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Change AWS Profile' })).toBeNull(); });
  });
});

describe('DataManagement — GCP tier Configure', () => {
  it('offers Configure on an unconfigured GCP hourly tier, as on AWS', async () => {
    // It used to say "add a hourly section to costgoblin.yaml" — the only way
    // to add hourly to a GCP provider after setup.
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_GCP_PROVIDER] });
    renderDataManagement(api);
    const section = await screen.findByRole('region', { name: 'Provider gcp-main' });
    const configure = await within(section).findByRole('button', { name: 'Configure hourly data source' });
    await userEvent.setup().click(configure);
    // The wizard opens browsing the provider's own bucket.
    await waitFor(() => { expect(screen.getByText('costgoblin-focus-export')).toBeDefined(); });
  });
});

describe('DataManagement — a folder of FOCUS files', () => {
  it('shows the one daily tier, with no credential to name', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_FOCUS_PROVIDER] });
    renderDataManagement(api);
    const section = await screen.findByRole('region', { name: 'Provider azure-main' });
    expect(within(section).getByText('folder on this computer')).toBeDefined();
    expect(await within(section).findByText('Daily')).toBeDefined();
    // Worded for a folder: nothing is in S3, and nothing is downloaded.
    expect(within(section).getByText('Folder')).toBeDefined();
    expect(within(section).queryByText('S3 Bucket')).toBeNull();
    expect(within(section).queryByText('Hourly')).toBeNull();
    expect(within(section).queryByText('Cost Optimization')).toBeNull();
  });

  it('reopens the folder step from Configure', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_FOCUS_PROVIDER] });
    renderDataManagement(api);
    const section = await screen.findByRole('region', { name: 'Provider azure-main' });
    await userEvent.setup().click(await within(section).findByRole('button', { name: 'Configure daily' }));
    const dialog = await screen.findByRole('dialog', { name: 'Configure daily data source for azure-main' });
    expect(within(dialog).getByLabelText<HTMLInputElement>('Folder').value).toBe('/Users/me/exports/azure');
    await within(dialog).findByText('FOCUS data found');
  });

  it('says why when the folder could not be read and only the synced periods are listed', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_FOCUS_PROVIDER] });
    const inventorySpy = vi.spyOn(api, 'getDataInventory').mockResolvedValue({
      provider: 'azure-main',
      periods: [{ period: '2026-05', files: [], totalSize: 10, localStatus: 'repartitioned' }],
      totalRemoteSize: 0,
      totalLocalPeriods: 1,
      totalRemotePeriods: 0,
      lastSync: null,
      local: { periods: ['2026-05'], diskBytes: 10, oldestPeriod: '2026-05', newestPeriod: '2026-05' },
      remoteError: 'The folder /Users/me/exports/azure does not exist. If it is on an external or network drive, connect it and try again.',
    });
    const { user } = renderDataManagement(api);
    const section = await screen.findByRole('region', { name: 'Provider azure-main' });
    const alert = await within(section).findByRole('alert');
    expect(within(alert).getByText('The folder /Users/me/exports/azure does not exist. If it is on an external or network drive, connect it and try again.')).toBeDefined();
    // The tier stays, and with it the way to point the provider elsewhere.
    expect(within(section).getByRole('button', { name: 'Configure daily' })).toBeDefined();

    const asked = inventorySpy.mock.calls.length;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => { expect(inventorySpy.mock.calls.length).toBeGreaterThan(asked); });
  });
});

describe('DataManagement — Region Names', () => {
  it('is offered only alongside an AWS provider, whose SSM it reads', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_GCP_PROVIDER] });
    renderDataManagement(api);
    await screen.findByRole('region', { name: 'Provider gcp-main' });
    expect(screen.queryByText(/Region Names/)).toBeNull();
    cleanup();

    const mixed = new MockCostApi();
    vi.spyOn(mixed, 'getConfig').mockResolvedValue(MOCK_MIXED_PROVIDER_CONFIG);
    renderDataManagement(mixed);
    await waitFor(() => { expect(screen.getAllByText(/Region Names/).length).toBeGreaterThan(0); });
  });
  it('keeps names cached before the AWS provider was removed, with Clear', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_GCP_PROVIDER] });
    vi.spyOn(api, 'getRegionNamesInfo').mockResolvedValue({
      count: 1, syncedAt: '2026-10-01T00:00:00Z', lastError: null,
      regions: { 'eu-west-1': { longName: 'Europe (Ireland)', country: 'Ireland', continent: 'Europe' } },
    });
    renderDataManagement(api);
    await waitFor(() => { expect(screen.getByText('Region Names')).toBeDefined(); });
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Re-sync' })).toBeNull();
  });
});

describe('DataManagement — GCP "Signed in as" panel', () => {
  const SECOND_GCP: ProviderConfig = { ...MOCK_GCP_PROVIDER, name: asProviderName('gcp-second') };

  it('shows one panel per GCP provider, asked for by that provider s name', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue(MOCK_MIXED_PROVIDER_CONFIG);
    renderDataManagement(api);
    const section = await screen.findByRole('region', { name: 'Provider gcp-main' });
    await waitFor(() => { expect(within(section).getByRole('region', { name: 'Signed in as (gcp-main)' })).toBeDefined(); });
    // AWS has one credential path, already named by its profile.
    const aws = screen.getByRole('region', { name: 'Provider aws-main' });
    expect(within(aws).queryByRole('region', { name: /^Signed in as/ })).toBeNull();
    await waitFor(() => { expect(api.gcpIdentitiesRequestedFor).toContain('gcp-main'); });
    expect(api.gcpIdentitiesRequestedFor).not.toContain('aws-main');
  });

  it('surfaces the provider s warning', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue(MOCK_MIXED_PROVIDER_CONFIG);
    api.gcpIdentitiesResult = {
      status: 'ok',
      identities: {
        listing: { kind: 'user', file: { path: '/adc.json', origin: 'well-known' }, account: { status: 'known', email: 'alice@acme.com' } },
        download: { kind: 'gcloud', account: 'admin@acme.com', configuration: 'default' },
        reader: null,
        splitAccounts: { listingAccount: 'alice@acme.com', downloadAccount: 'admin@acme.com' },
      },
    };
    renderDataManagement(api);
    const warning = await screen.findByRole('note', { name: 'Credential warning' });
    expect(warning.textContent).toContain('Downloads run as admin@acme.com, but bucket listing runs as alice@acme.com');
  });

  it('re-reads every GCP provider s identities when one section is retried — they are machine-wide', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_GCP_PROVIDER, SECOND_GCP] });
    vi.spyOn(api, 'getDataInventory').mockRejectedValue(new Error('Cloud Storage request failed: 503'));
    const { user } = renderDataManagement(api);
    await waitFor(() => { expect(screen.getAllByText('Retry')).toHaveLength(2); });
    await waitFor(() => {
      expect(api.gcpIdentitiesRequestedFor.filter(n => n === 'gcp-main')).toHaveLength(1);
      expect(api.gcpIdentitiesRequestedFor.filter(n => n === 'gcp-second')).toHaveLength(1);
    });
    const first = screen.getByRole('region', { name: 'Provider gcp-main' });
    await user.click(within(first).getByText('Retry'));
    await waitFor(() => {
      expect(api.gcpIdentitiesRequestedFor.filter(n => n === 'gcp-main')).toHaveLength(2);
      expect(api.gcpIdentitiesRequestedFor.filter(n => n === 'gcp-second')).toHaveLength(2);
    });
  });

  it('re-reads the identities when the credential poll heals the inventory on its own', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = new MockCostApi();
      vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_GCP_PROVIDER] });
      vi.spyOn(api, 'getDataInventory').mockRejectedValueOnce(new Error(`Google Cloud credentials expired. Run: ${GCLOUD_ADC_LOGIN_COMMAND}`));
      renderDataManagement(api);
      await waitFor(() => { expect(screen.getByText(/credentials expired/)).toBeDefined(); });
      await waitFor(() => { expect(api.gcpIdentitiesRequestedFor).toHaveLength(1); });
      // No Retry click: the 5s poll alone recovers the inventory.
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(() => { expect(screen.queryByText(/credentials expired/)).toBeNull(); });
      await waitFor(() => { expect(api.gcpIdentitiesRequestedFor).toHaveLength(2); });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-run gcloud after a Prune, which cannot change who is signed in — only Refresh does', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue({ ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_GCP_PROVIDER] });
    const { user } = renderDataManagement(api);
    await waitFor(() => { expect(api.gcpIdentitiesRequestedFor).toHaveLength(1); });
    const inventoryReads = vi.spyOn(api, 'getDataInventory');
    await user.click(screen.getByRole('button', { name: 'Prune' }));
    const confirm = screen.getAllByRole('button', { name: 'Prune' }).at(-1);
    if (confirm === undefined) throw new Error('no Prune confirmation');
    await user.click(confirm);
    // The prune's refresh reached the section (inventory re-read)...
    await waitFor(() => { expect(inventoryReads).toHaveBeenCalled(); });
    // ...but not the identities.
    expect(api.gcpIdentitiesRequestedFor).toHaveLength(1);
    // The header Refresh does re-read them.
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => { expect(api.gcpIdentitiesRequestedFor).toHaveLength(2); });
  });
});

describe('DataManagement — one source per workspace', () => {
  it('offers no second source in this workspace: Add Source makes a new workspace and restarts in it', async () => {
    const api = new MockCostApi();
    const create = vi.spyOn(api, 'createWorkspace');
    const write = vi.spyOn(api, 'writeConfig');
    const { user } = renderDataManagement(api);
    expect(await screen.findByRole('region', { name: 'Provider aws-main' })).toBeDefined();
    expect(screen.queryByRole('region', { name: 'One source per workspace' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Add Source' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    expect(within(dialog).queryByText('Which cloud are you billing on?')).toBeNull();
    await user.type(within(dialog).getByLabelText('Workspace name'), 'gcp-billing');
    await user.click(within(dialog).getByRole('button', { name: 'Create & Restart' }));
    await waitFor(() => { expect(create).toHaveBeenCalledWith('gcp-billing', { kind: 'fresh' }, true); });
    expect(write).not.toHaveBeenCalled();
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Add a source' })).toBeNull(); });
  });

  it('says why Add Source is unavailable when workspaces are, and offers nothing to submit', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getWorkspaces').mockResolvedValue({ mode: 'pinned', active: null, workspaces: [] });
    const { user } = renderDataManagement(api);
    await user.click(await screen.findByRole('button', { name: 'Add Source' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    expect(within(dialog).getByText(/Workspaces are unavailable in this session/)).toBeDefined();
    expect(within(dialog).queryByLabelText('Workspace name')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'OK' }));
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Add a source' })).toBeNull(); });
  });

  it('explains a workspace with several sources and splits it once confirmed', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue(MOCK_MIXED_PROVIDER_CONFIG);
    const split = vi.spyOn(api, 'splitWorkspace');
    const { user } = renderDataManagement(api);
    const notice = await screen.findByRole('region', { name: 'One source per workspace' });
    const [kept, moved] = MOCK_MIXED_PROVIDER_CONFIG.providers.map(p => String(p.name));
    expect(within(notice).getByText(`This workspace reads ${String(MOCK_MIXED_PROVIDER_CONFIG.providers.length)} billing sources`)).toBeDefined();
    expect(notice.textContent).toContain(`Splitting keeps ${kept ?? ''} here, with its baselines and digest history. ${moved ?? ''} moves to a new workspace named after it`);

    const button = await within(notice).findByRole('button', { name: 'Split into one workspace per source' });
    await waitFor(() => { expect(button).toHaveProperty('disabled', false); });
    await user.click(button);
    const confirm = await screen.findByRole('dialog', { name: 'Split this workspace' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(split).not.toHaveBeenCalled();

    await user.click(button);
    await user.click(within(await screen.findByRole('dialog', { name: 'Split this workspace' })).getByRole('button', { name: 'Split & Restart' }));
    await waitFor(() => { expect(split).toHaveBeenCalledTimes(1); });
    expect(await within(notice).findByText('Split: gcp-main is in workspace gcp-main.')).toBeDefined();
  });

  it('shows why a split fails, and offers none where workspaces are unavailable', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue(MOCK_MULTI_PROVIDER_CONFIG);
    vi.spyOn(api, 'splitWorkspace').mockRejectedValue(new Error("Error invoking remote method 'workspaces:split': Error: disk full"));
    const { user } = renderDataManagement(api);
    const notice = await screen.findByRole('region', { name: 'One source per workspace' });
    const button = await within(notice).findByRole('button', { name: 'Split into one workspace per source' });
    await waitFor(() => { expect(button).toHaveProperty('disabled', false); });
    await user.click(button);
    await user.click(within(await screen.findByRole('dialog', { name: 'Split this workspace' })).getByRole('button', { name: 'Split & Restart' }));
    expect(await within(notice).findByText(/disk full/)).toBeDefined();
    cleanup();

    const pinned = new MockCostApi();
    vi.spyOn(pinned, 'getConfig').mockResolvedValue(MOCK_MULTI_PROVIDER_CONFIG);
    vi.spyOn(pinned, 'getWorkspaces').mockResolvedValue({ mode: 'pinned', active: null, workspaces: [] });
    renderDataManagement(pinned);
    const pinnedNotice = await screen.findByRole('region', { name: 'One source per workspace' });
    expect(await within(pinnedNotice).findByText(/Workspaces are unavailable in this session/)).toBeDefined();
    expect(within(pinnedNotice).queryByRole('button')).toBeNull();
    cleanup();

    // The button waits for the workspaces, so a failed read says why it stays off.
    const unreadable = new MockCostApi();
    vi.spyOn(unreadable, 'getConfig').mockResolvedValue(MOCK_MULTI_PROVIDER_CONFIG);
    vi.spyOn(unreadable, 'getWorkspaces').mockRejectedValue(new Error("Error invoking remote method 'workspaces:list': Error: EACCES"));
    renderDataManagement(unreadable);
    const unreadableNotice = await screen.findByRole('region', { name: 'One source per workspace' });
    expect(await within(unreadableNotice).findByText(/Could not read the workspaces: .*EACCES/)).toBeDefined();
    expect(within(unreadableNotice).getByRole('button', { name: 'Split into one workspace per source' })).toHaveProperty('disabled', true);
  });
});
