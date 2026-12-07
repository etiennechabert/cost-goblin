import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { asDollars, asEntityRef } from '@costgoblin/core/browser';
import type { TrendRow } from '@costgoblin/core/browser';
import { PaletteProvider } from '../hooks/use-palette.js';
import { WaterfallChart } from '../components/waterfall-chart.js';
import { ParetoChart } from '../components/pareto-chart.js';
import { BurndownChart } from '../components/burndown-chart.js';
import { PriceVolumeChart } from '../components/price-volume-chart.js';
import { HeatmapChart } from '../components/heatmap-chart.js';
import { TreemapChart } from '../components/treemap-chart.js';
import { buildWaterfall } from '../lib/waterfall.js';
import { buildPareto } from '../lib/concentration.js';
import type { PriceVolumeDecomp } from '../lib/price-volume.js';

// Hover behaviour of the hand-drawn analysis charts. The mocked ResizeObserver
// (setup.ts) reports an 800px-wide container, and in jsdom visx's localPoint
// falls back to clientX, so a mouse move at clientX lands at that SVG x.

function renderChart(ui: React.ReactElement) {
  return render(<PaletteProvider>{ui}</PaletteProvider>);
}

async function hover(container: HTMLElement, selector: string, clientX = 0): Promise<HTMLElement> {
  const target = await waitFor(() => {
    const el = container.querySelector(selector);
    if (el === null) throw new Error(`no element matches ${selector}`);
    return el;
  });
  fireEvent.mouseMove(target, { clientX, clientY: 40 });
  return screen.findByRole('tooltip');
}

function trendRow(entity: string, previousCost: number, currentCost: number): TrendRow {
  return {
    entity: asEntityRef(entity),
    previousCost: asDollars(previousCost),
    currentCost: asDollars(currentCost),
    delta: asDollars(currentCost - previousCost),
    percentChange: previousCost === 0 ? 0 : ((currentCost - previousCost) / previousCost) * 100,
  };
}

describe('WaterfallChart', () => {
  // $9.3k → $11.2k: a change small next to the totals.
  const model = buildWaterfall([trendRow('EC2', 6000, 7500), trendRow('VPC', 2000, 2300), trendRow('S3', 1300, 1400)], 8);

  it('zooms the axis onto a small change and draws the totals cut', async () => {
    const { container } = renderChart(<WaterfallChart model={model} title="Service bridge" />);
    await waitFor(() => { expect(container.querySelectorAll('[data-cut]')).toHaveLength(2); });
    // The axis floor sits under the lowest level, not at $0.
    expect(screen.getByText('$8.3k')).toBeDefined();
    expect(screen.queryByText('$0.00')).toBeNull();
    // Both totals and the biggest movers carry a value label.
    expect(screen.getByText('$9.3k')).toBeDefined();
    expect(screen.getByText('+$1.5k')).toBeDefined();
  });

  it('draws the totals from $0 when a credit takes the running level below zero', async () => {
    // Start $100, a $150 credit, then +$20: the axis spans -$50..$100 uncut.
    const credit = buildWaterfall([trendRow('Credits', 0, -150), trendRow('EC2', 100, 120)], 8);
    const { container } = renderChart(<WaterfallChart model={credit} title="Service bridge" />);
    const anchors = await waitFor(() => {
      const start = container.querySelector('[data-anchor="start"]');
      const end = container.querySelector('[data-anchor="end"]');
      if (start === null || end === null) throw new Error('anchors not drawn');
      return { start, end };
    });
    // 178px plot from y=20 over $150: $0 sits at 20 + (100/150)·178.
    const zeroY = 20 + (100 / 150) * 178;
    const bottomOf = (el: Element): number => Number(el.getAttribute('y')) + Number(el.getAttribute('height'));
    // Start ($100) rises from $0, not from the -$50 axis floor.
    expect(bottomOf(anchors.start)).toBeCloseTo(zeroY);
    // End (-$30) hangs below $0.
    expect(Number(anchors.end.getAttribute('y'))).toBeCloseTo(zeroY);
    expect(bottomOf(anchors.end)).toBeCloseTo(20 + (130 / 150) * 178);
  });

  it('explains a mover on hover', async () => {
    const { container } = renderChart(<WaterfallChart model={model} title="Service bridge" />);
    const tip = await hover(container, '[data-step="VPC"]');
    expect(tip.textContent).toContain('VPC');
    expect(tip.textContent).toContain('+$300.00');
    expect(tip.textContent).toContain('Running total');
  });
});

describe('ParetoChart', () => {
  it('shows cost, share, cumulative share and rank on hover', async () => {
    const model = buildPareto([{ name: 'EC2', cost: 600 }, { name: 'S3', cost: 300 }, { name: 'RDS', cost: 100 }], 3);
    const { container } = renderChart(<ParetoChart model={model} title="Service concentration" />);
    const tip = await hover(container, '[data-point="S3"]');
    expect(tip.textContent).toContain('S3');
    expect(tip.textContent).toContain('$300.00');
    expect(tip.textContent).toContain('Share of spend30.0%');
    expect(tip.textContent).toContain('Top 2 together90.0%');
    expect(tip.textContent).toContain('2 of 3');
  });
});

describe('BurndownChart', () => {
  const current = [
    { dayIndex: 0, date: '2026-09-15', cumulative: 100 },
    { dayIndex: 1, date: '2026-09-16', cumulative: 220 },
    { dayIndex: 3, date: '2026-09-18', cumulative: 400 },
  ];
  const previous = [
    { dayIndex: 0, date: '2026-08-15', cumulative: 90 },
    { dayIndex: 1, date: '2026-08-16', cumulative: 200 },
    { dayIndex: 2, date: '2026-08-17', cumulative: 300 },
  ];
  // 800px container: the plot runs from x=56 over 728px, one day per 728/9px.
  const PLOT_LEFT = 56;
  const DAY_PX = 728 / 9;

  function renderBurndown() {
    return renderChart(
      <BurndownChart current={current} previous={previous} totalDays={10} projected={1000} periodStart="2026-09-15" title="Pacing" />,
    );
  }

  it('compares both periods at the hovered day', async () => {
    const { container } = renderBurndown();
    const tip = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 2 * DAY_PX);
    expect(tip.textContent).toContain('Sep 17 · day 3');
    // Day 3 had no spend this period: the running total carries over.
    expect(tip.textContent).toContain('This period$220.00');
    expect(tip.textContent).toContain('Previous period$300.00');
    expect(tip.textContent).toContain('Difference$-80.00 (-26.7%)');
  });

  it('dates the previous period, which is the preceding N days', async () => {
    const { container } = renderChart(
      <BurndownChart
        current={current}
        previous={previous}
        totalDays={10}
        projected={1000}
        periodStart="2026-09-15"
        previousStart="2026-09-05"
        title="Pacing"
      />,
    );
    const tip = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 2 * DAY_PX);
    expect(tip.textContent).toContain('Previous · Sep 7$300.00');
  });

  it('dates a shorter previous period no later than its last day', async () => {
    // A 10-day period against one that ended after 8 days: days 9 and 10 have
    // no counterpart, and the previous total stays dated on its own last day.
    const { container } = renderChart(
      <BurndownChart
        current={current}
        previous={previous}
        totalDays={10}
        projected={1000}
        periodStart="2026-09-15"
        previousStart="2026-09-05"
        previousEnd="2026-09-12"
        title="Pacing"
      />,
    );
    const inside = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 7 * DAY_PX);
    expect(inside.textContent).toContain('Previous · Sep 12$300.00');
    const past = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 9 * DAY_PX);
    expect(past.textContent).toContain('Previous · Sep 12$300.00');
    expect(past.textContent).not.toContain('Sep 14');
  });

  it('switches to the projection past the last data day', async () => {
    const { container } = renderBurndown();
    const tip = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 9 * DAY_PX);
    expect(tip.textContent).toContain('Sep 24 · day 10');
    expect(tip.textContent).toContain('Projected$1.0k');
  });

  it('gives the likely range and how the projection is computed on a projected day only', async () => {
    const { container } = renderChart(
      <BurndownChart
        current={current}
        totalDays={10}
        projected={1000}
        projectedRange={{ low: 700, high: 1600 }}
        projectionNote="Spend so far, plus the median day."
        periodStart="2026-09-15"
        title="Pacing"
      />,
    );
    // Day 10 is the period's last: the range is the one given.
    const last = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 9 * DAY_PX);
    expect(container.querySelector('[data-testid="burndown-projection-range"]')).not.toBeNull();
    expect(last.textContent).toContain('Likely range$700.00 – $1.6k');
    expect(last.textContent).toContain('Spend so far, plus the median day.');
    // Day 7 is halfway between the last data day (day 4, $400) and the end.
    const halfway = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 6 * DAY_PX);
    expect(halfway.textContent).toContain('Projected$700.00');
    expect(halfway.textContent).toContain('Likely range$550.00 – $1.0k');
    const actual = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 1 * DAY_PX);
    expect(actual.textContent).not.toContain('Likely range');
    expect(actual.textContent).not.toContain('Spend so far');
  });

  describe('against a budget', () => {
    // $400 after day 4 of 10, projected to $1,000, likely $700 to $1,600.
    function withBudget(budget: number, projected: number | null = 1000) {
      return renderChart(
        <BurndownChart
          current={current}
          totalDays={10}
          projected={projected}
          projectedRange={{ low: 700, high: 1600 }}
          budget={budget}
          periodStart="2026-09-15"
          title="Pacing"
        />,
      );
    }
    const overMarks = (container: HTMLElement): Element | null => container.querySelector('[data-testid="burndown-over-budget"]');
    const strokes = (group: Element | null): (string | null)[] => [...(group?.querySelectorAll('path') ?? [])].map(p => p.getAttribute('stroke'));

    it('draws nothing above the budget line when even the high end of the range fits', async () => {
      const { container } = withBudget(2000);
      await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 9 * DAY_PX);
      // The zone above the line is there, as a strip nothing reaches.
      expect(Number(container.querySelector('[data-testid="burndown-over-zone"]')?.getAttribute('height'))).toBeGreaterThan(0);
      expect(overMarks(container)).toBeNull();
      expect(screen.queryByText('Over budget')).toBeNull();
      expect(container.querySelector('[data-testid="burndown-projection-end"]')?.getAttribute('fill')).toBe('var(--color-accent)');
    });

    it('draws the part of the range above the line in amber when the projection fits', async () => {
      const { container } = withBudget(1200);
      await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 9 * DAY_PX);
      const over = overMarks(container);
      expect(over?.querySelector('polygon')?.getAttribute('fill')).toContain('var(--color-warning)');
      expect(over?.getAttribute('clip-path')).toMatch(/-over\)$/);
      expect(screen.getByText('Over budget')).toBeDefined();
      // The projection ends under the line, in its own color.
      expect(container.querySelector('[data-testid="burndown-projection-end"]')?.getAttribute('fill')).toBe('var(--color-accent)');
    });

    it('draws what is above the line in red when the projection is over, and names it so in the tooltip', async () => {
      const { container } = withBudget(800);
      const last = await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 9 * DAY_PX);
      expect(last.textContent).toContain('Projected$1.0k');
      expect(strokes(overMarks(container))).toEqual(['var(--color-negative)', 'var(--color-negative)']);
      expect(container.querySelector('[data-testid="burndown-projection-end"]')?.getAttribute('fill')).toBe('var(--color-negative)');
      // The spend so far ($400) is under the line: its dot keeps its color.
      const dots = [...container.querySelectorAll('svg > circle')].map(c => c.getAttribute('fill'));
      expect(dots).toEqual(['var(--color-accent)', 'var(--color-negative)']);
    });

    it('draws a spend that is already over in red, with or without a projection', async () => {
      const { container } = withBudget(300, null);
      await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 1 * DAY_PX);
      expect(strokes(overMarks(container))).toEqual(['var(--color-negative)']);
      expect(container.querySelector('svg > circle')?.getAttribute('fill')).toBe('var(--color-negative)');
    });

    it('keeps the days a spend was over the line on the chart after a credit brought it back under', async () => {
      // $1,200 on day 2, then a $300 credit: $900 on day 4, heading for $950.
      const credited = [
        { dayIndex: 0, date: '2026-09-15', cumulative: 100 },
        { dayIndex: 1, date: '2026-09-16', cumulative: 1200 },
        { dayIndex: 3, date: '2026-09-18', cumulative: 900 },
      ];
      const { container } = renderChart(
        <BurndownChart current={credited} totalDays={10} projected={950} projectedRange={{ low: 900, high: 980 }} budget={1000} periodStart="2026-09-15" title="Pacing" />,
      );
      await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 1 * DAY_PX);
      // The copy clipped to the zone above the line is drawn: without it the
      // line would stop at the budget and start again under it. The period is
      // not over (spend and projection fit), so that stretch is not red.
      expect(strokes(overMarks(container))).toEqual(['var(--color-warning)', 'var(--color-warning)']);
      // The axis reaches the peak, not just the last day's total.
      expect(container.querySelector('svg > text')?.textContent).toBe('$1.2k');
    });
  });

  it('draws no range without a projection', async () => {
    const { container } = renderChart(
      <BurndownChart current={current} totalDays={10} projected={null} projectedRange={{ low: 700, high: 1600 }} periodStart="2026-09-15" title="Pacing" />,
    );
    await hover(container, '[data-testid="burndown-hit-area"]', PLOT_LEFT + 9 * DAY_PX);
    expect(container.querySelector('[data-testid="burndown-projection-range"]')).toBeNull();
  });

  it('labels the series and dates the axis', async () => {
    renderBurndown();
    expect(await screen.findByText('Sep 15')).toBeDefined();
    expect(screen.getByText('Sep 24')).toBeDefined();
    expect(screen.getByText('This period')).toBeDefined();
    expect(screen.getByText('Previous period')).toBeDefined();
    expect(screen.getByText('Projection')).toBeDefined();
  });
});

describe('PriceVolumeChart', () => {
  it('splits a row into volume and rate on hover', async () => {
    const row: PriceVolumeDecomp = {
      name: 'Amazon EC2',
      entity: asEntityRef('Amazon EC2'),
      prevCost: 1000,
      currCost: 1300,
      totalDelta: 300,
      volumeEffect: 200,
      rateEffect: 100,
      decomposable: true,
      prevRate: 0.1,
      currRate: 0.11,
      prevDiscount: 0.2,
      currDiscount: 0.15,
    };
    const { container } = renderChart(<PriceVolumeChart rows={[row]} title="Price vs volume" />);
    const tip = await hover(container, '[data-row="Amazon EC2"]');
    expect(tip.textContent).toContain('Previous$1.0k');
    expect(tip.textContent).toContain('Volume (usage)+$200.00');
    expect(tip.textContent).toContain('Rate (price)+$100.00');
    expect(tip.textContent).toContain('20.0% → 15.0%');
  });
});

describe('HeatmapChart', () => {
  it('names the group, day and cost of a hovered cell', async () => {
    const { container } = renderChart(
      <HeatmapChart cells={[{ group: 'EC2', date: '2026-09-15', cost: 42 }]} groups={['EC2']} dates={['2026-09-15']} />,
    );
    const tip = await hover(container, '[data-cell="EC2-2026-09-15"]');
    expect(tip.textContent).toContain('EC2');
    expect(tip.textContent).toContain('Sep 15$42.00');
  });
});

describe('TreemapChart', () => {
  it('shows the share and the change from the previous period', async () => {
    const { container } = renderChart(
      <TreemapChart
        data={[{ name: 'EC2', cost: 750 }, { name: 'S3', cost: 250 }]}
        previousCosts={new Map([['S3', 200]])}
      />,
    );
    const tip = await hover(container, '[data-cell="S3"]');
    expect(tip.textContent).toContain('Share of spend25.0%');
    expect(tip.textContent).toContain('Previous period$200.00');
    expect(tip.textContent).toContain('+25.0%');
  });
});
