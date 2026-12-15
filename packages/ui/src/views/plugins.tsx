import { useEffect, useId, useState } from 'react';
import { Puzzle } from 'lucide-react';
import { PLUGINS, pluginGroups, type PluginGroupTone, type PluginId, type PluginStatus, type PluginStatuses } from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';
import { usePluginStatusesUpdate } from '../plugins/capabilities.js';

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly statuses: PluginStatuses };

/** Each group's color, as costgoblin.com's plugin list draws it ("r g b"):
 *  emerald for what is always on, a quiet slate for what every billing source
 *  feeds, a vendor's own color for what only it feeds, violet for what several
 *  do. A Record, so a new provider type fails tsc here until it has one. */
const GROUP_TONES: Readonly<Record<PluginGroupTone, string>> = {
  core: '16 185 129',
  all: '143 160 143',
  'source-aws': '255 153 0',
  'source-gcp': '66 133 244',
  'source-focus': '0 137 214',
  vendors: '167 139 250',
};

/** The plugins in their groups: by which billing sources feed them, in the
 *  order the site lists them. The same for every workspace: an AWS-only
 *  plugin stays under "AWS only" in a Google Cloud workspace, greyed out. */
const GROUPS = pluginGroups();

/** A group's label color: the tone mixed toward the text color, which keeps
 *  the vendor colors (AWS's orange above all) readable as small text on the
 *  light theme's white, and lightens them a little on the dark one. */
function labelColor(tone: string): string {
  return `color-mix(in srgb, rgb(${tone}) 60%, var(--color-text-primary))`;
}

/** A plugin's card: a tinted left edge and a gradient in its group's tone,
 *  fainter when the workspace's source can't serve it. */
function cardTint(tone: string, unavailable: boolean): { borderLeftColor: string; backgroundImage: string } {
  const strength = unavailable ? 0.4 : 1;
  return {
    borderLeftColor: `rgb(${tone} / ${String(0.75 * strength)})`,
    backgroundImage: `linear-gradient(90deg, rgb(${tone} / ${String(0.09 * strength)}), rgb(${tone} / ${String(0.02 * strength)}) 60%)`,
  };
}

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

/** Settings › Plugins: every plugin, with a switch, in groups by the billing
 *  sources that feed them. A plugin the workspace's source can't serve is
 *  listed with the reason and can't be turned on; Dashboards is always on. A
 *  switch applies at once: the nav, the widget catalog and the pages follow
 *  it. */
export function PluginsView() {
  const api = useCostApi();
  const headingId = useId();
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
        <div className="flex flex-col gap-6">
          {GROUPS.map(({ group, ids }) => {
            const tone = GROUP_TONES[group.tone];
            const groupHeadingId = `${headingId}-${group.key.replaceAll('+', '-')}`;
            return (
              <section key={group.key} className="flex flex-col gap-2">
                <h3 id={groupHeadingId} className="font-mono text-xs font-medium uppercase tracking-[0.14em]" style={{ color: labelColor(tone) }}>
                  {group.label}
                </h3>
                <ul aria-labelledby={groupHeadingId} className="flex flex-col gap-2">
                  {ids.map((id) => {
                    const plugin = PLUGINS[id];
                    const status = state.statuses[id];
                    const line = statusLine(status);
                    const checked = status.status === 'on';
                    const unavailable = status.status === 'unavailable';
                    const locked = (status.status === 'on' && status.locked) || unavailable;
                    return (
                      <li
                        key={id}
                        className="flex items-start justify-between gap-4 rounded-lg border border-border border-l-[3px] bg-bg-secondary/50 px-5 py-4"
                        style={cardTint(tone, unavailable)}
                      >
                        <div className="min-w-0">
                          <p className={`text-sm font-medium ${unavailable ? 'text-text-muted' : 'text-text-primary'}`}>{plugin.label}</p>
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
              </section>
            );
          })}
        </div>
      )}
      {switchError !== null && <p role="alert" className="text-xs text-negative break-words">{switchError}</p>}
    </div>
  );
}
