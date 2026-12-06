import { currencyAmountPrefix } from '@costgoblin/core/browser';
import type { WorkspaceCurrency } from '@costgoblin/core/browser';

// One formatter for the module. `toLocaleString` with options builds a new one
// on every call, and a chart or a table formats a cost for each row it renders.
const CENTS = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** What stands before an amount: the workspace currency's sign. Costs are
 *  shown as the billing files give them, so the sign follows the files, and
 *  the app shell sets it (`setDisplayCurrency`) before the views render. */
let amountPrefix = currencyAmountPrefix({ kind: 'unknown' });

/** Sets the currency every amount is shown in from here on. Module state
 *  rather than context: amounts are formatted from tick formatters, tooltips
 *  and table cells that are no components. What is already on screen keeps
 *  its text, so the caller remounts it (`currencyDisplayKey`). */
export function setDisplayCurrency(currency: WorkspaceCurrency): void {
  amountPrefix = currencyAmountPrefix(currency);
}

/** Changes exactly when amounts would be written differently: the React key
 *  of what has to render again after `setDisplayCurrency`. */
export function currencyDisplayKey(currency: WorkspaceCurrency): string {
  return currencyAmountPrefix(currency);
}

/** The current sign on its own, for a label beside a field that takes an
 *  amount ("Min $"). Empty over mixed currencies. */
export function currencySign(): string {
  return amountPrefix.trim();
}

/** A label for a field that takes an amount: `text` with the currency sign
 *  ("Min $"), or `bare` over mixed currencies, which have none. */
export function amountLabel(text: string, bare: string = text): string {
  const sign = currencySign();
  return sign === '' ? bare : `${text} ${sign}`;
}

/** `amount` in the workspace currency. The name is from when every bill was
 *  in dollars. */
export function formatDollars(amount: number): string {
  return formatWithPrefix(amountPrefix, amount);
}

function formatWithPrefix(prefix: string, amount: number): string {
  if (Math.abs(amount) >= 1_000_000) {
    return `${prefix}${(amount / 1_000_000).toFixed(1)}M`;
  }
  if (Math.abs(amount) >= 1_000) {
    return `${prefix}${(amount / 1_000).toFixed(1)}k`;
  }
  return `${prefix}${CENTS.format(amount)}`;
}

/** `formatDollars` for amounts that are in `currency` whatever the workspace
 *  bills in: Cost Optimization Hub's savings name their own currency. */
export function amountFormatter(currency: WorkspaceCurrency): (amount: number) => string {
  const prefix = currencyAmountPrefix(currency);
  return amount => formatWithPrefix(prefix, amount);
}

/** An amount with an explicit leading sign, e.g. "+$1.2k". */
export function signedDollars(amount: number): string {
  return `${amount >= 0 ? '+' : ''}${formatDollars(amount)}`;
}

/** Truncate with a trailing ellipsis when longer than `max`. */
export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(bytes, 0);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  let digits = unit === 0 || value >= 100 ? 0 : 1;
  // Rounding can push e.g. 1023.7 MB to "1024 MB"; roll over to the next unit.
  if (Number(value.toFixed(digits)) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
    digits = value >= 100 ? 0 : 1;
  }
  const label = units[unit] ?? 'B';
  return `${value.toFixed(digits)} ${label}`;
}

/** A 0..1 fraction as an unsigned share, "10.9%". formatPercent is for signed
 *  changes. */
export function formatShare(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

export function formatPercent(value: number): string {
  const sign = value >= 0 ? '+' : '';
  return `${sign}${value.toFixed(1)}%`;
}

/** Compact "time since" label for last-sync timestamps: relative for recent
 *  syncs ("just now", "5m ago", "3h ago", "2d ago"), absolute date beyond a
 *  week. Accepts an ISO 8601 string or a Date (Electron IPC preserves Dates). */
export function formatRelativeTime(value: string | Date, now: number = Date.now()): string {
  const then = (value instanceof Date ? value : new Date(value)).getTime();
  if (Number.isNaN(then)) return '';
  const diffMs = now - then;
  if (diffMs < 45_000) return 'just now';
  const min = Math.round(diffMs / 60_000);
  if (min < 60) return `${String(min)}m ago`;
  const hr = Math.round(diffMs / 3_600_000);
  if (hr < 24) return `${String(hr)}h ago`;
  const day = Math.round(diffMs / 86_400_000);
  if (day < 7) return `${String(day)}d ago`;
  return (value instanceof Date ? value : new Date(value)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** "Sep 15" for a YYYY-MM-DD day, built from the calendar date like formatDate
 *  so no timezone can shift it. */
export function formatShortDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    return date;
  }
  return new Date(year, month - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    return date;
  }
  return new Date(year, month - 1, day).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
