import { Wallet } from 'lucide-react';
import { Budgets } from './budgets.js';
import type { PageDefinition } from '@costgoblin/ui/plugin-kit';

export const budgetsPage: PageDefinition<'budgets'> = {
  id: 'budgets',
  plugin: 'budgets',
  label: 'Budgets',
  description: 'Monthly budgets against the forecast',
  Icon: Wallet,
  render: () => <Budgets />,
};
