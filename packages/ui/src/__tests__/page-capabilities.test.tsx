import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AWS_ONLY_COMMITMENTS_NOTE, type CostGoblinConfig, type ProviderConfig } from '@costgoblin/core/browser';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { PaletteProvider } from '../hooks/use-palette.js';
import { MOCK_FOCUS_PROVIDER, MOCK_GCP_PROVIDER, MOCK_MIXED_PROVIDER_CONFIG, MockCostApi } from '../__fixtures__/mock-api.js';
import { WorkspaceCapabilitiesProvider } from '../plugins/capabilities.js';
import type { PageShellProps } from '../plugins/page.js';
import { renderAnalysisPage, type PageId } from '../plugins/registry.js';
import { pinDate } from './helpers/pin-date.js';
import { BUDGETS_NEEDS_DIGEST } from './helpers/plugin-registry.js';

// The shell renders a page whose requirements the workspace's sources don't
// meet as one shared panel with the plugin's reason, in place of the page.

const SHELL: PageShellProps = {
  onEntityClick: () => undefined,
  rollupStatus: { state: 'idle' },
  baselineStatus: { state: 'idle', lastRun: null },
};

function withSources(providers: readonly ProviderConfig[] | null): MockCostApi {
  const api = new MockCostApi();
  if (providers !== null) {
    const config: CostGoblinConfig = { ...MOCK_MIXED_PROVIDER_CONFIG, providers };
    vi.spyOn(api, 'getConfig').mockResolvedValue(config);
  }
  return api;
}

function renderPage(id: 'commitments' | 'savings' | 'budgets', api: MockCostApi, shell = true) {
  const page = renderAnalysisPage<PageId>({ page: 'plugin', id }, SHELL);
  return render(
    <CostApiProvider value={api}>
      <PaletteProvider>
        {shell ? <WorkspaceCapabilitiesProvider>{page}</WorkspaceCapabilitiesProvider> : page}
      </PaletteProvider>
    </CostApiProvider>,
  );
}

const GCP_NOTE = /Google Cloud reports committed use discounts as credits rather than commitment lines/;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a page the workspace\'s source cannot serve', () => {
  pinDate('2026-03-20T12:00:00Z');

  it('shows Commitments as the panel with Google Cloud\'s reason on a Google Cloud workspace, and reads nothing', async () => {
    const api = withSources([MOCK_GCP_PROVIDER]);
    const overview = vi.spyOn(api, 'queryCommitments');
    renderPage('commitments', api);
    const panel = await screen.findByRole('region', { name: 'Commitments is not available' });
    expect(panel.textContent).toContain('Not available for this source');
    expect(panel.textContent).toMatch(GCP_NOTE);
    expect(screen.getByRole('heading', { name: 'Commitments' })).toBeDefined();
    expect(overview).not.toHaveBeenCalled();
  });

  it('shows Commitments as the panel on a FOCUS folder, which is not AWS, and reads nothing', async () => {
    const api = withSources([MOCK_FOCUS_PROVIDER]);
    const overview = vi.spyOn(api, 'queryCommitments');
    renderPage('commitments', api);
    const panel = await screen.findByRole('region', { name: 'Commitments is not available' });
    expect(panel.textContent).toContain(AWS_ONLY_COMMITMENTS_NOTE);
    expect(overview).not.toHaveBeenCalled();
  });

  it('shows Findings as the panel on a Google Cloud workspace and on a FOCUS folder', async () => {
    for (const provider of [MOCK_GCP_PROVIDER, MOCK_FOCUS_PROVIDER]) {
      const api = withSources([provider]);
      const savings = vi.spyOn(api, 'querySavings');
      renderPage('savings', api);
      const panel = await screen.findByRole('region', { name: 'Findings is not available' });
      expect(panel.textContent).toMatch(/AWS Cost Optimization Hub/);
      expect(savings).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('renders Commitments as today on an AWS workspace', async () => {
    renderPage('commitments', withSources(null));
    await waitFor(() => { expect(screen.getByRole('group', { name: 'Effective savings rate' })).toBeDefined(); });
    expect(screen.queryByText('Not available for this source')).toBeNull();
    expect(screen.queryByText(GCP_NOTE)).toBeNull();
  });

  it('renders Findings as today on an AWS workspace', async () => {
    renderPage('savings', withSources(null));
    expect(await screen.findByText('AWS cost optimization recommendations')).toBeDefined();
    expect(screen.queryByText('Not available for this source')).toBeNull();
  });

  // The page's own Google Cloud notice there is pinned in commitments.test.tsx.
  it('keeps Commitments on a workspace that mixes AWS and Google Cloud', async () => {
    renderPage('commitments', withSources(MOCK_MIXED_PROVIDER_CONFIG.providers));
    await waitFor(() => { expect(screen.getByRole('group', { name: 'Effective savings rate' })).toBeDefined(); });
    expect(screen.queryByText('Not available for this source')).toBeNull();
  });

  it('holds nothing back outside a shell, and when the config does not load', async () => {
    renderPage('savings', withSources([MOCK_GCP_PROVIDER]), false);
    expect(await screen.findByText('AWS cost optimization recommendations')).toBeDefined();
    cleanup();
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockRejectedValue(new Error('No config found'));
    renderPage('savings', api);
    expect(await screen.findByText('AWS cost optimization recommendations')).toBeDefined();
  });
});

describe('a page whose plugin is off', () => {
  pinDate('2026-03-20T12:00:00Z');

  it('shows the panel that says how to turn it back on, and reads nothing', async () => {
    const api = new MockCostApi();
    api.pluginRegistry = BUDGETS_NEEDS_DIGEST;
    api.pluginChoices = { digest: false };
    const status = vi.spyOn(api, 'queryBudgetStatus');
    renderPage('budgets', api);
    const panel = await screen.findByRole('region', { name: 'Budgets is not available' });
    expect(panel.textContent).toContain('This plugin is off');
    expect(panel.textContent).toContain('The Budgets plugin needs Digest, which is off. Turn it on in Settings › Plugins.');
    expect(status).not.toHaveBeenCalled();
  });
});
