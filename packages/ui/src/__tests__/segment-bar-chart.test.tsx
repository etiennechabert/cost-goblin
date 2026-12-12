import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SegmentBarChart } from '../components/segment-bar-chart.js';
import type { SegmentBar, SegmentSeries } from '../components/segment-bar-chart.js';

const SERIES: readonly SegmentSeries[] = [
  { key: 'used', label: 'Used', color: 'green' },
  { key: 'unused', label: 'Unused', color: 'red' },
];

const BARS: readonly SegmentBar[] = [
  { date: '2026-03-01', values: { used: 900, unused: 100 }, note: 'Utilization 90.0%' },
  { date: '2026-03-02', values: { used: 500 } },
];

afterEach(cleanup);

describe('SegmentBarChart', () => {
  it('names its series in a legend and labels the ends of the axis', () => {
    render(<SegmentBarChart title="Commitment cost" series={SERIES} bars={BARS} />);
    const chart = screen.getByRole('region', { name: 'Commitment cost' });
    expect(within(chart).getAllByRole('listitem').map(li => li.textContent)).toEqual(['Used', 'Unused']);
    expect(within(chart).getByText('Mar 1')).toBeDefined();
    expect(within(chart).getByText('Mar 2')).toBeDefined();
    // The axis tops out at the tallest bar.
    expect(within(chart).getByText('$1.0k')).toBeDefined();
  });

  it('gives the bar\'s total and each part\'s share of it, and no share where there is none', () => {
    const bars: readonly SegmentBar[] = [
      { date: '2026-03-01', values: { used: 900, unused: 100 } },
      // A correction took a part below zero: it is in the total, and no part of the bar.
      { date: '2026-03-02', values: { used: 500, unused: -100 } },
      { date: '2026-03-03', values: {} },
    ];
    const { container } = render(<SegmentBarChart title="Commitment cost" series={SERIES} bars={bars} totalLabel="Total cost" />);
    const [first, second, third] = container.querySelectorAll('.flex-1.flex-col.justify-end');
    if (first === undefined || second === undefined || third === undefined) throw new Error('expected three bars');
    const rows = (): (string | null)[] => [...screen.getByRole('status').querySelectorAll('p')].slice(1).map(p => p.textContent);

    fireEvent.mouseEnter(first);
    expect(rows()).toEqual(['Total cost$1.0k', 'Used$900.0090.0%', 'Unused$100.0010.0%']);
    fireEvent.mouseEnter(second);
    expect(rows()).toEqual(['Total cost$400.00', 'Used$500.00100.0%', 'Unused$-100.00']);
    fireEvent.mouseEnter(third);
    expect(rows()).toEqual(['Total cost$0.00', 'Used$0.00', 'Unused$0.00']);
  });

  it('calls the sum Total unless told otherwise', () => {
    const { container } = render(<SegmentBarChart title="Commitment cost" series={SERIES} bars={BARS} />);
    const first = container.querySelector('.flex-1.flex-col.justify-end');
    if (first === null) throw new Error('expected a bar');
    fireEvent.mouseEnter(first);
    expect(screen.getByRole('status').textContent).toContain('Total$1.0k');
  });

  it('lists the bar under the pointer, a missing part as zero, and clears on leave', () => {
    const { container } = render(<SegmentBarChart title="Commitment cost" series={SERIES} bars={BARS} />);
    const columns = container.querySelectorAll('.flex-1.flex-col.justify-end');
    const [first, second] = columns;
    if (first === undefined || second === undefined) throw new Error('expected two bars');

    fireEvent.mouseEnter(first);
    let tooltip = screen.getByRole('status');
    // The day's name is in the tooltip alone: the axis keeps 'Mar 1'.
    expect(tooltip.textContent).toContain('Sun, Mar 1');
    expect(tooltip.textContent).toContain('Used$900.00');
    expect(tooltip.textContent).toContain('Unused$100.00');
    expect(tooltip.textContent).toContain('Utilization 90.0%');

    fireEvent.mouseEnter(second);
    tooltip = screen.getByRole('status');
    expect(tooltip.textContent).toContain('Mon, Mar 2');
    expect(tooltip.textContent).toContain('Unused$0.00');
    expect(tooltip.textContent).not.toContain('Utilization');

    const plot = first.parentElement?.parentElement;
    if (plot === null || plot === undefined) throw new Error('no plot');
    fireEvent.mouseLeave(plot);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('labels a monthly bucket as its month', () => {
    render(<SegmentBarChart title="Commitment cost" series={SERIES} bars={[{ date: '2026-03-01', values: { used: 1 } }]} granularity="monthly" />);
    expect(screen.getByText('Mar 2026')).toBeDefined();
  });

  it('says so when there is nothing to draw', () => {
    render(<SegmentBarChart title="Commitment cost" series={SERIES} bars={[]} />);
    expect(screen.getByText('Nothing in this period.')).toBeDefined();
  });
});
