import { BadgePercent } from 'lucide-react';
import { COMMITMENTS_REQUIREMENT } from '@costgoblin/core/browser';
import { Commitments } from './commitments.js';
import type { PageDefinition } from '@costgoblin/ui/plugin-kit';

export const commitmentsPage: PageDefinition<'commitments'> = {
  id: 'commitments',
  plugin: 'commitments',
  label: 'Commitments',
  description: 'Reservation and savings plan coverage',
  Icon: BadgePercent,
  requires: COMMITMENTS_REQUIREMENT,
  render: () => <Commitments />,
};
