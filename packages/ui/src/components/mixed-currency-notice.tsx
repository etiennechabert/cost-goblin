import { useState } from 'react';
import type { ProviderCurrencies, WorkspaceCurrency } from '@costgoblin/core/browser';
import { Info, TriangleAlert, X } from 'lucide-react';

interface MixedCurrencyNoticeProps {
  readonly currency: WorkspaceCurrency;
}

/** "aws-main bills in USD, gcp-main in EUR": who bills in what, in the order
 *  the providers are configured. */
function billsIn(providers: readonly ProviderCurrencies[]): string {
  return providers
    .map((p, i) => `${String(p.provider)}${i === 0 ? ' bills' : ''} in ${p.codes.join(' and ')}`)
    .join(', ');
}

/** "gcp-main bills in EUR": the providers whose amounts are converted. */
function convertedFrom(providers: readonly ProviderCurrencies[]): string {
  return providers.map(p => `${String(p.provider)} bills in ${p.codes.join(' and ')}`).join(', ');
}

/** What the notice says, or null when there is nothing to say: `key` is what
 *  a dismissal remembers, so the notice returns when it has news. */
function noticeOf(currency: WorkspaceCurrency): { key: string; tone: 'warning' | 'info'; lead: string; rest: string } | null {
  switch (currency.kind) {
    case 'unknown':
    case 'single':
      return null;
    case 'mixed': {
      const who = billsIn(currency.providers);
      return {
        key: `mixed ${who}`,
        tone: 'warning',
        lead: `This workspace mixes currencies: ${who}.`,
        // One provider whose own files hold two currencies: its figures stay
        // mixed under a provider filter.
        rest: 'Amounts are added as billed, without conversion, so a total across them is not a real amount and no currency sign is shown.'
          + (currency.providers.length > 1 ? ' Filter by provider to read exact figures.' : ''),
      };
    }
    case 'converted': {
      const who = convertedFrom(currency.from);
      return {
        key: `converted ${currency.code} ${who}`,
        tone: 'info',
        lead: `Amounts are in ${currency.code}: ${who}.`,
        rest: "Those amounts are converted with the exchange rate of each invoice month, taken from the provider's own billing export.",
      };
    }
  }
}

/** App-wide notice for a workspace whose billing files are in more than one
 *  currency. Where they can be converted, it says which provider's amounts
 *  are and by what rate, since they no longer match that provider's own
 *  bill. Where they can't, amounts are summed as billed, so a total across
 *  those providers is not an amount of money and no amount carries a
 *  currency sign: it says why, and what still reads true. In the header, so
 *  it shows on every page; an `<output>`, an implicit status live region.
 *
 *  Dismissible until what it says changes or the app starts again. */
export function MixedCurrencyNotice({ currency }: Readonly<MixedCurrencyNoticeProps>): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const notice = noticeOf(currency);
  if (notice === null || dismissed === notice.key) return null;
  const { key, tone } = notice;
  return (
    <output className={`flex items-center justify-between gap-4 border-b px-4 py-1.5 [-webkit-app-region:no-drag] ${tone === 'warning' ? 'border-warning/40 bg-warning-muted' : 'border-border bg-bg-secondary'}`}>
      <div className="flex min-w-0 items-start gap-2">
        {tone === 'warning'
          ? <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
          : <Info size={15} className="mt-0.5 shrink-0 text-text-muted" aria-hidden="true" />}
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
