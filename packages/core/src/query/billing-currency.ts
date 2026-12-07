import type { ProviderName } from '../types/branded.js';
import type { ProviderType } from '../types/config.js';
import type { ConversionCurrency, ProviderCurrencies, WorkspaceCurrency } from '../types/currency.js';
import { CONVERSION_CURRENCY, UNKNOWN_WORKSPACE_CURRENCY } from '../types/currency.js';
import { USD_RATE_COLUMN } from './provider-projection.js';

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
  /** Set by `withCurrencyConversion` on a provider whose amounts are
   *  converted where they are read. */
  readonly convertTo?: ConversionCurrency | undefined;
}

/** Each provider's billing currencies, without those that name none. */
function billedBy(providers: readonly BilledProvider[]): ProviderCurrencies[] {
  return providers
    .map(p => ({ provider: p.name, codes: currencyCodes(p.billingCurrencies ?? []) }))
    .filter(p => p.codes.length > 0);
}

/** The currency of a workspace, from each provider's billing currencies (the
 *  `billingCurrencies` of its `ProviderSourceSpec`). A provider with none (no
 *  file yet, or files that don't name a currency) says nothing either way.
 *  Providers that went through `withCurrencyConversion` and are converted
 *  make the workspace `converted`: its amounts are in one currency. */
export function workspaceCurrencyOf(providers: readonly BilledProvider[]): WorkspaceCurrency {
  const perProvider = billedBy(providers);
  const codes = currencyCodes(perProvider.flatMap(p => p.codes));
  const [only] = codes;
  if (only === undefined) return UNKNOWN_WORKSPACE_CURRENCY;
  if (codes.length === 1) return { kind: 'single', code: only };
  const converted = new Set(providers.filter(p => p.convertTo !== undefined).map(p => p.name));
  if (converted.size > 0) {
    return { kind: 'converted', code: CONVERSION_CURRENCY, from: perProvider.filter(p => converted.has(p.provider)) };
  }
  return { kind: 'mixed', codes, providers: perProvider };
}

/** The providers whose amounts have to be converted for a workspace that
 *  mixes billing currencies to add up in `CONVERSION_CURRENCY`, by name; none
 *  when it bills in one currency, or cannot be converted. It can when:
 *
 *  - more than one provider is configured. One provider reads its rollup,
 *    whose partitions hold amounts as billed; several always read the raw
 *    files (`resolveRollupSource`), where the conversion is applied.
 *  - every provider that bills in anything else has the rate in its export
 *    (`USD_RATE_COLUMN`), and in its files: none of its other currencies is
 *    among its `ratelessCurrencies`, which have to have been read. A row
 *    without a rate stays as billed, so converting around it, or converting
 *    some providers and not others, would still add unlike amounts, under a
 *    sign that says otherwise. */
export function currencyConversionPlan(
  providers: readonly (BilledProvider & { readonly type: ProviderType; readonly ratelessCurrencies?: readonly string[] | undefined })[],
): ReadonlySet<ProviderName> {
  const none = new Set<ProviderName>();
  if (providers.length < 2) return none;
  const billed = billedBy(providers);
  if (currencyCodes(billed.flatMap(p => p.codes)).length < 2) return none;
  const byName = new Map(providers.map(p => [p.name, p]));
  const foreign = billed.filter(p => p.codes.some(code => code !== CONVERSION_CURRENCY));
  const convertible = foreign.every(p => {
    const provider = byName.get(p.provider);
    if (provider === undefined || USD_RATE_COLUMN[provider.type] === null) return false;
    const rateless = provider.ratelessCurrencies;
    return rateless !== undefined && !p.codes.some(code => code !== CONVERSION_CURRENCY && rateless.includes(code));
  });
  return convertible ? new Set(foreign.map(p => p.provider)) : none;
}

/** `providers` with `convertTo` set on those `plan` names, and cleared on the
 *  others. */
export function withCurrencyConversion<P extends BilledProvider>(
  providers: readonly P[],
  plan: ReadonlySet<ProviderName>,
): (P & { readonly convertTo: ConversionCurrency | undefined })[] {
  return providers.map(p => ({ ...p, convertTo: plan.has(p.name) ? CONVERSION_CURRENCY : undefined }));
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
    case 'converted': return prefixOfCode(currency.code);
  }
}
