import { PriceVolumeWidget } from '../../../widgets/price-volume-widget.js';
import { carriedTopN, untitled, type WidgetDefinition } from '../widget-definition.js';

export const priceVolumeWidget: WidgetDefinition<'priceVolume'> = {
  type: 'priceVolume',
  label: 'Price vs volume',
  description: 'Split cost change into volume and rate effects.',
  needsGroupBy: true,
  component: PriceVolumeWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'priceVolume', groupBy, topN: carriedTopN(prev, 'priceVolume') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'priceVolume', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
