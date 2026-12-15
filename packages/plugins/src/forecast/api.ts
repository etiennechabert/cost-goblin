// The Forecast plugin's contract with the renderer. Pure data and types: the
// sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { ForecastParams, ForecastResult } from '@costgoblin/core';
import type { ChannelMap } from '@costgoblin/core/api';

/** The forecast plugin: where a period's spend will end. */
export interface ForecastApi {
  /** Where the period will end, from its spend so far and the recent daily
   *  run rate; the actual total once the period is over. */
  queryForecast(params: ForecastParams): Promise<ForecastResult>;
}

export const forecastChannels = {
  queryForecast: { channel: 'query:forecast', args: 1 },
} satisfies ChannelMap<ForecastApi>;
