import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { asProviderName, type WorkspaceCurrency } from '@costgoblin/core/browser';
import { MixedCurrencyNotice } from '../components/mixed-currency-notice.js';

const AZURE = asProviderName('azure-main');

const EUR_AND_GBP: WorkspaceCurrency = {
  kind: 'mixed',
  codes: ['EUR', 'GBP'],
  providers: [{ provider: AZURE, codes: ['EUR', 'GBP'] }],
};

afterEach(() => { cleanup(); });

describe('MixedCurrencyNotice', () => {
  it('shows nothing for one currency, or while the currency is not known', () => {
    const view = render(<MixedCurrencyNotice currency={{ kind: 'single', code: 'EUR' }} />);
    expect(view.container.innerHTML).toBe('');
    view.rerender(<MixedCurrencyNotice currency={{ kind: 'unknown' }} />);
    expect(view.container.innerHTML).toBe('');
  });

  it('names the currencies the source bills in, and that the amounts are added without conversion', () => {
    render(<MixedCurrencyNotice currency={EUR_AND_GBP} />);
    const text = screen.getByRole('status').textContent;
    expect(text).toContain('This workspace mixes currencies: azure-main bills in EUR and GBP.');
    expect(text).toContain('without conversion');
    // A filter separates nothing: every figure of the source is in both.
    expect(text).not.toContain('Filter by provider');
  });

  it('stays dismissed until the currencies change', () => {
    const view = render(<MixedCurrencyNotice currency={EUR_AND_GBP} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
    // The same answer again, from the next check: still dismissed.
    view.rerender(<MixedCurrencyNotice currency={{ ...EUR_AND_GBP }} />);
    expect(screen.queryByRole('status')).toBeNull();
    // A third currency is news.
    view.rerender(<MixedCurrencyNotice currency={{
      kind: 'mixed',
      codes: ['EUR', 'GBP', 'USD'],
      providers: [{ provider: AZURE, codes: ['EUR', 'GBP', 'USD'] }],
    }} />);
    expect(screen.getByRole('status').textContent).toContain('azure-main bills in EUR and GBP and USD');
  });
});
