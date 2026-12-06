import { describe, expect, it } from 'vitest';
import { currencyAmountPrefix, currencyCodes, isCurrencyCode, workspaceCurrencyOf } from '../query/billing-currency.js';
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
