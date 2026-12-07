import { useState } from 'react';
import type { ProviderCurrencies, WorkspaceCurrency } from '@costgoblin/core/browser';
import { TriangleAlert, X } from 'lucide-react';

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

/** App-wide notice for a workspace whose billing files are in more than one
 *  currency. Amounts are summed as billed, without conversion, so a total
 *  across those providers is not an amount of money and no amount carries a
 *  currency sign: this says why, and what still reads true. In the header, so
 *  it shows on every page; an `<output>`, an implicit status live region.
 *
 *  Dismissible until the set of currencies changes or the app starts again:
 *  the missing signs stay as the reminder. */
export function MixedCurrencyNotice({ currency }: Readonly<MixedCurrencyNoticeProps>): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (currency.kind !== 'mixed') return null;
  const signature = billsIn(currency.providers);
  if (dismissed === signature) return null;
  return (
    <output className="flex items-center justify-between gap-4 border-b border-warning/40 bg-warning-muted px-4 py-1.5 [-webkit-app-region:no-drag]">
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        <p className="min-w-0 text-xs text-text-secondary">
          <span className="font-medium text-text-primary">This workspace mixes currencies: {signature}.</span>
          {' '}Amounts are added as billed, without conversion, so a total across them is not a real amount and no currency sign is shown.
          {/* One provider whose own files hold two currencies: its figures
              stay mixed under a provider filter. */}
          {currency.providers.length > 1 && ' Filter by provider to read exact figures.'}
        </p>
      </div>
      <button
        type="button"
        className="inline-flex shrink-0 items-center rounded-md px-2.5 py-1 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary"
        aria-label="Dismiss"
        onClick={() => { setDismissed(signature); }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </output>
  );
}
