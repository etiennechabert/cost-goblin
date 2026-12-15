import { Gauge } from 'lucide-react';
import { Baselines } from './baselines.js';
import type { PageDefinition } from '@costgoblin/ui/plugin-kit';

export const baselinesPage: PageDefinition<'baselines'> = {
  id: 'baselines',
  plugin: 'baselines',
  label: 'Baselines',
  description: 'Track drift against a baseline',
  Icon: Gauge,
  render: ({ baselineStatus }) => <Baselines baselineStatus={baselineStatus} />,
};
