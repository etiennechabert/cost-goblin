import { TrendingUp } from 'lucide-react';
import { CostTrends } from './cost-trends.js';
import type { PageDefinition } from '@costgoblin/ui/plugin-kit';

export const trendsPage: PageDefinition<'trends'> = {
  id: 'trends',
  plugin: 'trends',
  label: 'Trends',
  description: 'Period-over-period changes',
  Icon: TrendingUp,
  render: ({ onEntityClick, rollupStatus }) => <CostTrends onEntityClick={onEntityClick} rollupStatus={rollupStatus} />,
};
