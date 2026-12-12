import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { StackedBarChart, bucketBars } from '../components/stacked-bar-chart.js';
import type { BarDay, HistogramTab } from '../components/stacked-bar-chart.js';
import { PaletteProvider } from '../hooks/use-palette.js';
import { takeMemoRenders } from './memo-renders.js';

vi.mock('react', async (importOriginal) =>
  (await import('./memo-renders.js')).withMemoSpy(await importOriginal<typeof import('react')>()));

beforeEach(() => {
  takeMemoRenders();
});

/** How many times the bar columns and the bar segments rendered since the
 *  last call (or the start of the test). */
function takeRenders(): Readonly<Record<string, number>> {
  return takeMemoRenders('BarColumn', 'BarSegment');
}

// Four days. Day 2 is the peak and adds RDS (absent the day before); day 3
// drops EC2 to zero and S3 by 40%; day 4 has no spend at all.
const DAYS: readonly BarDay[] = [
  { date: '2026-03-01', total: 100, breakdown: { EC2: 60, S3: 40 } },
  { date: '2026-03-02', total: 210, breakdown: { EC2: 150, S3: 50, RDS: 10 } },
  { date: '2026-03-03', total: 50, breakdown: { EC2: 0, S3: 30, RDS: 20 } },
  { date: '2026-03-04', total: 0, breakdown: {} },
];

function renderChart(ui: React.ReactElement) {
  return render(<PaletteProvider>{ui}</PaletteProvider>);
}

/** One column per bar, in date order. */
function columns(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll('.group.relative')].filter((el): el is HTMLElement => el instanceof HTMLElement);
}

function column(container: HTMLElement, index: number): HTMLElement {
  const col = columns(container)[index];
  if (col === undefined) throw new Error(`no bar ${String(index)}`);
  return col;
}

/** The bar a column draws from the baseline up: the stack of its segments. */
function bar(col: HTMLElement): HTMLElement {
  const stack = col.querySelector(':scope > .rounded-t-sm');
  if (!(stack instanceof HTMLElement)) throw new Error('column has no bar');
  return stack;
}

/** The empty part of a column, from the top of its bar to the top of the plot. */
function spaceAbove(col: HTMLElement): HTMLElement {
  const space = col.firstElementChild;
  if (!(space instanceof HTMLElement) || space === bar(col)) throw new Error('column has no space above its bar');
  return space;
}

/** The strip along a column's baseline that opens the day's tooltip, however
 *  short the bar; null on a day with nothing to read. */
function reach(col: HTMLElement): HTMLElement | null {
  const strip = col.querySelector(':scope > .absolute');
  return strip instanceof HTMLElement ? strip : null;
}

/** The stacked segments of a bar, largest first. */
function segments(col: HTMLElement): HTMLElement[] {
  return [...bar(col).children].filter((el): el is HTMLElement => el instanceof HTMLElement);
}

function segment(col: HTMLElement, index: number): HTMLElement {
  const seg = segments(col)[index];
  if (seg === undefined) throw new Error(`no segment ${String(index)}`);
  return seg;
}

/** The floating day tooltip, or null when none is open. */
function tooltip(): HTMLElement | null {
  // The day's total comes first; a previous-period total may follow it.
  const total = screen.queryAllByText(/^Total:/)[0];
  return total?.closest('.min-w-\\[280px\\]') ?? null;
}

function openTooltip(): HTMLElement {
  const tip = tooltip();
  if (!(tip instanceof HTMLElement)) throw new Error('no tooltip open');
  return tip;
}

/** The tooltip rows as "name value (pct)" text, in display order. */
function tooltipRows(): string[] {
  return [...openTooltip().querySelectorAll('.pointer-events-auto')].map(r => r.textContent);
}

/** The previous-period overlay's vertices. */
function polylinePoints(container: HTMLElement): [number, number][] {
  const attr = container.querySelector('polyline')?.getAttribute('points') ?? '';
  return attr.split(' ').filter(p => p.length > 0).map((pair): [number, number] => {
    const [x, y] = pair.split(',').map(Number);
    return [x ?? Number.NaN, y ?? Number.NaN];
  });
}

function barsArea(container: HTMLElement): HTMLElement {
  const area = container.querySelector('.items-end.z-10');
  if (!(area instanceof HTMLElement)) throw new Error('no bars area');
  return area;
}

/** How much of their color the plot has the unfocused segments show. */
function seriesAlpha(container: HTMLElement): string {
  return barsArea(container).style.getPropertyValue('--series-alpha');
}

/** Whether a segment draws the focused look: an opaque color of its own,
 *  outlined. The others read the plot's alpha. */
function looksFocused(seg: HTMLElement): boolean {
  const ownColor = /^rgb\(\d+, \d+, \d+\)$/.test(seg.style.backgroundColor);
  const readsPlotAlpha = seg.style.backgroundColor.endsWith('/ var(--series-alpha))');
  if (ownColor === readsPlotAlpha) throw new Error(`unexpected segment color ${seg.style.backgroundColor}`);
  expect(seg.style.boxShadow.includes('inset')).toBe(ownColor);
  return ownColor;
}

describe('bucketBars', () => {
  it('returns short series untouched', () => {
    expect(bucketBars(DAYS, 10)).toBe(DAYS);
  });

  it('merges consecutive bars into buckets dated by their first day', () => {
    const bars: BarDay[] = Array.from({ length: 10 }, (_, i) => ({
      date: `2026-03-${String(i + 1).padStart(2, '0')}`,
      total: i + 1,
      breakdown: i % 2 === 0 ? { a: i + 1 } : { b: i + 1 },
    }));

    // ceil(10 / 4) = 3 bars per bucket: [1..3] [4..6] [7..9] [10].
    expect(bucketBars(bars, 4)).toEqual([
      { date: '2026-03-01', total: 6, breakdown: { a: 4, b: 2 } },
      { date: '2026-03-04', total: 15, breakdown: { a: 5, b: 10 } },
      { date: '2026-03-07', total: 24, breakdown: { a: 16, b: 8 } },
      { date: '2026-03-10', total: 10, breakdown: { b: 10 } },
    ]);
  });
});

describe('StackedBarChart — layout', () => {
  it('scales bars to the peak day and labels both axes', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);

    expect(screen.getByText('Daily Costs')).toBeDefined();
    for (const label of ['$210.00', '$157.50', '$105.00', '$52.50', '$0.00']) {
      expect(screen.getByText(label)).toBeDefined();
    }

    const heights = columns(container).map(c => bar(c).style.height);
    expect(heights[1]).toBe('100%');
    expect(heights[3]).toBe('0%');
    // Zero-value segments are not drawn.
    expect(segments(column(container, 2))).toHaveLength(2);
    expect(segments(column(container, 1))).toHaveLength(3);

    // The first tick hugs the left edge, the last the right, the rest centre.
    expect(screen.getByText('03-01').className).not.toContain('translate-x');
    expect(screen.getByText('03-02').className).toContain('-translate-x-1/2');
    expect(screen.getByText('03-04').className).toContain('-translate-x-full');
    // Short series get the wider bar gap.
    expect(barsArea(container).style.gap).toBe('2px');
  });

  it('labels the axis, the tooltip and the drag edges by period for weekly and monthly bars', () => {
    const months: readonly BarDay[] = [
      { date: '2026-08-01', total: 10, breakdown: { EC2: 10 } },
      { date: '2026-09-01', total: 20, breakdown: { EC2: 20 } },
      { date: '2026-10-01', total: 0, breakdown: {} },
    ];
    const { container, rerender } = renderChart(<StackedBarChart days={months} granularity="monthly" onRangeSelect={vi.fn()} />);

    for (const label of ['Aug 2026', 'Sep 2026', 'Oct 2026']) expect(screen.getByText(label)).toBeDefined();
    fireEvent.mouseEnter(bar(column(container, 1)));
    expect(within(openTooltip()).getByText('Sep 2026')).toBeDefined();

    rerender(
      <PaletteProvider>
        <StackedBarChart
          days={[{ date: '2026-10-19', total: 5, breakdown: { EC2: 5 } }, { date: '2026-10-26', total: 5, breakdown: { EC2: 5 } }]}
          granularity="weekly"
        />
      </PaletteProvider>,
    );
    expect(screen.getByText('W43 2026')).toBeDefined();
    expect(screen.getByText('W44 2026')).toBeDefined();
  });

  it('thins the gap and the date ticks for long series', () => {
    const many: BarDay[] = Array.from({ length: 120 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      return { date: d, total: 10, breakdown: { a: 10 } };
    });
    const { container } = renderChart(<StackedBarChart days={many} title="Quarter" />);

    expect(screen.getByText('Quarter')).toBeDefined();
    expect(barsArea(container).style.gap).toBe('1px');
    // ceil(120 / 7) = 18 bars between ticks.
    expect(container.querySelectorAll('.bottom-0.left-12 span')).toHaveLength(7);
  });

  it('shows a loader while loading and an empty state once loaded', () => {
    const { rerender } = renderChart(<StackedBarChart days={[]} loading />);
    expect(screen.getByRole('status')).toBeDefined();
    expect(screen.queryByText('No daily data')).toBeNull();

    rerender(<PaletteProvider><StackedBarChart days={[]} loading expanded /></PaletteProvider>);
    expect(screen.getByRole('status').style.height).toBe('340px');

    rerender(<PaletteProvider><StackedBarChart days={[]} /></PaletteProvider>);
    expect(screen.getByText('No daily data')).toBeDefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('switches histogram tabs', async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn<(tab: HistogramTab) => void>();
    renderChart(<StackedBarChart days={DAYS} tab="service" onTabChange={onTabChange} />);

    expect(screen.getByRole('button', { name: 'Services' }).className).toContain('bg-accent');
    expect(screen.getByRole('button', { name: 'Groups' }).className).not.toContain('bg-accent');

    await user.click(screen.getByRole('button', { name: 'Products' }));
    expect(onTabChange).toHaveBeenCalledWith('product');
  });

  it('has no tabs without a change handler', () => {
    renderChart(<StackedBarChart days={DAYS} tab="service" />);
    expect(screen.queryByRole('button', { name: 'Services' })).toBeNull();
  });

  it('toggles expansion and grows when expanded', async () => {
    const user = userEvent.setup();
    const onExpandToggle = vi.fn<() => void>();
    const { container, rerender } = renderChart(<StackedBarChart days={DAYS} onExpandToggle={onExpandToggle} />);

    await user.click(screen.getByTitle('Expand'));
    expect(onExpandToggle).toHaveBeenCalledTimes(1);
    const area = () => container.querySelector('.relative.flex-1');
    expect(area() instanceof HTMLElement ? area()?.getAttribute('style') : null).toContain('min-height: 180px');

    rerender(<PaletteProvider><StackedBarChart days={DAYS} expanded onExpandToggle={onExpandToggle} /></PaletteProvider>);
    expect(screen.getByTitle('Collapse')).toBeDefined();
    expect(area()?.getAttribute('style')).toContain('min-height: 360px');
  });
});

describe('StackedBarChart — day tooltip', () => {
  it('breaks the hovered day down, largest first, with day-over-day deltas', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);

    fireEvent.mouseEnter(bar(column(container, 1)));

    const tip = openTooltip();
    expect(within(tip).getByText('2026-03-02')).toBeDefined();
    expect(within(tip).getByText(/^Total:/).textContent).toBe('Total: $210.00↑110.0%');
    expect(within(tip).getByText('↑110.0%').className).toContain('text-negative');
    // RDS is new today, so it has no delta against yesterday.
    expect(tooltipRows()).toEqual([
      'EC2$150.00 (71.4%)↑150.0%',
      'S3$50.00 (23.8%)↑25.0%',
      'RDS$10.00 (4.8%)',
    ]);
    // An early bar opens its tooltip on the far side.
    expect(tip.parentElement?.className).toContain('right-0');
    expect(within(tip).queryByText('Previous period')).toBeNull();
  });

  it('shows a drop in green and opens late tooltips on the left', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);

    fireEvent.mouseEnter(bar(column(container, 2)));

    const tip = openTooltip();
    expect(within(tip).getByText('↓76.2%').className).toContain('text-positive');
    expect(tooltipRows()).toEqual(['S3$30.00 (60.0%)↓40.0%', 'RDS$20.00 (40.0%)↑100.0%']);
    expect(within(tip).getByText('↓40.0%').className).toContain('text-positive');
    expect(within(tip).getByText('↑100.0%').className).toContain('text-negative');
    expect(tip.parentElement?.className).toContain('left-12');
  });

  it('has no deltas on the first day, and closes when the pointer leaves', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);

    fireEvent.mouseEnter(bar(column(container, 0)));
    expect(within(openTooltip()).getByText(/^Total:/).textContent).toBe('Total: $100.00');
    expect(tooltipRows()).toEqual(['EC2$60.00 (60.0%)', 'S3$40.00 (40.0%)']);

    const chartArea = container.querySelector('.relative.flex-1');
    if (chartArea === null) throw new Error('no chart area');
    fireEvent.mouseLeave(chartArea);
    expect(tooltip()).toBeNull();
  });

  // A column is as tall as the plot and its bar only as tall as the day's
  // cost, so most of a chart scaled by one spike is space above short bars.
  it('opens on a bar only, not in the space above it', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);

    fireEvent.mouseEnter(spaceAbove(column(container, 0)));
    expect(tooltip()).toBeNull();
    fireEvent.mouseEnter(column(container, 0));
    expect(tooltip()).toBeNull();

    fireEvent.mouseEnter(bar(column(container, 0)));
    expect(within(openTooltip()).getByText('2026-03-01')).toBeDefined();
  });

  it('closes, and drops the focused series, when the pointer moves up off the bar', () => {
    const onSegmentHover = vi.fn<(name: string | null) => void>();
    const { container } = renderChart(<StackedBarChart days={DAYS} onSegmentHover={onSegmentHover} />);
    const day1 = column(container, 0);

    fireEvent.mouseEnter(segment(day1, 0));
    expect(within(openTooltip()).getByText('2026-03-01')).toBeDefined();
    expect(onSegmentHover).toHaveBeenLastCalledWith('EC2');
    expect(seriesAlpha(container)).toBe('0.25');

    fireEvent.mouseEnter(spaceAbove(day1));
    expect(tooltip()).toBeNull();
    expect(onSegmentHover).toHaveBeenLastCalledWith(null);
    expect(seriesAlpha(container)).toBe('0.85');
    expect(segments(day1).map(looksFocused)).toEqual([false, false]);
  });

  it('follows the pointer from bar to bar, and stays open between them and on its own rows', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);

    fireEvent.mouseEnter(bar(column(container, 0)));
    // Leaving a bar closes nothing: the pointer may be crossing the gap to
    // the next column, or going to the tooltip, whose rows are there to be
    // pointed at. (mouseOut to a named element: the pointer stays in the chart.)
    fireEvent.mouseOut(bar(column(container, 0)), { relatedTarget: barsArea(container) });
    expect(within(openTooltip()).getByText('2026-03-01')).toBeDefined();
    const s3Row = within(openTooltip()).getByText('S3').closest('.pointer-events-auto');
    if (s3Row === null) throw new Error('no S3 row');
    fireEvent.mouseEnter(s3Row);
    expect(s3Row.className).toContain('bg-white/10');
    fireEvent.mouseOut(s3Row, { relatedTarget: openTooltip() });
    expect(within(openTooltip()).getByText('2026-03-01')).toBeDefined();

    fireEvent.mouseEnter(bar(column(container, 1)));
    expect(within(openTooltip()).getByText('2026-03-02')).toBeDefined();
    // A shorter neighbour's column, entered above its bar.
    fireEvent.mouseEnter(spaceAbove(column(container, 2)));
    expect(tooltip()).toBeNull();
  });

  // In a chart scaled by one spike a small day's bar is a couple of pixels
  // tall: no target for a pointer. A strip along the baseline opens the day
  // too, and a day whose credits outweigh its charges has no bar at all.
  it('opens from a strip along the baseline, whatever the height of the bar', () => {
    const days: readonly BarDay[] = [
      { date: '2026-03-01', total: 10_000, breakdown: { EC2: 10_000 } },
      { date: '2026-03-02', total: 1, breakdown: { S3: 1 } },
      { date: '2026-03-03', total: -30, breakdown: { EC2: 50, Refund: -80 } },
    ];
    const { container } = renderChart(<StackedBarChart days={days} />);

    const small = reach(column(container, 1));
    if (small === null) throw new Error('no strip under the small day');
    fireEvent.mouseEnter(small);
    expect(within(openTooltip()).getByText('2026-03-02')).toBeDefined();
    fireEvent.mouseEnter(spaceAbove(column(container, 1)));
    expect(tooltip()).toBeNull();

    const credited = reach(column(container, 2));
    if (credited === null) throw new Error('no strip under the credited day');
    fireEvent.mouseEnter(credited);
    expect(within(openTooltip()).getByText(/^Total:/).textContent).toBe('Total: $-30.00↓3100.0%');
    expect(tooltipRows()).toEqual(['EC2$50.00 (100.0%)']);
  });

  it('drops the focused series when the pointer moves from a segment to the strip', () => {
    const onSegmentHover = vi.fn<(name: string | null) => void>();
    const { container } = renderChart(<StackedBarChart days={DAYS} onSegmentHover={onSegmentHover} />);
    const day3 = column(container, 2);

    fireEvent.mouseEnter(segment(day3, 0));
    expect(onSegmentHover).toHaveBeenLastCalledWith('S3');
    const strip = reach(day3);
    if (strip === null) throw new Error('no strip under day 3');
    fireEvent.mouseEnter(strip);
    expect(onSegmentHover).toHaveBeenLastCalledWith(null);
    expect(within(openTooltip()).getByText('2026-03-03')).toBeDefined();
  });

  it('has nothing to point at on a day without spend', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);
    const day4 = column(container, 3);

    // The bar is 0% tall, with no minimum height and no segment, and no strip
    // lies under it: the column is all space, which closes the tooltip.
    expect(bar(day4).style.minHeight).toBe('0px');
    expect(segments(day4)).toHaveLength(0);
    expect(reach(day4)).toBeNull();
    // A day with spend, however little, keeps a bar that can be pointed at.
    expect(bar(column(container, 2)).style.minHeight).toBe('2px');
  });

  it('drops the tooltip when the hovered day leaves the data', () => {
    const { container, rerender } = renderChart(<StackedBarChart days={DAYS} />);
    fireEvent.mouseEnter(bar(column(container, 2)));
    expect(tooltip()).not.toBeNull();

    // A refresh (new range) no longer contains the hovered date.
    rerender(<PaletteProvider><StackedBarChart days={DAYS.slice(0, 2)} /></PaletteProvider>);
    expect(tooltip()).toBeNull();
  });

  it('compares against the previous period when it is supplied', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} previousTotals={[80, 0, 100, 10]} />);

    fireEvent.mouseEnter(bar(column(container, 0)));
    let tip = openTooltip();
    expect(within(tip).getAllByText(/^Total:/).map(t => t.textContent)).toEqual(['Total: $100.00↑25.0%', 'Total: $80.00']);
    expect(within(tip).getByText('Previous period')).toBeDefined();

    // A zero previous total gives no ratio and no previous-period line.
    fireEvent.mouseEnter(bar(column(container, 1)));
    tip = openTooltip();
    expect(within(tip).getByText(/^Total:/).textContent).toBe('Total: $210.00');
    expect(within(tip).queryByText('Previous period')).toBeNull();

    // The previous period is drawn as a dashed line over the bars, on the
    // same $210 scale (viewBox units: x across 0–1000, y down from the top).
    const expected: readonly (readonly [number, number])[] = [[0, 619.05], [333.33, 1000], [666.67, 523.81], [1000, 952.38]];
    const points = polylinePoints(container);
    expect(points).toHaveLength(expected.length);
    points.forEach(([x, y], i) => {
      expect(x).toBeCloseTo(expected[i]?.[0] ?? Number.NaN, 1);
      expect(y).toBeCloseTo(expected[i]?.[1] ?? Number.NaN, 1);
    });
  });

  it('draws a lone previous-period point at the centre', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS.slice(0, 1)} previousTotals={[50]} />);
    expect(polylinePoints(container)).toEqual([[500, 500]]);
  });

  it('skips the previous-period line when there is nothing to scale it by', () => {
    const { container, rerender } = renderChart(<StackedBarChart days={DAYS} previousTotals={[]} />);
    expect(container.querySelector('polyline')).toBeNull();

    const zero: BarDay[] = [{ date: '2026-03-01', total: 0, breakdown: {} }];
    rerender(<PaletteProvider><StackedBarChart days={zero} previousTotals={[0]} /></PaletteProvider>);
    expect(container.querySelector('polyline')).toBeNull();
  });
});

describe('StackedBarChart — series focus', () => {
  it('highlights the hovered segment in the tooltip and reports it', () => {
    const onSegmentHover = vi.fn<(name: string | null) => void>();
    const { container } = renderChart(<StackedBarChart days={DAYS} onSegmentHover={onSegmentHover} />);
    const day2 = column(container, 1);

    // Segments stack largest first: EC2, S3, RDS.
    fireEvent.mouseEnter(segment(day2, 1));
    expect(onSegmentHover).toHaveBeenLastCalledWith('S3');
    const s3Row = within(openTooltip()).getByText('S3').closest('.pointer-events-auto');
    expect(s3Row?.className).toContain('bg-white/10');
    // The other series fade, the focused one is outlined.
    expect(seriesAlpha(container)).toBe('0.25');
    expect(looksFocused(segment(day2, 0))).toBe(false);
    expect(looksFocused(segment(day2, 1))).toBe(true);

    // Pointing at a tooltip row moves the focus too.
    const ec2Row = within(openTooltip()).getByText('EC2').closest('.pointer-events-auto');
    if (ec2Row === null) throw new Error('no EC2 row');
    fireEvent.mouseEnter(ec2Row);
    expect(onSegmentHover).toHaveBeenLastCalledWith('EC2');
    fireEvent.mouseLeave(ec2Row);
    expect(onSegmentHover).toHaveBeenLastCalledWith(null);
    expect(seriesAlpha(container)).toBe('0.85');
    expect(segments(day2).map(looksFocused)).toEqual([false, false, false]);
  });

  it('dims everything but the series focused in another chart', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} highlightedGroup="EC2" />);
    const day1 = column(container, 0);

    expect(seriesAlpha(container)).toBe('0.25');
    expect(looksFocused(segment(day1, 0))).toBe(true);
    expect(looksFocused(segment(day1, 1))).toBe(false);

    fireEvent.mouseEnter(bar(day1));
    const ec2Row = within(openTooltip()).getByText('EC2').closest('.pointer-events-auto');
    expect(ec2Row?.className).toContain('bg-white/10');
  });

  // An element with its own opacity or filter is a compositing group of its
  // own, and Chromium regroups every one of them on each frame in which
  // anything on the page moves: with thousands of segments that was most of
  // a frame. The looks are colors (and a shadow), whatever is focused.
  it('gives no segment an opacity or a filter of its own', () => {
    const { container, rerender } = renderChart(<StackedBarChart days={DAYS} />);
    const effects = (): string[] => columns(container).flatMap(segments).flatMap(seg => [seg.style.opacity, seg.style.filter]);

    expect(new Set(effects())).toEqual(new Set(['']));
    rerender(<PaletteProvider><StackedBarChart days={DAYS} highlightedGroup="EC2" /></PaletteProvider>);
    expect(new Set(effects())).toEqual(new Set(['']));
  });

  it('fades between the looks only while the chart has few segments', () => {
    const transitions = (root: HTMLElement): Set<string> => new Set(columns(root).flatMap(segments).map(seg => seg.style.transition));
    const few = renderChart(<StackedBarChart days={DAYS} />);
    expect(transitions(few.container)).toEqual(new Set(['background-color 0.15s, box-shadow 0.15s']));
    few.unmount();

    // Days of 100 series each: 15 of them are the 1,500 segments a chart
    // still fades, one more segment is past it.
    const breakdown = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`series-${String(i)}`, i + 1]));
    const hundreds = (count: number): BarDay[] => Array.from({ length: count }, (_, i) => ({ date: `2026-03-${String(i + 1).padStart(2, '0')}`, total: 5050, breakdown }));
    const atLimit = renderChart(<StackedBarChart days={hundreds(15)} />);
    expect(transitions(atLimit.container)).toEqual(new Set(['background-color 0.15s, box-shadow 0.15s']));
    atLimit.unmount();

    const many: BarDay[] = [...hundreds(15), { date: '2026-03-16', total: 1, breakdown: { 'series-99': 1 } }];
    const { container } = renderChart(<StackedBarChart days={many} highlightedGroup="series-99" />);
    expect(columns(container).flatMap(segments)).toHaveLength(1501);
    expect(transitions(container)).toEqual(new Set(['none']));
    // The looks themselves don't depend on it.
    expect(seriesAlpha(container)).toBe('0.25');
    expect(looksFocused(segment(column(container, 0), 0))).toBe(true);
  });

  // A segment is a native button: the browser turns Enter and Space on it
  // into a click, which user-event does too. The key press itself must not
  // filter a second time.
  it('filters once on a segment click, Enter or Space', async () => {
    const user = userEvent.setup();
    const onSegmentClick = vi.fn<(name: string) => void>();
    const { container } = renderChart(<StackedBarChart days={DAYS} onSegmentClick={onSegmentClick} />);
    const day2 = column(container, 1);

    expect(segment(day2, 0).tagName).toBe('BUTTON');
    fireEvent.click(segment(day2, 0));
    segment(day2, 1).focus();
    await user.keyboard('{Enter}');
    segment(day2, 2).focus();
    await user.keyboard(' ');
    await user.keyboard('{Escape}');

    expect(onSegmentClick.mock.calls).toEqual([['EC2'], ['S3'], ['RDS']]);
  });

  // Filtering on a segment is not a press of anything around it: the plot is
  // a button of its own when it takes a drag selection. The plot's handlers
  // can't be watched from here, so a listener above the chart stands in.
  it('keeps a segment click, Enter and Space from a listener above the chart', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const keys = vi.fn<(key: string) => void>();
    const { container } = render(
      <div onClick={onClick} onKeyDown={(e) => { keys(e.key); }}>
        <PaletteProvider>
          <StackedBarChart days={DAYS} onSegmentClick={vi.fn()} onRangeSelect={vi.fn()} />
        </PaletteProvider>
      </div>,
    );
    const day2 = column(container, 1);

    fireEvent.click(segment(day2, 0));
    segment(day2, 1).focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onClick).not.toHaveBeenCalled();
    expect(keys).not.toHaveBeenCalled();

    // Any other key is not the segment's to keep.
    await user.keyboard('{Escape}');
    expect(keys.mock.calls).toEqual([['Escape']]);
  });

  it('draws plain segments when nothing filters', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);
    expect(segment(column(container, 0), 0).tagName).toBe('DIV');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

// A month of daily bars with a few hundred series is thousands of segments:
// rendering them all on every pointer move over the chart was about 3 ms of a
// frame. A hover re-renders what it changes.
describe('StackedBarChart — renders on hover', () => {
  // 3 bars with something to draw (2 + 3 + 2 segments), 1 without.
  const ALL = { BarColumn: 4, BarSegment: 7 };
  const NONE = { BarColumn: 0, BarSegment: 0 };

  it('renders no bar when the hovered day changes', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);
    expect(takeRenders()).toEqual(ALL);

    fireEvent.mouseEnter(bar(column(container, 1)));
    expect(within(openTooltip()).getByText('2026-03-02')).toBeDefined();
    expect(takeRenders()).toEqual(NONE);

    fireEvent.mouseEnter(bar(column(container, 2)));
    expect(within(openTooltip()).getByText('2026-03-03')).toBeDefined();
    expect(takeRenders()).toEqual(NONE);

    const chartArea = container.querySelector('.relative.flex-1');
    if (chartArea === null) throw new Error('no chart area');
    fireEvent.mouseLeave(chartArea);
    expect(tooltip()).toBeNull();
    expect(takeRenders()).toEqual(NONE);
  });

  it('renders only the segments whose focus changed when the focused series changes', () => {
    const { container } = renderChart(<StackedBarChart days={DAYS} />);
    takeRenders();

    // RDS is on days 2 and 3.
    fireEvent.mouseEnter(segment(column(container, 1), 2));
    expect(looksFocused(segment(column(container, 1), 2))).toBe(true);
    expect(looksFocused(segment(column(container, 2), 1))).toBe(true);
    expect(takeRenders()).toEqual({ BarColumn: 4, BarSegment: 2 });

    // To S3, on days 1 to 3: RDS loses the focus, S3 takes it.
    fireEvent.mouseEnter(segment(column(container, 1), 1));
    expect(looksFocused(segment(column(container, 1), 2))).toBe(false);
    expect(looksFocused(segment(column(container, 0), 1))).toBe(true);
    expect(takeRenders()).toEqual({ BarColumn: 4, BarSegment: 5 });

    // Entering another bar clears the focus, and S3 with it.
    fireEvent.mouseEnter(bar(column(container, 0)));
    expect(seriesAlpha(container)).toBe('0.85');
    expect(takeRenders()).toEqual({ BarColumn: 4, BarSegment: 3 });
  });

  it('renders only the segments of a series focused in another chart', () => {
    const { container, rerender } = renderChart(<StackedBarChart days={DAYS} />);
    takeRenders();

    rerender(<PaletteProvider><StackedBarChart days={DAYS} highlightedGroup="EC2" /></PaletteProvider>);
    // EC2 is drawn on days 1 and 2 (it costs nothing on day 3).
    expect(looksFocused(segment(column(container, 0), 0))).toBe(true);
    expect(takeRenders()).toEqual({ BarColumn: 4, BarSegment: 2 });
  });

  // The widget hands the chart new `onSegmentClick` and `onSegmentHover`
  // closures on each of its renders, and it renders on every cross-chart
  // hover: the chart reporting its own focus, for one.
  it('renders no bar when only its handlers are new, and calls the latest one', async () => {
    const first = vi.fn<(name: string) => void>();
    const latest = vi.fn<(name: string) => void>();
    const { container, rerender } = renderChart(
      <StackedBarChart days={DAYS} onSegmentClick={(name) => { first(name); }} onSegmentHover={() => { /* a new closure */ }} />,
    );
    expect(takeRenders()).toEqual(ALL);

    rerender(
      <PaletteProvider>
        <StackedBarChart days={DAYS} onSegmentClick={(name) => { latest(name); }} onSegmentHover={() => { /* another */ }} />
      </PaletteProvider>,
    );
    expect(takeRenders()).toEqual(NONE);

    fireEvent.click(segment(column(container, 1), 0));
    segment(column(container, 1), 1).focus();
    await userEvent.setup().keyboard('{Enter}');
    expect(first).not.toHaveBeenCalled();
    expect(latest.mock.calls).toEqual([['EC2'], ['S3']]);
  });

  it('draws buttons or plain segments again when the click handler comes or goes', () => {
    const { container, rerender } = renderChart(<StackedBarChart days={DAYS} />);
    takeRenders();

    rerender(<PaletteProvider><StackedBarChart days={DAYS} onSegmentClick={vi.fn()} /></PaletteProvider>);
    expect(segment(column(container, 0), 0).tagName).toBe('BUTTON');
    expect(takeRenders()).toEqual(ALL);

    rerender(<PaletteProvider><StackedBarChart days={DAYS} /></PaletteProvider>);
    expect(segment(column(container, 0), 0).tagName).toBe('DIV');
    expect(takeRenders()).toEqual(ALL);
  });
});

describe('StackedBarChart — drag to zoom', () => {
  /** Pin a 400px-wide bars area (100px per bar) and drag across it. */
  function drag(container: HTMLElement, fromX: number, toX: number, release = true): void {
    const area = barsArea(container);
    area.getBoundingClientRect = () => new DOMRect(0, 0, 400, 200);
    fireEvent.mouseDown(area, { clientX: fromX, clientY: 50, button: 0 });
    fireEvent.mouseMove(window, { clientX: toX, clientY: 50 });
    if (release) fireEvent.mouseUp(window);
  }

  it('labels the dragged span live and reports the selected bars', () => {
    const onRangeSelect = vi.fn<(startIdx: number, endIdx: number) => void>();
    const { container } = renderChart(<StackedBarChart days={DAYS} onRangeSelect={onRangeSelect} />);

    const area = barsArea(container);
    expect(area.getAttribute('role')).toBe('button');
    expect(area.className).toContain('cursor-crosshair');

    fireEvent.mouseEnter(bar(column(container, 1)));
    expect(tooltip()).not.toBeNull();

    drag(container, 110, 390, false);
    // The edge labels name the first and last bar under the overlay, and the
    // day tooltip gets out of the way while dragging.
    expect(screen.getByText('Mar 2')).toBeDefined();
    expect(screen.getByText('Mar 4')).toBeDefined();
    expect(tooltip()).toBeNull();

    fireEvent.mouseUp(window);
    expect(onRangeSelect).toHaveBeenCalledWith(1, 3);
    expect(screen.queryByText('Mar 2')).toBeNull();
  });

  it('is not draggable while loading or without a handler', () => {
    const onRangeSelect = vi.fn<(startIdx: number, endIdx: number) => void>();
    const { container, rerender } = renderChart(<StackedBarChart days={DAYS} onRangeSelect={onRangeSelect} loading />);

    drag(container, 10, 390);
    expect(onRangeSelect).not.toHaveBeenCalled();

    rerender(<PaletteProvider><StackedBarChart days={DAYS} /></PaletteProvider>);
    expect(barsArea(container).getAttribute('role')).toBeNull();
    expect(barsArea(container).className).not.toContain('cursor-crosshair');
  });
});
