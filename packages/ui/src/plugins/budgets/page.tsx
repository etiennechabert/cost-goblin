import { Wallet } from 'lucide-react';
import { Budgets } from '../../views/budgets.js';
import type { PageDefinition } from '../page.js';

export const budgetsPage: PageDefinition<'budgets'> = {
  id: 'budgets',
  plugin: 'budgets',
  label: 'Budgets',
  description: 'Monthly budgets against the forecast',
  Icon: Wallet,
  render: () => <Budgets />,
};
