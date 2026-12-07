import { asDateString, asDollars } from '@costgoblin/core/browser';
import type { DailyCostsParams, DailyCostsResult } from '@costgoblin/core/browser';
import { MockCostApi } from '../../__fixtures__/mock-api.js';

/** The same spend on every day asked for up to `lastDay`, the newest day with
 *  data: $100, or what `dailyTotal` says for the request (its filters). */
export class FlatDailyApi extends MockCostApi {
  readonly dailyCalls: DailyCostsParams[] = [];

  constructor(
    private readonly lastDay: string,
    private readonly dailyTotal: (params: DailyCostsParams) => number = () => 100,
  ) { super(); }

  override queryDailyCosts(params?: DailyCostsParams): Promise<DailyCostsResult> {
    const days: DailyCostsResult['days'][number][] = [];
    let total = 0;
    if (params !== undefined) {
      this.dailyCalls.push(params);
      total = this.dailyTotal(params);
      const end = [params.dateRange.end, this.lastDay].sort((a, b) => a.localeCompare(b))[0] ?? this.lastDay;
      for (let d = new Date(`${params.dateRange.start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        days.push({ date: asDateString(d.toISOString().slice(0, 10)), total: asDollars(total), breakdown: { platform: asDollars(total) } });
      }
    }
    return Promise.resolve({ days, groups: ['platform'], totalCost: asDollars(total * days.length) });
  }

  rangeOf(origin: string): { start: string; end: string } | undefined {
    const call = this.dailyCalls.find(c => c.origin === origin);
    return call === undefined ? undefined : { start: call.dateRange.start, end: call.dateRange.end };
  }
}
