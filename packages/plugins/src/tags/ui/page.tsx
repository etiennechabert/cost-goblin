import { Tag } from 'lucide-react';
import type { PageDefinition } from '@costgoblin/ui/plugin-kit';
import { MissingTags } from './missing-tags.js';

export const tagsPage: PageDefinition<'missing-tags'> = {
  id: 'missing-tags',
  plugin: 'tags',
  label: 'Tags',
  description: 'Find untagged spend',
  Icon: Tag,
  render: ({ onEntityClick }) => <MissingTags onEntityClick={onEntityClick} />,
};
