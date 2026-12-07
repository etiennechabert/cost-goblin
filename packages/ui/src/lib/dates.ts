import type { DateString, Granularity } from '@costgoblin/core/browser';
import { asDateString } from '@costgoblin/core/browser';

const DAY_MS = 24 * 60 * 60 * 1000;

const COSTS_TITLES: Readonly<Record<Granularity, string>> = {
  monthly: 'Monthly Costs',
  weekly: 'Weekly Costs',
  daily: 'Daily Costs',
  hourly: 'Hourly Costs',
};

const TOTAL_TITLES: Readonly<Record<Granularity, string>> = {
  monthly: 'Monthly total',
  weekly: 'Weekly total',
  daily: 'Daily total',
  hourly: 'Hourly total',
};

/** The header of a CSV column of bucket dates. In Weekly/Monthly each value is
 *  its period's first day (an ISO date), and the header says so. */
export function dateColumnHeader(granularity: Granularity): string {
  if (granularity === 'weekly') return 'Week (start)';
  if (granularity === 'monthly') return 'Month (start)';
  return 'Date';
}

/** The title of a total-over-time chart at `granularity`. */
export function totalTitle(granularity: Granularity): string {
  return TOTAL_TITLES[granularity];
}

/** The default title of a cost-over-time chart at `granularity`. */
export function costsTitle(granularity: Granularity): string {
  return COSTS_TITLES[granularity];
}

/** Inclusive count of days between two ISO date strings. */
export function daysBetween(start: string, end: string): number {
  return Math.round((new Date(end).getTime() - new Date(start).getTime()) / DAY_MS) + 1;
}

/** The YYYY-MM months a date range spans, inclusive — mirrors core's
 *  `computePeriodsInRange` so the renderer can intersect a selected range
 *  against the rollup's per-period readiness without importing query logic. */
export function monthsInRange(range: { readonly start: string; readonly end: string }): string[] {
  const start = new Date(`${range.start}T00:00:00Z`);
  const end = new Date(`${range.end}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return [];
  const out: string[] = [];
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
  while (cursor.getTime() <= last.getTime()) {
    out.push(`${String(cursor.getUTCFullYear())}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out;
}

export function daysAgo(days: number): DateString {
  const d = new Date(Date.now() - days * DAY_MS);
  return asDateString(d.toISOString().slice(0, 10));
}

/** Format a date as YYYY-MM-DD in UTC. */
function formatDateUTC(date: Date): DateString {
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return asDateString(`${year}-${month}-${day}`);
}

/** The YYYY-MM-DD day `days` after `day` (negative goes back), in the same UTC
 *  calendar arithmetic as daysBetween. */
export function shiftDay(day: string, days: number): DateString {
  return formatDateUTC(new Date(new Date(day).getTime() + days * DAY_MS));
}

/** Returns start and end of current month. */
export function getThisMonth(): { start: DateString; end: DateString } {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 0)); // Day 0 = last day of previous month

  return {
    start: formatDateUTC(start),
    end: formatDateUTC(end),
  };
}

/** Returns start and end of previous month. */
export function getLastMonth(): { start: DateString; end: DateString } {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0)); // Day 0 = last day of previous month

  return {
    start: formatDateUTC(start),
    end: formatDateUTC(end),
  };
}

/** Returns start and end of current quarter (Q1: Jan-Mar, Q2: Apr-Jun, Q3: Jul-Sep, Q4: Oct-Dec). */
export function getCurrentQuarter(): { start: DateString; end: DateString } {
  const now = new Date();
  const year = now.getUTCFullYear();
  const quarter = Math.floor(now.getUTCMonth() / 3);
  const startMonth = quarter * 3;

  const start = new Date(Date.UTC(year, startMonth, 1));
  const end = new Date(Date.UTC(year, startMonth + 3, 0));

  return {
    start: formatDateUTC(start),
    end: formatDateUTC(end),
  };
}

/** Returns start and end of previous quarter. */
export function getLastQuarter(): { start: DateString; end: DateString } {
  const now = new Date();
  const year = now.getUTCFullYear();
  const currentQuarter = Math.floor(now.getUTCMonth() / 3);
  const prevQuarter = currentQuarter === 0 ? 3 : currentQuarter - 1;
  const prevYear = currentQuarter === 0 ? year - 1 : year;
  const startMonth = prevQuarter * 3;

  const start = new Date(Date.UTC(prevYear, startMonth, 1));
  const end = new Date(Date.UTC(prevYear, startMonth + 3, 0));

  return {
    start: formatDateUTC(start),
    end: formatDateUTC(end),
  };
}

/** Returns full current calendar year (Jan 1 – Dec 31). */
export function getYTD(): { start: DateString; end: DateString } {
  const year = new Date().getUTCFullYear();

  return {
    start: formatDateUTC(new Date(Date.UTC(year, 0, 1))),
    end: formatDateUTC(new Date(Date.UTC(year, 11, 31))),
  };
}

/** Returns start and end of previous calendar year. */
export function getLastYear(): { start: DateString; end: DateString } {
  const year = new Date().getUTCFullYear() - 1;

  return {
    start: formatDateUTC(new Date(Date.UTC(year, 0, 1))),
    end: formatDateUTC(new Date(Date.UTC(year, 11, 31))),
  };
}

/** A period that the picked range is the start of, and the period to compare
 *  it with. The date picker reports one with a range that stops at the newest
 *  day with data while the period goes on:
 *  - "This month", "This quarter" and "This year", with the month, quarter or
 *    year before. The range alone does not say which of the three it is (in
 *    February, This quarter and This year are the same days).
 *  - a custom range whose last day is in the future, with the days just
 *    before it, as many as it holds. */
export interface CalendarPeriod {
  readonly period: { readonly start: DateString; readonly end: DateString };
  readonly previous: { readonly start: DateString; readonly end: DateString };
}

/** The days just before `period`, as many as it holds. */
export function daysBeforePeriod(period: { readonly start: string; readonly end: string }): { start: DateString; end: DateString } {
  return { start: shiftDay(period.start, -daysBetween(period.start, period.end)), end: shiftDay(period.start, -1) };
}

/** The calendar period of `months` months just before the one starting on
 *  `start` (a month's first day): the month, quarter or year before. */
export function previousCalendarPeriod(start: string, months: number): { start: DateString; end: DateString } {
  const year = Number(start.slice(0, 4));
  const month = Number(start.slice(5, 7)) - 1;
  return {
    start: formatDateUTC(new Date(Date.UTC(year, month - months, 1))),
    end: formatDateUTC(new Date(Date.UTC(year, month, 0))),
  };
}
