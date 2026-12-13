import { BadgePercent } from 'lucide-react';
import { Commitments } from '../../views/commitments.js';
import type { PageDefinition } from '../page.js';

export const commitmentsPage: PageDefinition<'commitments'> = {
  id: 'commitments',
  label: 'Commitments',
  description: 'Reservation and savings plan coverage',
  Icon: BadgePercent,
  render: () => <Commitments />,
};
