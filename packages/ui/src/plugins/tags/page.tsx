import { Tag } from 'lucide-react';
import { MissingTags } from '../../views/missing-tags.js';
import type { PageDefinition } from '../page.js';

export const tagsPage: PageDefinition<'missing-tags'> = {
  id: 'missing-tags',
  plugin: 'tags',
  label: 'Tags',
  description: 'Find untagged spend',
  Icon: Tag,
  render: ({ onEntityClick }) => <MissingTags onEntityClick={onEntityClick} />,
};
