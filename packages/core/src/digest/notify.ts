import type { WorkspaceCurrency } from '../types/currency.js';
import { UNKNOWN_WORKSPACE_CURRENCY } from '../types/currency.js';
import type { DigestUnusualSpend } from '../types/digest.js';
import { currencyAmountPrefix } from '../query/billing-currency.js';
import { daysOf } from './days.js';

/** How a finding is remembered once the user has been told about it. A run
 *  that grows by a day keeps its start, so it is not announced twice. */
export function unusualSpendKey(finding: DigestUnusualSpend): string {
  return [finding.dimension.id, finding.entity, finding.start].join('\u0000');
}

/** The increases the user has not been told about yet. Drops are left to the
 *  page: nobody needs waking for spending less. */
export function unannouncedIncreases(
  findings: readonly DigestUnusualSpend[],
  announced: ReadonlySet<string>,
): DigestUnusualSpend[] {
  return findings.filter((f) => f.excess > 0 && !announced.has(unusualSpendKey(f)));
}

export interface DigestNotificationText {
  readonly title: string;
  readonly body: string;
}

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const shortDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function formatDay(day: string): string {
  return shortDay.format(new Date(`${day}T00:00:00Z`));
}

/** How a value with no name reads, as the filter bar shows it. */
const NO_VALUE_LABEL = '(none)';

/** The text of the desktop notification for a scan's new findings, largest
 *  first. Null when there are none. It names the largest only: the same
 *  event usually shows under several dimensions, so a count would overstate
 *  it. */
export function digestNotificationText(
  findings: readonly DigestUnusualSpend[],
  currency: WorkspaceCurrency = UNKNOWN_WORKSPACE_CURRENCY,
): DigestNotificationText | null {
  const top = findings[0];
  if (top === undefined) return null;
  // Written like every amount in the app: under the workspace currency's
  // sign, and under none where the workspace mixes currencies.
  const prefix = currencyAmountPrefix(currency);
  const amount = (value: number): string => `${prefix}${whole.format(value)}`;
  // The days the runs cover, not the days they start on: one run of three
  // days is three days of unusual spend.
  const days = new Set<string>();
  for (const finding of findings) {
    for (const day of daysOf({ start: finding.start, end: finding.end })) days.add(day);
  }
  const title = days.size === 1 ? `Unusual spend on ${formatDay(top.start)}` : `Unusual spend on ${String(days.size)} days`;
  const name = top.entity === '' ? NO_VALUE_LABEL : top.entity;
  const when = top.start === top.end ? formatDay(top.start) : `${formatDay(top.start)} to ${formatDay(top.end)}`;
  const lead = `${top.dimension.label} ${name}: ${amount(top.actual)} on ${when}, usually about ${amount(top.expected)}.`;
  return { title, body: findings.length > 1 ? `${lead} More in the Digest.` : lead };
}
