import { PriceVolumeWidget } from './price-volume-widget.js';
import { carriedTopN, untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const priceVolumeWidget: WidgetDefinition<'priceVolume'> = {
  type: 'priceVolume',
  label: 'Price vs volume',
  description: 'Split cost change into volume and rate effects.',
  needsGroupBy: true,
  component: PriceVolumeWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'priceVolume', groupBy, topN: carriedTopN(prev, 'priceVolume') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'priceVolume', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
