import type { ProviderName } from './branded.js';

/** The billing currencies one provider's synced files are in: ISO 4217 codes,
 *  upper case, sorted. Empty when it has no file yet, or its files carry no
 *  `BillingCurrency`. */
export interface ProviderCurrencies {
  readonly provider: ProviderName;
  readonly codes: readonly string[];
}

/** The currency a workspace's amounts are in, read from the `BillingCurrency`
 *  of its source's synced files:
 *
 *  - `single`: the files bill in `code`. Amounts are shown in it, as the
 *    files give them.
 *  - `mixed`: the files hold more than one currency. Amounts are summed as
 *    billed, so a sum across them adds unlike amounts: nothing is shown
 *    under one currency's sign and the app says what the source bills in.
 *  - `unknown`: nothing is synced, or no file names its currency. */
export type WorkspaceCurrency =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'single'; readonly code: string }
  | { readonly kind: 'mixed'; readonly codes: readonly string[]; readonly providers: readonly ProviderCurrencies[] };

export const UNKNOWN_WORKSPACE_CURRENCY: WorkspaceCurrency = { kind: 'unknown' };
