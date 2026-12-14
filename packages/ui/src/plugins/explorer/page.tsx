import { Search } from 'lucide-react';
import { ExplorerView } from '../../views/explorer.js';
import type { PageDefinition } from '../page.js';

export const explorerPage: PageDefinition<'explorer'> = {
  id: 'explorer',
  plugin: 'explorer',
  label: 'Explorer',
  description: 'Inspect the raw billing data',
  Icon: Search,
  render: () => <ExplorerView />,
};
