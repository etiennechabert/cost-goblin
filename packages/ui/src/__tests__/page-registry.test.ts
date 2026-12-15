import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { PageShellProps } from '../plugins/page.js';
import { ANALYSIS_PAGES, analysisPage, isPageId } from '../plugins/registry.js';
import type { PageId } from '../plugins/registry.js';
import { Baselines } from '@costgoblin/plugins/baselines/ui';
import { Budgets } from '@costgoblin/plugins/budgets/ui';
import { Commitments } from '@costgoblin/plugins/commitments/ui';
import { CostTrends } from '@costgoblin/plugins/trends/ui';
import { ExplorerView } from '@costgoblin/plugins/explorer/ui';
import { MissingTags } from '@costgoblin/plugins/tags/ui';
import { Savings } from '@costgoblin/plugins/findings/ui';
import { WhatChanged } from '@costgoblin/plugins/digest/ui';

describe('analysis page registry', () => {
  it('lists the pages in the top bar\'s order, under the labels e2e suites find them by', () => {
    expect(ANALYSIS_PAGES.map(p => [p.id, p.label])).toEqual([
      ['digest', 'Digest'],
      ['trends', 'Trends'],
      ['savings', 'Findings'],
      ['commitments', 'Commitments'],
      ['baselines', 'Baselines'],
      ['budgets', 'Budgets'],
      ['missing-tags', 'Tags'],
      ['explorer', 'Explorer'],
    ]);
  });

  it('takes its own ids for pages and nothing else, so a dashboard id stays a dashboard', () => {
    for (const page of ANALYSIS_PAGES) {
      expect(isPageId(page.id)).toBe(true);
      expect(analysisPage(page.id)).toBe(page);
    }
    for (const id of ['overview', 'what-changed', 'custom', 'setup', 'toString', '__proto__', '']) {
      expect(isPageId(id)).toBe(false);
    }
  });

  it('renders each page\'s own view, with the shell props it takes', () => {
    const onEntityClick = (): void => undefined;
    const shell: PageShellProps = {
      onEntityClick,
      rollupStatus: { state: 'idle' },
      baselineStatus: { state: 'idle', lastRun: null },
    };
    const { rollupStatus, baselineStatus } = shell;
    const expected: Readonly<Record<PageId, { readonly view: unknown; readonly props: object }>> = {
      digest: { view: WhatChanged, props: { onEntityClick, rollupStatus } },
      trends: { view: CostTrends, props: { onEntityClick, rollupStatus } },
      savings: { view: Savings, props: {} },
      commitments: { view: Commitments, props: {} },
      baselines: { view: Baselines, props: { baselineStatus } },
      budgets: { view: Budgets, props: {} },
      'missing-tags': { view: MissingTags, props: { onEntityClick } },
      explorer: { view: ExplorerView, props: {} },
    };
    for (const page of ANALYSIS_PAGES) {
      const element: ReactElement = page.render({ ...shell, state: undefined });
      expect(element.type).toBe(expected[page.id].view);
      expect(element.props).toEqual(expected[page.id].props);
    }
  });

  it('applies the cost scope on every page but Findings, whose recommendations no cost scope reads', () => {
    expect(ANALYSIS_PAGES.filter(p => p.appliesCostScope === false).map(p => p.id)).toEqual(['savings']);
  });

  it('marks news on the Digest only, while a scan left some unseen', () => {
    const marked = (digestUnseen: number): string[] =>
      ANALYSIS_PAGES.filter(p => p.hasNews?.({ digestUnseen }) === true).map(p => p.id);
    expect(marked(0)).toEqual([]);
    expect(marked(3)).toEqual(['digest']);
  });
});
