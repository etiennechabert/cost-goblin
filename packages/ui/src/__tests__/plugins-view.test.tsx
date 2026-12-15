import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUGINS, type CostGoblinConfig } from '@costgoblin/core/browser';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { MOCK_GCP_PROVIDER, MOCK_MIXED_PROVIDER_CONFIG, MockCostApi } from '../__fixtures__/mock-api.js';
import { useShownAnalysisPages } from '../plugins/registry.js';
import { WorkspaceCapabilitiesProvider } from '../plugins/capabilities.js';
import { PluginsView } from '../views/plugins.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The pages the shell's nav would list, for checking that a switch reaches it. */
function NavProbe() {
  const pages = useShownAnalysisPages();
  return <p data-testid="nav">{pages.map(p => p.id).join(',')}</p>;
}

function tree(api: MockCostApi, revision = '') {
  return (
    <CostApiProvider value={api}>
      <WorkspaceCapabilitiesProvider revision={revision}>
        <PluginsView />
        <NavProbe />
      </WorkspaceCapabilitiesProvider>
    </CostApiProvider>
  );
}

function renderView(api: MockCostApi) {
  return render(tree(api));
}

const pluginSwitch = (name: string): HTMLElement => screen.getByRole('switch', { name });

describe('Settings › Plugins', () => {
  it('lists every plugin with its switch, Dashboards locked on and the AI assistant off', async () => {
    renderView(new MockCostApi());
    const list = await screen.findByRole('list', { name: 'Plugins' });
    expect(within(list).getAllByRole('switch')).toHaveLength(10);
    expect(pluginSwitch('Dashboards').getAttribute('aria-checked')).toBe('true');
    expect(pluginSwitch('Dashboards').hasAttribute('disabled')).toBe(true);
    expect(within(list).getByText('Always on.')).toBeDefined();
    expect(pluginSwitch('AI assistant').getAttribute('aria-checked')).toBe('false');
  });

  it('turns a plugin off, and the nav follows without a re-read', async () => {
    const api = new MockCostApi();
    const user = userEvent.setup();
    renderView(api);
    await waitFor(() => { expect(screen.getByTestId('nav').textContent).toContain('trends'); });
    await user.click(await screen.findByRole('switch', { name: 'Trends' }));
    await waitFor(() => { expect(pluginSwitch('Trends').getAttribute('aria-checked')).toBe('false'); });
    expect(api.pluginChoices).toEqual({ trends: false });
    expect(screen.getByTestId('nav').textContent).not.toContain('trends');
  });

  it('keeps what a switch answered over a re-read that began before it', async () => {
    const api = new MockCostApi();
    const user = userEvent.setup();
    const { rerender } = render(tree(api, 'a'));
    await waitFor(() => { expect(screen.getByTestId('nav').textContent).toContain('trends'); });
    // The shell's next read answers what plugins.yaml held when it began, and
    // lands after the switch.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const read = api.getPlugins.bind(api);
    vi.spyOn(api, 'getPlugins').mockImplementationOnce(async () => {
      const before = await read();
      await held;
      return before;
    });
    rerender(tree(api, 'b'));
    await user.click(pluginSwitch('Trends'));
    await waitFor(() => { expect(screen.getByTestId('nav').textContent).not.toContain('trends'); });
    await act(async () => {
      release();
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    });
    expect(screen.getByTestId('nav').textContent).not.toContain('trends');
  });

  it('keeps a switch made before the shell\'s first read lands', async () => {
    const api = new MockCostApi();
    const user = userEvent.setup();
    // The view's read (its effect runs first) answers at once; the shell's
    // first read answers what plugins.yaml held when it began, after the switch.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const read = api.getPlugins.bind(api);
    vi.spyOn(api, 'getPlugins')
      .mockImplementationOnce(read)
      .mockImplementationOnce(async () => {
        const before = await read();
        await held;
        return before;
      });
    renderView(api);
    await user.click(await screen.findByRole('switch', { name: 'Trends' }));
    await waitFor(() => { expect(pluginSwitch('Trends').getAttribute('aria-checked')).toBe('false'); });
    await act(async () => {
      release();
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    });
    // While the shell reads, the nav offers every page: Trends leaves it only
    // once that read lands, with the switch rather than what it read.
    await waitFor(() => { expect(screen.getByTestId('nav').textContent).not.toContain('trends'); });
    expect(screen.getByTestId('nav').textContent).toContain('digest');
  });

  it('shows a plugin whose dependency is off as blocked, and turning it on turns the dependency on', async () => {
    // No plugin needs another in the manifest: this one has Budgets need Digest.
    const api = new MockCostApi();
    api.pluginRegistry = { ...PLUGINS, budgets: { ...PLUGINS.budgets, dependsOn: ['digest'] } };
    api.pluginChoices = { digest: false };
    const user = userEvent.setup();
    renderView(api);
    expect(await screen.findByText('Needs Digest, which is off. Turn it on to use this plugin.')).toBeDefined();
    await user.click(pluginSwitch('Digest'));
    await waitFor(() => { expect(screen.queryByText(/Needs Digest/)).toBeNull(); });
    expect(pluginSwitch('Budgets').getAttribute('aria-checked')).toBe('true');
  });

  it('greys out what the source cannot serve, with the reason', async () => {
    const api = new MockCostApi();
    const config: CostGoblinConfig = { ...MOCK_MIXED_PROVIDER_CONFIG, providers: [MOCK_GCP_PROVIDER] };
    vi.spyOn(api, 'getConfig').mockResolvedValue(config);
    renderView(api);
    await screen.findByRole('list', { name: 'Plugins' });
    expect(pluginSwitch('Findings').hasAttribute('disabled')).toBe(true);
    expect(pluginSwitch('Findings').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Cost Optimization Hub, and this workspace's billing source has no such export/)).toBeDefined();
    await waitFor(() => { expect(screen.getByTestId('nav').textContent).not.toContain('savings'); });
  });

  it('says so when the plugins file cannot be read', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getPlugins').mockRejectedValue(new Error("Error invoking remote method 'plugins:get': ConfigValidationError: plugins.trends must be true or false"));
    renderView(api);
    expect((await screen.findByRole('alert')).textContent).toBe('The plugins file of this workspace could not be read: plugins.trends must be true or false');
  });
});
