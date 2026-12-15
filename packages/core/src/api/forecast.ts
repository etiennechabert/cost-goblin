import type { ForecastParams, ForecastResult } from '../forecast/compute-forecast.js';
import type { ChannelMap } from './channel-map.js';

/** Where a period's spend will end. The app's own, outside any plugin: the
 *  burndown widget reads it, on dashboards and on the Budgets page. */
export interface ForecastApi {
  /** Where the period will end, from its spend so far and the recent daily
   *  run rate; the actual total once the period is over. */
  queryForecast(params: ForecastParams): Promise<ForecastResult>;
}

export const forecastChannels = {
  queryForecast: { channel: 'query:forecast', args: 1 },
} satisfies ChannelMap<ForecastApi>;
