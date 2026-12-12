import type { DateString, DimensionId, Dollars, EntityRef } from './branded.js';

/** The periods a digest is cut by: ISO weeks (Monday to Sunday) or calendar
 *  months, both UTC like the billing days. */
export type DigestGranularity = 'weekly' | 'monthly';

export function isDigestGranularity(value: unknown): value is DigestGranularity {
  return value === 'weekly' || value === 'monthly';
}

export interface DigestParams {
  readonly granularity: DigestGranularity;
  /** Any day of the week or month to show. Omitted: the newest period that
   *  has settled data. */
  readonly day?: DateString | undefined;
  readonly origin?: string | undefined;
}

export interface DigestDimension {
  readonly id: DimensionId;
  readonly label: string;
}

export interface DigestDayCost {
  readonly date: DateString;
  readonly cost: Dollars;
}

/** A run of consecutive days on which one dimension value cost far more, or
 *  far less, than usual. "Usual" is the same weekday over the weeks before
 *  and the seven days before, whichever is closer to the day's cost: a
 *  weekly rhythm and a level the value already moved to are both usual. */
export interface DigestUnusualSpend {
  readonly dimension: DigestDimension;
  /** '' is the group of rows with no value for the dimension. */
  readonly entity: EntityRef;
  readonly start: DateString;
  /** Same as `start` for a single day. */
  readonly end: DateString;
  /** What the run's days cost, summed. */
  readonly actual: Dollars;
  /** What they usually cost, summed. */
  readonly expected: Dollars;
  /** `actual - expected`: negative for a drop. */
  readonly excess: Dollars;
  /** Daily cost around the run, oldest first, for a sparkline. */
  readonly series: readonly DigestDayCost[];
}

/** `new`: no cost in the previous period. `gone`: none in this one. */
export type DigestMoverKind = 'increase' | 'decrease' | 'new' | 'gone';

/** One dimension value whose cost over the period moved against the previous
 *  one. */
export interface DigestMover {
  readonly dimension: DigestDimension;
  readonly entity: EntityRef;
  readonly kind: DigestMoverKind;
  readonly current: Dollars;
  readonly previous: Dollars;
  readonly delta: Dollars;
  /** As the Trends view reports it: ±100 for `new`. */
  readonly percentChange: number;
}

export interface DigestDayRange {
  readonly start: DateString;
  readonly end: DateString;
}

/** One period of the strip above the digest. */
export interface DigestPeriodTotal extends DigestDayRange {
  /** `W49 2026` or `Dec 2026`. */
  readonly label: string;
  /** Spend in the period, through the newest day with data. */
  readonly total: Dollars;
  /** For a period still running, the total it is on track for: its spend so
   *  far plus the run rate for each day left (`forecastPeriod`). Null for a
   *  period that is over, and for every period when the workspace has no
   *  settled day with data. */
  readonly forecast: Dollars | null;
}

export interface DigestResult {
  readonly granularity: DigestGranularity;
  readonly period: DigestDayRange & { readonly label: string };
  /** The last day of the period the digest counts: the period's last day, or
   *  the newest settled day while the period is still running. Null when no
   *  day of the period has data yet. */
  readonly comparedThrough: DateString | null;
  /** The days the period is compared with: as many days, from the start of
   *  the previous period (the whole of it for a finished period). Null when
   *  the data does not reach back that far. */
  readonly previous: DigestDayRange | null;
  readonly total: Dollars;
  readonly previousTotal: Dollars | null;
  /** Largest `|excess|` first. */
  readonly unusual: readonly DigestUnusualSpend[];
  /** Largest `|delta|` first. Empty when `previous` is null. */
  readonly movers: readonly DigestMover[];
  /** The dimensions the digest looked at. */
  readonly dimensions: readonly DigestDimension[];
  /** The smallest change the digest lists: of one day for unusual spend, of
   *  the period for a mover. They scale with the workspace's spend. */
  readonly thresholds: { readonly unusual: Dollars; readonly mover: Dollars };
  /** Recent periods, oldest first, this one among them. */
  readonly history: readonly DigestPeriodTotal[];
  /** The newest day with settled data, which the newest period holds. Null
   *  when the workspace has none. */
  readonly newestDay: DateString | null;
  /** The first day of the oldest period that has data. */
  readonly oldestDay: DateString | null;
}

/** What the scan after a sync left for the user. */
export interface DigestStatus {
  /** Whether a scan that finds new unusual spend shows a desktop
   *  notification. On unless the user turned it off. */
  readonly notificationsEnabled: boolean;
  /** Unusual increases found since the user last opened the page. */
  readonly unseen: number;
}

/** Pushed by the main process: a status change, or a request to show a
 *  period (the user clicked a notification). */
export type DigestEvent =
  | { readonly type: 'status'; readonly status: DigestStatus }
  | { readonly type: 'open'; readonly granularity: DigestGranularity; readonly day: DateString };
