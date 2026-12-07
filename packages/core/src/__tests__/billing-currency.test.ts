import { describe, expect, it } from 'vitest';
import { currencyAmountPrefix, currencyCodes, currencyConversionPlan, isCurrencyCode, withCurrencyConversion, workspaceCurrencyOf } from '../query/billing-currency.js';
import { asProviderName } from '../types/branded.js';

const AWS = asProviderName('aws-main');
const GCP = asProviderName('gcp-main');
const AZURE = asProviderName('azure-main');

describe('isCurrencyCode', () => {
  it('takes three upper-case letters and nothing else', () => {
    expect(['USD', 'EUR', 'JPY'].every(isCurrencyCode)).toBe(true);
    expect(['usd', 'US', 'USDT', 'U$D', '', ' EUR', '€', 840, null, undefined].some(isCurrencyCode)).toBe(false);
  });
});

describe('currencyCodes', () => {
  it('keeps each valid code once, sorted', () => {
    expect(currencyCodes(['USD', 'EUR', 'USD', 'dollars', null, 'CHF'])).toEqual(['CHF', 'EUR', 'USD']);
  });
});

describe('workspaceCurrencyOf', () => {
  it('is the one currency every provider bills in', () => {
    expect(workspaceCurrencyOf([{ name: GCP, billingCurrencies: ['EUR'] }])).toEqual({ kind: 'single', code: 'EUR' });
    expect(workspaceCurrencyOf([
      { name: AWS, billingCurrencies: ['USD'] },
      { name: GCP, billingCurrencies: ['USD'] },
    ])).toEqual({ kind: 'single', code: 'USD' });
  });

  it('is mixed when the providers bill in different currencies, and says who bills in what', () => {
    expect(workspaceCurrencyOf([
      { name: AWS, billingCurrencies: ['USD'] },
      { name: GCP, billingCurrencies: ['EUR'] },
    ])).toEqual({
      kind: 'mixed',
      codes: ['EUR', 'USD'],
      providers: [{ provider: AWS, codes: ['USD'] }, { provider: GCP, codes: ['EUR'] }],
    });
  });

  it('is mixed when one provider\'s own files hold two currencies', () => {
    expect(workspaceCurrencyOf([{ name: AZURE, billingCurrencies: ['GBP', 'EUR'] }])).toEqual({
      kind: 'mixed',
      codes: ['EUR', 'GBP'],
      providers: [{ provider: AZURE, codes: ['EUR', 'GBP'] }],
    });
  });

  it('takes no side from a provider with no currency: no file yet, or files that name none', () => {
    expect(workspaceCurrencyOf([
      { name: AWS, billingCurrencies: ['USD'] },
      { name: GCP, billingCurrencies: [] },
      { name: AZURE },
    ])).toEqual({ kind: 'single', code: 'USD' });
  });

  it('is unknown with no provider, no currency, or only values that are not codes', () => {
    expect(workspaceCurrencyOf([])).toEqual({ kind: 'unknown' });
    expect(workspaceCurrencyOf([{ name: AWS }, { name: GCP, billingCurrencies: [] }])).toEqual({ kind: 'unknown' });
    expect(workspaceCurrencyOf([{ name: AWS, billingCurrencies: ['<b>usd</b>', 'DOLLARS'] }])).toEqual({ kind: 'unknown' });
  });
});

describe('currencyAmountPrefix', () => {
  const prefixOf = (code: string): string => currencyAmountPrefix({ kind: 'single', code });

  it('is the currency\'s sign, told apart from the others that share the dollar sign', () => {
    expect(['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD'].map(prefixOf)).toEqual(['$', '€', '£', '¥', 'CA$', 'A$']);
  });

  it('is the code and a no-break space where the currency has no sign, or is one Intl does not know', () => {
    expect(['CHF', 'SEK', 'XYZ'].map(prefixOf)).toEqual(['CHF\u00a0', 'SEK\u00a0', 'XYZ\u00a0']);
  });

  it('puts the space after any sign that ends in a letter, also one that is more than letters', () => {
    // The West African CFA franc's sign is "F CFA", with a space of its own.
    expect(prefixOf('XOF')).toMatch(/^F\sCFA\u00a0$/);
    // Asked a second time, the answer comes from the prefixes kept per code.
    expect(['XOF', 'CAD', 'CHF'].map(prefixOf)).toEqual([prefixOf('XOF'), 'CA$', 'CHF\u00a0']);
  });

  it('is empty over mixed currencies, and the dollar sign while the currency is not known', () => {
    expect(currencyAmountPrefix({ kind: 'mixed', codes: ['EUR', 'USD'], providers: [] })).toBe('');
    expect(currencyAmountPrefix({ kind: 'unknown' })).toBe('$');
  });
});

describe('currencyConversionPlan', () => {
  const aws = (codes: readonly string[]) => ({ name: AWS, type: 'aws' as const, billingCurrencies: codes });
  /** A GCP provider whose rows all carry a rate, but for those in `rateless`. */
  const gcp = (codes: readonly string[], rateless: readonly string[] = []) => ({ name: GCP, type: 'gcp' as const, billingCurrencies: codes, ratelessCurrencies: rateless });

  it('converts the providers that bill in anything but dollars, when each has a rate in its export', () => {
    expect([...currencyConversionPlan([aws(['USD']), gcp(['EUR'])])]).toEqual([GCP]);
    // A provider with dollar files among others is converted too: each row
    // carries its own rate, 1 on the dollar ones.
    expect([...currencyConversionPlan([aws(['USD']), gcp(['EUR', 'USD'])])]).toEqual([GCP]);
    // Two providers in two currencies, neither the dollar: both.
    expect([...currencyConversionPlan([gcp(['EUR']), { name: AZURE, type: 'gcp', billingCurrencies: ['GBP'], ratelessCurrencies: [] }])]).toEqual([GCP, AZURE]);
  });

  it('converts nothing where the workspace bills in one currency', () => {
    expect(currencyConversionPlan([aws(['USD']), gcp(['USD'])]).size).toBe(0);
    expect(currencyConversionPlan([aws([]), gcp(['EUR'])]).size).toBe(0);
    expect(currencyConversionPlan([]).size).toBe(0);
  });

  it('converts nothing where a provider that would need it has no rate, rather than some of them', () => {
    // AWS exports no rate: an AWS account billed in yuan stays as billed,
    // and so does the GCP one beside it, or the sum would still be mixed.
    expect(currencyConversionPlan([aws(['CNY']), gcp(['EUR'])]).size).toBe(0);
    expect(currencyConversionPlan([aws(['CNY', 'USD']), gcp(['USD'])]).size).toBe(0);
  });

  it('converts nothing where rows that would need it carry no rate in the files', () => {
    // An export without the rate column, or with rows that lack it: those
    // amounts would stay in euros under a dollar sign.
    expect(currencyConversionPlan([aws(['USD']), gcp(['EUR'], ['EUR'])]).size).toBe(0);
    expect(currencyConversionPlan([aws(['USD']), gcp(['EUR', 'GBP'], ['GBP'])]).size).toBe(0);
    // Not read is not known to be there.
    expect(currencyConversionPlan([aws(['USD']), { name: GCP, type: 'gcp', billingCurrencies: ['EUR'] }]).size).toBe(0);
    // Dollar rows need no rate: they are dollars as billed.
    expect([...currencyConversionPlan([aws(['USD']), gcp(['EUR', 'USD'], ['USD'])])]).toEqual([GCP]);
  });

  it('converts nothing for a single provider, which reads its rollup as billed', () => {
    expect(currencyConversionPlan([gcp(['EUR', 'USD'])]).size).toBe(0);
  });
});

describe('a workspace whose providers are converted', () => {
  const providers = withCurrencyConversion([
    { name: AWS, type: 'aws' as const, billingCurrencies: ['USD'] },
    { name: GCP, type: 'gcp' as const, billingCurrencies: ['EUR'] },
  ], new Set([GCP]));

  it('marks the planned providers, and clears a mark the plan no longer has', () => {
    expect(providers.map(p => p.convertTo)).toEqual([undefined, 'USD']);
    expect(withCurrencyConversion(providers, new Set()).map(p => p.convertTo)).toEqual([undefined, undefined]);
  });

  it('is in dollars, and says whose amounts are converted from what', () => {
    const currency = workspaceCurrencyOf(providers);
    expect(currency).toEqual({ kind: 'converted', code: 'USD', from: [{ provider: GCP, codes: ['EUR'] }] });
    expect(currencyAmountPrefix(currency)).toBe('$');
  });

  it('is the one currency it bills in when the files no longer mix, whatever is marked', () => {
    const allDollars = providers.map(p => ({ ...p, billingCurrencies: ['USD'] }));
    expect(workspaceCurrencyOf(allDollars)).toEqual({ kind: 'single', code: 'USD' });
  });
});
