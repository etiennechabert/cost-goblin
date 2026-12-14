import { useEffect, useState } from 'react';
import { Puzzle } from 'lucide-react';
import { PLUGIN_IDS, PLUGINS, type PluginId, type PluginStatus, type PluginStatuses } from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';
import { usePluginStatusesUpdate } from '../plugins/capabilities.js';

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly statuses: PluginStatuses };

/** The text of a rejection from the main process, without the prefix
 *  Electron puts on it ("Error invoking remote method 'plugins:set': …"). */
function rejectionText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
}

/** The line under a plugin's name that says why its switch is where it is. */
function statusLine(status: PluginStatus): string | null {
  switch (status.status) {
    case 'on': return status.locked ? 'Always on.' : null;
    case 'off': return null;
    case 'unavailable': return status.reason;
    case 'blocked': return `Needs ${PLUGINS[status.by].label}, which is off. Turn it on to use this plugin.`;
  }
}

function PluginSwitch({ label, checked, disabled, onToggle }: Readonly<{ label: string; checked: boolean; disabled: boolean; onToggle: () => void }>) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={[
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-accent' : 'bg-bg-tertiary border border-border',
      ].join(' ')}
    >
      <span
        className={[
          'inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform',
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]',
        ].join(' ')}
      />
    </button>
  );
}

/** Settings › Plugins: every plugin, with a switch. A plugin the workspace's
 *  source can't serve is listed with the reason and can't be turned on;
 *  Dashboards is always on. A switch applies at once: the nav, the widget
 *  catalog and the pages follow it. */
export function PluginsView() {
  const api = useCostApi();
  const updateShell = usePluginStatusesUpdate();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [pending, setPending] = useState<PluginId | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getPlugins().then((statuses) => {
      if (!cancelled) setState({ status: 'ready', statuses });
    }).catch((err: unknown) => {
      if (!cancelled) setState({ status: 'error', message: rejectionText(err) });
    });
    return () => { cancelled = true; };
  }, [api]);

  function toggle(id: PluginId, on: boolean): void {
    setPending(id);
    setSwitchError(null);
    api.setPluginEnabled(id, on).then((statuses) => {
      setState({ status: 'ready', statuses });
      updateShell(statuses);
    }).catch((err: unknown) => {
      setSwitchError(`${PLUGINS[id].label}: ${rejectionText(err)}`);
    }).finally(() => {
      setPending(null);
    });
  }

  return (
    <div className="flex flex-col gap-6 p-6 max-w-3xl mx-auto">
      <div>
        <div className="flex items-center gap-2">
          <Puzzle className="size-5 text-accent" />
          <h2 className="text-xl font-semibold text-text-primary">Plugins</h2>
        </div>
        <p className="text-sm text-text-secondary mt-1">
          Choose which parts of CostGoblin this workspace shows. Turning a plugin off hides its page, its widgets and its AI assistant tools, and stops the work it does after a sync. It deletes nothing: turn it back on to get it all back.
        </p>
      </div>

      {state.status === 'loading' && <p className="text-sm text-text-muted">Loading plugins…</p>}
      {state.status === 'error' && (
        <p role="alert" className="rounded-xl border border-border bg-bg-secondary/50 p-5 text-sm text-negative break-words">
          The plugins file of this workspace could not be read: {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        <ul aria-label="Plugins" className="flex flex-col divide-y divide-border rounded-xl border border-border bg-bg-secondary/50">
          {PLUGIN_IDS.map((id) => {
            const plugin = PLUGINS[id];
            const status = state.statuses[id];
            const line = statusLine(status);
            const checked = status.status === 'on' || status.status === 'blocked';
            const locked = (status.status === 'on' && status.locked) || status.status === 'unavailable';
            return (
              <li key={id} className="flex items-start justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <p className={`text-sm font-medium ${status.status === 'unavailable' ? 'text-text-muted' : 'text-text-primary'}`}>{plugin.label}</p>
                  <p className="text-xs text-text-secondary mt-0.5">{plugin.description}</p>
                  {line !== null && <p className="text-xs text-text-muted mt-1">{line}</p>}
                </div>
                <PluginSwitch
                  label={plugin.label}
                  checked={checked}
                  disabled={locked || pending !== null}
                  onToggle={() => { toggle(id, !checked); }}
                />
              </li>
            );
          })}
        </ul>
      )}
      {switchError !== null && <p role="alert" className="text-xs text-negative break-words">{switchError}</p>}
    </div>
  );
}
