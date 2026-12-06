import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { asProviderName, type WorkspaceCurrency } from '@costgoblin/core/browser';
import { MixedCurrencyNotice } from '../components/mixed-currency-notice.js';

const AWS = asProviderName('aws-main');
const GCP = asProviderName('gcp-main');
const AZURE = asProviderName('azure-main');

const USD_AND_EUR: WorkspaceCurrency = {
  kind: 'mixed',
  codes: ['EUR', 'USD'],
  providers: [{ provider: AWS, codes: ['USD'] }, { provider: GCP, codes: ['EUR'] }],
};

afterEach(() => { cleanup(); });

describe('MixedCurrencyNotice', () => {
  it('shows nothing for one currency, or while the currency is not known', () => {
    const view = render(<MixedCurrencyNotice currency={{ kind: 'single', code: 'EUR' }} />);
    expect(view.container.innerHTML).toBe('');
    view.rerender(<MixedCurrencyNotice currency={{ kind: 'unknown' }} />);
    expect(view.container.innerHTML).toBe('');
  });

  it('says who bills in what, and that the amounts are added without conversion', () => {
    render(<MixedCurrencyNotice currency={USD_AND_EUR} />);
    const text = screen.getByRole('status').textContent;
    expect(text).toContain('This workspace mixes currencies: aws-main bills in USD, gcp-main in EUR.');
    expect(text).toContain('without conversion');
    expect(text).toContain('Filter by provider');
  });

  it('names both currencies of a provider whose own files hold two, and advises no provider filter', () => {
    render(<MixedCurrencyNotice currency={{ kind: 'mixed', codes: ['EUR', 'GBP'], providers: [{ provider: AZURE, codes: ['EUR', 'GBP'] }] }} />);
    const text = screen.getByRole('status').textContent;
    expect(text).toContain('azure-main bills in EUR and GBP.');
    expect(text).toContain('without conversion');
    // Its figures are in two currencies under any provider filter.
    expect(text).not.toContain('Filter by provider');
  });

  it('says whose amounts are converted to the workspace currency, and by what rate', () => {
    render(<MixedCurrencyNotice currency={{ kind: 'converted', code: 'USD', from: [{ provider: GCP, codes: ['EUR'] }] }} />);
    const text = screen.getByRole('status').textContent;
    expect(text).toContain('Amounts are in USD: gcp-main bills in EUR.');
    expect(text).toContain('exchange rate of each invoice month');
    expect(text).not.toContain('without conversion');
  });

  it('comes back when a dismissed mix becomes a conversion', () => {
    const view = render(<MixedCurrencyNotice currency={USD_AND_EUR} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    view.rerender(<MixedCurrencyNotice currency={{ kind: 'converted', code: 'USD', from: [{ provider: GCP, codes: ['EUR'] }] }} />);
    expect(screen.getByRole('status').textContent).toContain('Amounts are in USD');
  });

  it('stays dismissed until the currencies change', () => {
    const view = render(<MixedCurrencyNotice currency={USD_AND_EUR} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
    // The same answer again, from the next check: still dismissed.
    view.rerender(<MixedCurrencyNotice currency={{ ...USD_AND_EUR }} />);
    expect(screen.queryByRole('status')).toBeNull();
    // A third provider in a third currency is news.
    view.rerender(<MixedCurrencyNotice currency={{
      kind: 'mixed',
      codes: ['EUR', 'GBP', 'USD'],
      providers: [{ provider: AWS, codes: ['USD'] }, { provider: GCP, codes: ['EUR'] }, { provider: AZURE, codes: ['GBP'] }],
    }} />);
    expect(screen.getByRole('status').textContent).toContain('azure-main in GBP');
  });
});
