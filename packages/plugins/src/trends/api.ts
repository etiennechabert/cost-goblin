// The Trends plugin's contract with the renderer. Pure data and types: the
// sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { ChannelMap } from '@costgoblin/core/api';
import type { TrendQueryParams, TrendResult } from '@costgoblin/core';

/** The trends plugin: the change against the previous period. */
export interface TrendsApi {
  queryTrends(params: TrendQueryParams): Promise<TrendResult>;
}

export const trendsChannels = {
  queryTrends: { channel: 'query:trends', args: 1 },
} satisfies ChannelMap<TrendsApi>;
