import { Lightbulb } from 'lucide-react';
import { SAVINGS_REQUIREMENT } from '@costgoblin/core/browser';
import { Savings } from '../../views/savings.js';
import type { PageDefinition } from '../page.js';

export const findingsPage: PageDefinition<'savings'> = {
  id: 'savings',
  plugin: 'findings',
  label: 'Findings',
  description: 'Savings recommendations',
  Icon: Lightbulb,
  requires: SAVINGS_REQUIREMENT,
  // Savings reads recommendations, which no cost scope applies to.
  appliesCostScope: false,
  render: () => <Savings />,
};
