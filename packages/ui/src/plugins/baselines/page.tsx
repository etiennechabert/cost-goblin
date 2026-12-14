import { Gauge } from 'lucide-react';
import { Baselines } from '../../views/baselines.js';
import type { PageDefinition } from '../page.js';

export const baselinesPage: PageDefinition<'baselines'> = {
  id: 'baselines',
  plugin: 'baselines',
  label: 'Baselines',
  description: 'Track drift against a baseline',
  Icon: Gauge,
  render: ({ baselineStatus }) => <Baselines baselineStatus={baselineStatus} />,
};
