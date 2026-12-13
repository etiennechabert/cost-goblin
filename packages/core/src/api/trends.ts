import type { TrendQueryParams, TrendResult } from '../types/query.js';
import type { ChannelMap } from './channel-map.js';

/** The trends plugin: the change against the previous period. */
export interface TrendsApi {
  queryTrends(params: TrendQueryParams): Promise<TrendResult>;
}

export const trendsChannels = {
  queryTrends: { channel: 'query:trends', args: 1 },
} satisfies ChannelMap<TrendsApi>;
