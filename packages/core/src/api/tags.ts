import type { MissingTagsParams, MissingTagsResult } from '../types/query.js';
import type { ChannelMap } from './channel-map.js';

/** The tags plugin: the spend a tag dimension leaves untagged. */
export interface TagsApi {
  queryMissingTags(params: MissingTagsParams): Promise<MissingTagsResult>;
}

export const tagsChannels = {
  queryMissingTags: { channel: 'query:missing-tags', args: 1 },
} satisfies ChannelMap<TagsApi>;
