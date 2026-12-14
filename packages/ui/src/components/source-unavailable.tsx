import { useEffect } from 'react';
import { PlugZap } from 'lucide-react';
import { useWidgetSlot } from '../hooks/widget-load-scheduler.js';

/** What an analysis page shows in place of its content when the workspace's
 *  billing source doesn't provide what it needs (or, with its `heading`, when
 *  its plugin is off): the page's name, and the one-line reason. */
export function SourceUnavailablePanel({ title, reason, heading = 'Not available for this source' }: Readonly<{ title: string; reason: string; heading?: string }>) {
  return (
    <div className="flex flex-col gap-6 p-6">
      <h1 className="text-base font-medium text-text-secondary">{title}</h1>
      <section
        aria-label={`${title} is not available`}
        className="flex flex-col items-center gap-3 rounded-xl border border-border bg-bg-secondary/50 px-6 py-12 text-center"
      >
        <PlugZap aria-hidden="true" size={24} className="text-text-muted" />
        <p className="text-sm font-medium text-text-primary">{heading}</p>
        <p className="max-w-xl text-xs text-text-secondary">{reason}</p>
      </section>
    </div>
  );
}

/** What a dashboard widget shows in place of its chart when the workspace's
 *  billing source doesn't provide what it needs. It runs no query, so it
 *  frees its scheduler slot as it shows: otherwise the dashboard's next
 *  widgets would wait out the slot's fallback timer behind it. */
export function WidgetUnavailableNotice({ title, reason, lead = 'Not available for this source.' }: Readonly<{ title: string; reason: string; lead?: string }>) {
  const slot = useWidgetSlot();
  useEffect(() => { slot?.onSettled(); }, [slot]);
  return (
    <div className="flex h-full flex-col gap-1 rounded-xl border border-border bg-bg-secondary/50 p-4">
      <p className="text-xs font-medium text-text-secondary">{title}</p>
      <p className="text-xs text-text-muted">{lead} {reason}</p>
    </div>
  );
}
