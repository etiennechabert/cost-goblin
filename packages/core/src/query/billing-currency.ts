import type { ProviderName } from '../types/branded.js';
import type { ProviderCurrencies, WorkspaceCurrency } from '../types/currency.js';
import { UNKNOWN_WORKSPACE_CURRENCY } from '../types/currency.js';

/** An ISO 4217 code as the files spell it once upper-cased. The value comes
 *  from a billing file and ends up in the UI and in MCP answers, so anything
 *  else (a longer string, a symbol) is not taken as a currency. */
const CURRENCY_CODE = /^[A-Z]{3}$/;

export function isCurrencyCode(value: unknown): value is string {
  return typeof value === 'string' && CURRENCY_CODE.test(value);
}

/** The valid codes among `values`, each once, sorted. */
export function currencyCodes(values: readonly unknown[]): string[] {
  return [...new Set(values.filter(isCurrencyCode))].sort((a, b) => a.localeCompare(b));
}

/** What `workspaceCurrencyOf` reads of a provider. */
interface BilledProvider {
  readonly name: ProviderName;
  readonly billingCurrencies?: readonly string[] | undefined;
}

/** Each provider's billing currencies, without those that name none. */
function billedBy(providers: readonly BilledProvider[]): ProviderCurrencies[] {
  return providers
    .map(p => ({ provider: p.name, codes: currencyCodes(p.billingCurrencies ?? []) }))
    .filter(p => p.codes.length > 0);
}

/** The currency of a workspace, from its source's billing currencies (the
 *  `billingCurrencies` of its `ProviderSourceSpec`). A source with none (no
 *  file yet, or files that don't name a currency) is `unknown`. */
export function workspaceCurrencyOf(providers: readonly BilledProvider[]): WorkspaceCurrency {
  const perProvider = billedBy(providers);
  const codes = currencyCodes(perProvider.flatMap(p => p.codes));
  const [only] = codes;
  if (only === undefined) return UNKNOWN_WORKSPACE_CURRENCY;
  if (codes.length === 1) return { kind: 'single', code: only };
  return { kind: 'mixed', codes, providers: perProvider };
}

/** The sign of `code` as en-US writes it: "$", "€", "CA$", or the code itself
 *  where the currency has none ("CHF"). */
function signOfCode(code: string): string {
  try {
    const parts = new Intl.NumberFormat('en-US', { style: 'currency', currency: code, currencyDisplay: 'symbol' }).formatToParts(0);
    return parts.find(part => part.type === 'currency')?.value ?? code;
  } catch {
    // Not a code Intl takes: the code as it is says more than a wrong sign.
    return code;
  }
}

/** The prefix of each code asked for so far. Building an `Intl.NumberFormat`
 *  is slow, and an MCP answer asks once for every amount it writes. */
const PREFIX_OF_CODE = new Map<string, string>();

function prefixOfCode(code: string): string {
  const known = PREFIX_OF_CODE.get(code);
  if (known !== undefined) return known;
  const sign = signOfCode(code);
  // A sign that ends in a letter reads as a word ("CHF", the CFA franc's
  // "F CFA"), so it takes a no-break space before the number.
  const prefix = /\p{L}$/u.test(sign) ? `${sign}\u00a0` : sign;
  // Only what can be a code is kept: the codes are few, other strings are not.
  if (isCurrencyCode(code)) PREFIX_OF_CODE.set(code, prefix);
  return prefix;
}

/** What stands before an amount of the workspace: "$", "€", "CHF " (a code
 *  reads as a word, so it takes a no-break space). Empty over mixed
 *  currencies, which no one sign is true of, and the dollar sign while the
 *  currency is not known, as before the app read it. The app's views and the
 *  MCP answers write their amounts with the same one, and the telemetry
 *  scrubber finds an amount by it (`AMOUNT_RE` in `telemetry/scrub.ts`). */
export function currencyAmountPrefix(currency: WorkspaceCurrency): string {
  switch (currency.kind) {
    case 'unknown': return '$';
    case 'mixed': return '';
    case 'single': return prefixOfCode(currency.code);
  }
}
