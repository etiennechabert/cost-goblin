import { Search } from 'lucide-react';
import { ExplorerView } from './explorer.js';
import type { PageDefinition } from '@costgoblin/ui/plugin-kit';

export const explorerPage: PageDefinition<'explorer'> = {
  id: 'explorer',
  plugin: 'explorer',
  label: 'Explorer',
  description: 'Inspect the raw billing data',
  Icon: Search,
  render: () => <ExplorerView />,
};
