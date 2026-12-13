import { Lightbulb } from 'lucide-react';
import { Savings } from '../../views/savings.js';
import type { PageDefinition } from '../page.js';

export const findingsPage: PageDefinition<'savings'> = {
  id: 'savings',
  label: 'Findings',
  description: 'Savings recommendations',
  Icon: Lightbulb,
  // Savings reads recommendations, which no cost scope applies to.
  appliesCostScope: false,
  render: () => <Savings />,
};
