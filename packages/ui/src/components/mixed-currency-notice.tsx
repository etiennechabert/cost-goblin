import { useState } from 'react';
import type { ProviderCurrencies, WorkspaceCurrency } from '@costgoblin/core/browser';
import { TriangleAlert, X } from 'lucide-react';

interface MixedCurrencyNoticeProps {
  readonly currency: WorkspaceCurrency;
}

/** "aws-main bills in USD and EUR": what the source bills in. */
function billsIn(providers: readonly ProviderCurrencies[]): string {
  return providers
    .map((p, i) => `${String(p.provider)}${i === 0 ? ' bills' : ''} in ${p.codes.join(' and ')}`)
    .join(', ');
}

/** What the notice says, or null when there is nothing to say: `key` is what
 *  a dismissal remembers, so the notice returns when it has news. */
function noticeOf(currency: WorkspaceCurrency): { key: string; lead: string; rest: string } | null {
  switch (currency.kind) {
    case 'unknown':
    case 'single':
      return null;
    case 'mixed': {
      const who = billsIn(currency.providers);
      return {
        key: `mixed ${who}`,
        lead: `This workspace mixes currencies: ${who}.`,
        rest: 'Amounts are added as billed, without conversion, so a total across them is not a real amount and no currency sign is shown.',
      };
    }
  }
}

/** App-wide notice for a workspace whose billing files are in more than one
 *  currency. Amounts are summed as billed, so a total across them is not an
 *  amount of money and no amount carries a currency sign: it says why. In
 *  the header, so it shows on every page; an `<output>`, an implicit status
 *  live region.
 *
 *  Dismissible until what it says changes or the app starts again. */
export function MixedCurrencyNotice({ currency }: Readonly<MixedCurrencyNoticeProps>): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const notice = noticeOf(currency);
  if (notice === null || dismissed === notice.key) return null;
  const { key } = notice;
  return (
    <output className="flex items-center justify-between gap-4 border-b border-warning/40 bg-warning-muted px-4 py-1.5 [-webkit-app-region:no-drag]">
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        <p className="min-w-0 text-xs text-text-secondary">
          <span className="font-medium text-text-primary">{notice.lead}</span>
          {' '}{notice.rest}
        </p>
      </div>
      <button
        type="button"
        className="inline-flex shrink-0 items-center rounded-md px-2.5 py-1 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary"
        aria-label="Dismiss"
        onClick={() => { setDismissed(key); }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </output>
  );
}
