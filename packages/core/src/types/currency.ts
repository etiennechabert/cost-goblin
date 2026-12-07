import type { ProviderName } from './branded.js';

/** The billing currencies one provider's synced files are in: ISO 4217 codes,
 *  upper case, sorted. Empty when it has no file yet, or its files carry no
 *  `BillingCurrency`. */
export interface ProviderCurrencies {
  readonly provider: ProviderName;
  readonly codes: readonly string[];
}

/** The currency a workspace that mixes billing currencies is converted to.
 *  The dollar because the one rate a billing export carries is against it:
 *  Google's, of the invoice month (`USD_RATE_COLUMN`). */
export type ConversionCurrency = 'USD';
export const CONVERSION_CURRENCY: ConversionCurrency = 'USD';

/** The currency a workspace's amounts are in, read from the `BillingCurrency`
 *  of its synced files:
 *
 *  - `single`: every provider bills in `code`. Amounts are shown in it, as
 *    the files give them.
 *  - `converted`: the files hold more than one currency, and every amount
 *    that is not in `code` is converted to it where it is read, with the
 *    rate its own export carries (`currencyConversionPlan`). `from` lists the
 *    providers whose amounts are converted, and what they bill in.
 *  - `mixed`: the files hold more than one currency and some of them cannot
 *    be converted. Amounts are summed as billed, so a sum across them adds
 *    unlike amounts: nothing is shown under one currency's sign and the app
 *    says which provider bills in what.
 *  - `unknown`: nothing is synced, or no file names its currency. */
export type WorkspaceCurrency =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'single'; readonly code: string }
  | { readonly kind: 'converted'; readonly code: ConversionCurrency; readonly from: readonly ProviderCurrencies[] }
  | { readonly kind: 'mixed'; readonly codes: readonly string[]; readonly providers: readonly ProviderCurrencies[] };

export const UNKNOWN_WORKSPACE_CURRENCY: WorkspaceCurrency = { kind: 'unknown' };
