import { BadgePercent } from 'lucide-react';
import { COMMITMENTS_REQUIREMENT } from '@costgoblin/core/browser';
import { Commitments } from '../../views/commitments.js';
import type { PageDefinition } from '../page.js';

export const commitmentsPage: PageDefinition<'commitments'> = {
  id: 'commitments',
  plugin: 'commitments',
  label: 'Commitments',
  description: 'Reservation and savings plan coverage',
  Icon: BadgePercent,
  requires: COMMITMENTS_REQUIREMENT,
  render: () => <Commitments />,
};
