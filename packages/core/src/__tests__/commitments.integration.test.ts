import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDBConnection } from '@duckdb/node-api';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCommitmentCoverageQuery,
  buildCommitmentListQuery,
  buildCommitmentSeriesQuery,
} from '../commitments/query.js';
import type { CommitmentQueryOptions } from '../commitments/query.js';
import { buildCommitmentCoverage, buildCommitmentList, buildCommitmentSeries } from '../commitments/result.js';
import { commitmentMetrics } from '../commitments/metrics.js';
import { sqlStringLiteral } from '../query/builder.js';
import type { ProviderSourceSpec } from '../query/builder.js';
import type { ParameterizedQuery } from '../query/parameterized.js';
import { asDateString, asDimensionId, asProviderName, tagDimColumn } from '../types/branded.js';
import type { DimensionsConfig, TagDimension } from '../types/config.js';
import { toFilterMap } from '../types/query.js';
import type { DateRange, Granularity } from '../types/query.js';
import { runPrepared, sqlText } from './helpers/duckdb-rows.js';
import type { Row } from './helpers/duckdb-rows.js';

/**
 * The commitment queries on real Parquet through real DuckDB: one AWS-shaped
 * month holding a savings plan and two reservations, the on-demand usage
 * around them, and the lines that must not count.
 */

const TEAM: TagDimension = { tagName: 'team', label: 'Team' };
const TEAM_ID = asDimensionId(tagDimColumn(TEAM));
const dimensions: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
  ],
  tags: [TEAM],
};

const SP = 'arn:aws:savingsplans::999:savingsplan/sp-1';
const RI = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-1';
const RI_NO_PURCHASE = 'arn:aws:rds:us-east-1:222:ri:ri-2';

const EC2 = `'Amazon Elastic Compute Cloud', 'AmazonEC2'`;
const SP_SERVICE = `'Savings Plans for AWS Compute usage', 'ComputeSavingsPlans'`;

interface Line {
  readonly day: string;
  /** The time of day the charge period starts at. Midnight when omitted. */
  readonly at?: string;
  /** The charge period's end (`YYYY-MM-DD HH:MM:SS`). NULL when omitted,
   *  which reads as a day-long line. */
  readonly end?: string;
  readonly account: '111' | '222' | '999';
  readonly region?: string;
  /** `'ServiceName', 'x_ServiceCode'`, quoted. */
  readonly service: string;
  readonly operation: string;
  readonly unit: string;
  readonly meter?: string;
  readonly description?: string;
  readonly category?: 'Usage' | 'Purchase' | 'Tax';
  /** ChargeFrequency. NULL when omitted. */
  readonly frequency?: 'Recurring' | 'One-Time';
  /** SkuPriceId. NULL when omitted. */
  readonly priceId?: string;
  readonly pricing: 'Standard' | 'Committed' | 'Dynamic' | null;
  readonly status?: 'Used' | 'Unused';
  readonly commitment?: readonly [id: string, type: string];
  readonly effective: number;
  readonly contracted: number;
  readonly billed?: number;
  readonly team?: string;
}

const ACCOUNT_NAMES = { '111': 'Prod', '222': 'Dev', '999': 'Payer' } as const;

const JANUARY: readonly Line[] = [
  // Covered usage: a savings plan and a reservation on the same day, the
  // reservation again a week later, and a second reservation on RDS.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP, 'Savings Plan'], effective: 60, contracted: 100, team: 'core' },
  { day: '2026-01-05', account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [RI, 'Reservation'], effective: 30, contracted: 40, team: 'data' },
  { day: '2026-01-12', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [RI, 'Reservation'], effective: 15, contracted: 20 },
  { day: '2026-01-07', account: '222', region: 'us-east-1', service: `'Amazon Relational Database Service', 'AmazonRDS'`, operation: 'CreateDBInstance', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [RI_NO_PURCHASE, 'Reservation'], effective: 8, contracted: 12 },
  // The plan's unused part, on the plan itself: AWS repeats the fee as its
  // contracted cost, which is no on-demand value.
  { day: '2026-01-06', account: '999', region: '', service: SP_SERVICE, operation: '', unit: '', meter: 'ComputeSP:1yrNoUpfront', description: `Unused commitment for ${SP}`, pricing: 'Committed', status: 'Unused', commitment: [SP, 'Savings Plan'], effective: 10, contracted: 10 },
  // On demand, of a kind a commitment covered: eligible.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 50, contracted: 50, team: 'core' },
  // On demand, of kinds no commitment covered: the same service by another
  // unit, and the same operation-less unit on another service.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'CreateVolume', unit: 'GB-Mo', pricing: 'Standard', effective: 70, contracted: 70, team: 'core' },
  { day: '2026-01-05', account: '111', service: `'Amazon ElastiCache', 'AmazonElastiCache'`, operation: 'CreateCacheCluster', unit: 'Hours', pricing: 'Standard', effective: 25, contracted: 25 },
  // Usage on the day of the plan's unused line: unused commitment only counts
  // on days the export has usage for.
  { day: '2026-01-06', account: '111', service: `'Amazon ElastiCache', 'AmazonElastiCache'`, operation: 'CreateCacheCluster', unit: 'Hours', pricing: 'Standard', effective: 3, contracted: 3 },
  // Spot is neither covered nor on demand: it is read beside them. Its list
  // price (ListCost, 1.2 times the contracted cost here) is 6.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Dynamic', effective: 5, contracted: 5 },
  // The fees: the plan's on the payer, the reservation's on its holder.
  { day: '2026-01-01', account: '999', region: '', service: SP_SERVICE, operation: '', unit: '', meter: 'ComputeSP:1yrNoUpfront', description: '1 year No Upfront Compute Savings Plan', category: 'Purchase', pricing: 'Committed', commitment: [SP, 'Savings Plan'], effective: 0, contracted: 70, billed: 70 },
  { day: '2026-01-01', account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', meter: 'EU-HeavyUsage:m5.large', description: 'USD 0.04 hourly fee per Linux/UNIX, m5.large instance', category: 'Purchase', pricing: 'Committed', commitment: [RI, 'Reservation'], effective: 0, contracted: 45, billed: 45 },
  { day: '2026-01-01', account: '999', region: '', service: `'Tax', 'AWSTax'`, operation: '', unit: '', category: 'Tax', pricing: null, effective: 19, contracted: 19, billed: 19 },
];

// A day of February, in February's file: outside a January range.
const FEBRUARY: readonly Line[] = [
  { day: '2026-02-03', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP, 'Savings Plan'], effective: 7, contracted: 9, team: 'core' },
];

// A closed month and a running one, as AWS dates unused commitment: a
// reservation's as one line for the whole billing period, a plan's by the day.
const RI_MARCH = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-march';
const RI_LATE = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-late';
const RI_APRIL = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-april';
const SP_APRIL = 'arn:aws:savingsplans::999:savingsplan/sp-april';

function dayOf(month: string, day: number): string {
  return `${month}-${String(day).padStart(2, '0')}`;
}

function usedOn(day: string, commitment: readonly [string, string], effective: number, end?: string): Line {
  return {
    day, account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used',
    commitment, effective, contracted: effective * 2, ...(end === undefined ? {} : { end }),
  };
}

function unusedLine(day: string, commitment: readonly [string, string], effective: number, end?: string, at?: string): Line {
  return {
    day, account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Unused',
    commitment, effective, contracted: effective, ...(end === undefined ? {} : { end }), ...(at === undefined ? {} : { at }),
  };
}

// March, closed. ri-march costs 10 a day (310) and was half idle from the
// 11th to the 20th: AWS writes one unused line of 50 on the 1st. ri-late
// starts at noon on the 21st at 2 a day (21) and sat idle that first half
// day: an unused line of 1 dated to its start.
const MARCH: readonly Line[] = [
  ...Array.from({ length: 31 }, (_, i) => usedOn(dayOf('2026-03', i + 1), [RI_MARCH, 'Reservation'], i >= 10 && i < 20 ? 5 : 10)),
  unusedLine('2026-03-01', [RI_MARCH, 'Reservation'], 50, '2026-03-31 23:59:59'),
  ...Array.from({ length: 10 }, (_, i) => usedOn(dayOf('2026-03', i + 22), [RI_LATE, 'Reservation'], 2)),
  unusedLine('2026-03-21', [RI_LATE, 'Reservation'], 1, '2026-03-31 23:59:59', '12:00:00'),
];

// April, running: usage is in through the 12th, and six hours of the 13th.
// ri-april costs 10 a day (300) and has paid 114 through the 12th (4 on the
// 5th) and 2.5 on the 13th: its unused line holds the rest of the month's
// fee, 183.5. sp-april costs 20 a day, paid 15 on the 3rd (a line of 5), and
// has a whole-fee line for each day usage is not in for.
const APRIL: readonly Line[] = [
  ...Array.from({ length: 12 }, (_, i) => usedOn(dayOf('2026-04', i + 1), [RI_APRIL, 'Reservation'], i === 4 ? 4 : 10)),
  usedOn('2026-04-13', [RI_APRIL, 'Reservation'], 2.5, '2026-04-13 06:00:00'),
  unusedLine('2026-04-01', [RI_APRIL, 'Reservation'], 183.5, '2026-04-30 23:59:59'),
  usedOn('2026-04-03', [SP_APRIL, 'Savings Plan'], 15),
  unusedLine('2026-04-03', [SP_APRIL, 'Savings Plan'], 5, '2026-04-04 00:00:00'),
  unusedLine('2026-04-13', [SP_APRIL, 'Savings Plan'], 20, '2026-04-14 00:00:00'),
  unusedLine('2026-04-14', [SP_APRIL, 'Savings Plan'], 20, '2026-04-15 00:00:00'),
];

// A reservation that costs nothing and covers nothing, next to one that
// costs 10 a day over the same three days and sat partly idle on the 2nd.
const RI_PAID = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-paid';
const RI_FREE = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-free';
const FREE_MARCH: readonly Line[] = [
  usedOn('2026-03-01', [RI_PAID, 'Reservation'], 10),
  usedOn('2026-03-02', [RI_PAID, 'Reservation'], 4),
  usedOn('2026-03-03', [RI_PAID, 'Reservation'], 10),
  unusedLine('2026-03-01', [RI_PAID, 'Reservation'], 6, '2026-03-04 00:00:00'),
  unusedLine('2026-03-01', [RI_FREE, 'Reservation'], 0, '2026-03-04 00:00:00'),
];

// The hourly files, where a commitment is used or lost by the hour.
const RI_HOUR = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-hour';
const SP_HOUR = 'arn:aws:savingsplans::999:savingsplan/sp-hour';
const RI_JUNE = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-june';

function hourText(day: string, hour: number): string {
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), hour)).toISOString().slice(0, 19).replace('T', ' ');
}

/** `line`, over the hour `hour` of `day`. */
function atHour(line: Line, hour: number): Line {
  return { ...line, at: hourText(line.day, hour).slice(11), end: hourText(line.day, hour + 1) };
}

function hoursOf(day: string, from: number, to: number, commitment: readonly [string, string], effective: number): Line[] {
  return Array.from({ length: to - from }, (_, i) => atHour(usedOn(day, commitment, effective), from + i));
}

// Two days of May, closed. ri-hour costs 1 an hour (48). On the 2nd it was
// half used from noon to six and idle from six on: one unused line of 9 for
// the period, dated to its start. sp-hour paid 3 in one hour and left 2 of
// that hour unused, on a line of its own hour. The last hour's on-demand
// usage is what says the export has the period whole.
const MAY_HOURS: readonly Line[] = [
  ...hoursOf('2026-05-01', 0, 24, [RI_HOUR, 'Reservation'], 1),
  ...hoursOf('2026-05-02', 0, 12, [RI_HOUR, 'Reservation'], 1),
  ...hoursOf('2026-05-02', 12, 18, [RI_HOUR, 'Reservation'], 0.5),
  unusedLine('2026-05-01', [RI_HOUR, 'Reservation'], 9, '2026-05-03 00:00:00'),
  atHour({ ...usedOn('2026-05-01', [SP_HOUR, 'Savings Plan'], 3), account: '111' }, 5),
  atHour(unusedLine('2026-05-01', [SP_HOUR, 'Savings Plan'], 2), 5),
  atHour({ day: '2026-05-01', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 4, contracted: 4 }, 5),
  atHour({ day: '2026-05-02', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 4, contracted: 4 }, 23),
];

// June, running: usage is in through noon of the 2nd. ri-june costs 1 an
// hour (720) and has paid 35.25 of the 36 accrued, a quarter of the hour
// from three on the 1st: its unused line holds the rest of the month's fee.
const JUNE_HOURS: readonly Line[] = [
  ...hoursOf('2026-06-01', 0, 3, [RI_JUNE, 'Reservation'], 1),
  ...hoursOf('2026-06-01', 3, 4, [RI_JUNE, 'Reservation'], 0.25),
  ...hoursOf('2026-06-01', 4, 24, [RI_JUNE, 'Reservation'], 1),
  ...hoursOf('2026-06-02', 0, 12, [RI_JUNE, 'Reservation'], 1),
  unusedLine('2026-06-01', [RI_JUNE, 'Reservation'], 684.75, '2026-06-30 23:59:59'),
];

// Three days of July, closed: eight reservations at hourly rates no float
// holds exactly, each used in full but for the first twelve hours of the 2nd,
// at half. On the days used in full, the fee accrued less the usage paid is
// float residue, above zero about every other time.
const RESIDUE_RATES = Array.from({ length: 8 }, (_, i) => 0.0347 * (1 + i / 7));
const RESIDUE_HOURS: readonly Line[] = RESIDUE_RATES.flatMap((rate, i) => {
  const commitment = [`arn:aws:ec2:eu-west-1:222:reserved-instances/ri-residue-${String(i)}`, 'Reservation'] as const;
  return [
    ...hoursOf('2026-07-01', 0, 24, commitment, rate),
    ...hoursOf('2026-07-02', 0, 12, commitment, rate / 2),
    ...hoursOf('2026-07-02', 12, 24, commitment, rate),
    ...hoursOf('2026-07-03', 0, 24, commitment, rate),
    unusedLine('2026-07-01', commitment, 6 * rate, '2026-07-04 00:00:00'),
  ];
});

// August and September, as AWS bills a commitment's fee: a reservation's
// once a month, over the part of the month it runs, and a savings plan's by
// the day, the days ahead included.
const RI_RUNS = 'arn:aws:rds:eu-west-1:222:ri:ri-runs';
const RI_EXPIRED = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-expired';
const RI_GONE = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-gone';
const RI_NEW = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-new';
const RI_UPFRONT = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-upfront';
const RI_DRAWN = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-drawn';
const SP_RUNS = 'arn:aws:savingsplans::999:savingsplan/sp-runs';

function feeLine(day: string, end: string, commitment: readonly [string, string], priceId?: string, at?: string): Line {
  return {
    day, end, account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', category: 'Purchase', frequency: 'Recurring',
    pricing: 'Committed', commitment, effective: 0, contracted: 0, billed: 10,
    ...(priceId === undefined ? {} : { priceId }), ...(at === undefined ? {} : { at }),
  };
}

function planFees(month: string, days: number): Line[] {
  return Array.from({ length: days }, (_, i) => {
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, i + 2)).toISOString().slice(0, 10);
    return feeLine(dayOf(month, i + 1), `${next} 00:00:00`, [SP_RUNS, 'Savings Plan'], 'PLAN.BPH4J8HBKS.RATE');
  });
}

const AUGUST: readonly Line[] = [
  feeLine('2026-08-01', '2026-08-31 23:59:59', [RI_RUNS, 'Reservation'], 'DB.4NA7Y494T4.RATE'),
  feeLine('2026-08-01', '2026-08-31 23:59:59', [RI_EXPIRED, 'Reservation'], 'BOX.Z2E3P23VKM.RATE'),
  // Billed through the end of August, and not again.
  feeLine('2026-08-01', '2026-08-31 23:59:59', [RI_GONE, 'Reservation']),
  ...planFees('2026-08', 31),
  ...[RI_RUNS, RI_EXPIRED, RI_GONE].map(id => usedOn('2026-08-25', [id, 'Reservation'], 4)),
  usedOn('2026-08-25', [SP_RUNS, 'Savings Plan'], 4),
];

const SEPTEMBER: readonly Line[] = [
  feeLine('2026-09-01', '2026-09-30 23:59:59', [RI_RUNS, 'Reservation'], 'DB.4NA7Y494T4.RATE'),
  // Expired on the 10th, at 12:16:01: the month's fee stops there, and so
  // does the unused line, which alone carries the price here.
  feeLine('2026-09-01', '2026-09-10 12:16:01', [RI_EXPIRED, 'Reservation']),
  { ...unusedLine('2026-09-01', [RI_EXPIRED, 'Reservation'], 3, '2026-09-10 12:16:01'), priceId: 'BOX.Z2E3P23VKM.RATE' },
  // Bought on the 5th at 08:30.
  feeLine('2026-09-05', '2026-09-30 23:59:59', [RI_NEW, 'Reservation'], 'BOX.NOT-A-TERM.RATE', '08:30:00'),
  // Paid once, upfront: no fee that recurs.
  { ...feeLine('2026-09-03', '2026-09-03 00:00:01', [RI_UPFRONT, 'Reservation'], 'BOX.NQ3QZPMQV9.RATE'), frequency: 'One-Time' },
  // A fee that stops on the 10th, and usage that drew on it on the 12th.
  feeLine('2026-09-01', '2026-09-10 12:00:00', [RI_DRAWN, 'Reservation']),
  ...planFees('2026-09', 30),
  ...[RI_RUNS, RI_EXPIRED, RI_UPFRONT, RI_DRAWN].map(id => usedOn('2026-09-02', [id, 'Reservation'], 4)),
  usedOn('2026-09-06', [RI_NEW, 'Reservation'], 4),
  usedOn('2026-09-12', [RI_DRAWN, 'Reservation'], 4),
  usedOn('2026-09-02', [SP_RUNS, 'Savings Plan'], 4),
];

// An export's only commitment, whose fee stops on the 10th: no other fee is
// billed later to tell an end by.
const RI_SOLO = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-solo';
const SOLO_SEPTEMBER: readonly Line[] = [
  feeLine('2026-09-01', '2026-09-10 12:00:00', [RI_SOLO, 'Reservation']),
  usedOn('2026-09-02', [RI_SOLO, 'Reservation'], 4),
];

// An export where the only covered usage is in one account and the on-demand
// usage of that kind in another.
const SPLIT: readonly Line[] = [
  usedOn('2026-01-05', [RI, 'Reservation'], 30),
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 50, contracted: 50 },
  { day: '2026-01-05', account: '111', service: EC2, operation: 'CreateVolume', unit: 'GB-Mo', pricing: 'Standard', effective: 70, contracted: 70 },
];

// A savings plan that paid for usage of two services and left a part unused,
// next to a reservation that paid for nothing. A second export holds a
// Database plan's fee and the OpenSearch usage it paid for.
const SP_TWO = 'arn:aws:savingsplans::999:savingsplan/sp-two';
const RI_IDLE = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-idle';
const LAMBDA = `'AWS Lambda', 'AWSLambda'`;
const SHARED: readonly Line[] = [
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP_TWO, 'Savings Plan'], effective: 30, contracted: 60 },
  { day: '2026-01-05', account: '111', service: LAMBDA, operation: 'Invoke', unit: 'Lambda-GB-Second', pricing: 'Committed', status: 'Used', commitment: [SP_TWO, 'Savings Plan'], effective: 10, contracted: 14 },
  { day: '2026-01-05', account: '111', service: LAMBDA, operation: 'Invoke', unit: 'Lambda-GB-Second', pricing: 'Standard', effective: 20, contracted: 20 },
  { day: '2026-01-06', account: '999', region: '', service: SP_SERVICE, operation: '', unit: '', pricing: 'Committed', status: 'Unused', commitment: [SP_TWO, 'Savings Plan'], effective: 8, contracted: 8 },
  unusedLine('2026-01-06', [RI_IDLE, 'Reservation'], 5),
  // Usage on the day of the unused lines: the export has that day.
  { day: '2026-01-06', account: '111', service: `'Amazon ElastiCache', 'AmazonElastiCache'`, operation: 'CreateCacheCluster', unit: 'Hours', pricing: 'Standard', effective: 3, contracted: 3 },
];

const SP_DB = 'arn:aws:savingsplans::999:savingsplan/sp-db';
const SEARCH = `'Amazon OpenSearch Service', 'AmazonES'`;
const KENDRA = `'Amazon Kendra', 'AmazonKendra'`;
const PLANS: readonly Line[] = [
  { day: '2026-01-01', account: '999', region: '', service: `'Savings Plans for AWS Database Usage', 'DatabaseSavingsPlans'`, operation: '', unit: '', category: 'Purchase', pricing: 'Committed', commitment: [SP_DB, 'Savings Plan'], effective: 0, contracted: 9, billed: 9 },
  // A service AWS's list for the plan does not hold yet, which the plan paid for.
  { day: '2026-01-05', account: '111', service: KENDRA, operation: 'Query', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP_DB, 'Savings Plan'], effective: 4, contracted: 5 },
  { day: '2026-01-05', account: '111', service: SEARCH, operation: 'ESDomain', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP_DB, 'Savings Plan'], effective: 6, contracted: 8 },
  { day: '2026-01-05', account: '111', service: SEARCH, operation: 'ESDomain', unit: 'Hours', pricing: 'Standard', effective: 7, contracted: 7 },
  { day: '2026-01-05', account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [RI, 'Reservation'], effective: 30, contracted: 40 },
];

// A day of October with spot usage beside a reservation's: instance hours at
// three, which list a price, and a Fargate task at seven, which lists none
// (a contracted cost of 0 makes the fixture's list cost 0).
const FARGATE = `'Amazon Elastic Container Service', 'AmazonECS'`;
const SPOT_OCTOBER: readonly Line[] = [
  atHour(usedOn('2026-10-01', [RI, 'Reservation'], 4), 3),
  atHour({ day: '2026-10-01', account: '111', service: EC2, operation: 'RunInstances:SV002', unit: 'Hours', meter: 'EU-SpotUsage:c5.xlarge', pricing: 'Dynamic', effective: 5, contracted: 5 }, 3),
  atHour({ day: '2026-10-01', account: '222', service: FARGATE, operation: 'FargateTask', unit: 'Hours', meter: 'EU-SpotUsage-Fargate-vCPU-Hours:perCPU', pricing: 'Dynamic', effective: 2, contracted: 0 }, 7),
];

// A day of November where spot lines were corrected: instance hours at ten
// (twelve at list price) and a Fargate task at two (no list price), each
// taken back by a line of the same amounts below zero, beside instance hours
// at five (six at list price) that stand.
const SPOT_CORRECTED: readonly Line[] = [
  atHour(usedOn('2026-11-01', [RI, 'Reservation'], 4), 3),
  atHour({ day: '2026-11-01', account: '111', service: EC2, operation: 'RunInstances:SV002', unit: 'Hours', pricing: 'Dynamic', effective: 5, contracted: 5 }, 3),
  atHour({ day: '2026-11-01', account: '111', service: EC2, operation: 'RunInstances:SV002', unit: 'Hours', pricing: 'Dynamic', effective: 10, contracted: 10 }, 3),
  atHour({ day: '2026-11-01', account: '111', service: EC2, operation: 'RunInstances:SV002', unit: 'Hours', pricing: 'Dynamic', effective: -10, contracted: -10 }, 3),
  atHour({ day: '2026-11-01', account: '222', service: FARGATE, operation: 'FargateTask', unit: 'Hours', pricing: 'Dynamic', effective: 2, contracted: 0 }, 3),
  atHour({ day: '2026-11-01', account: '222', service: FARGATE, operation: 'FargateTask', unit: 'Hours', pricing: 'Dynamic', effective: -2, contracted: 0 }, 3),
];

const COLUMNS = `ChargePeriodStart, ChargePeriodEnd, SubAccountId, SubAccountName, RegionId, ServiceName, x_ServiceCode, ServiceCategory,
  ChargeDescription, ConsumedQuantity, ResourceId, BilledCost, EffectiveCost, ListCost, ContractedCost, ChargeCategory,
  PricingCategory, CommitmentDiscountStatus, CommitmentDiscountId, CommitmentDiscountType, PricingUnit, x_Operation, SkuMeter, Tags,
  ChargeFrequency, SkuPriceId`;

function renderLine(l: Line): string {
  const tags = l.team === undefined ? 'MAP {}::MAP(VARCHAR, VARCHAR)' : `MAP {'team': '${l.team}'}`;
  return `(TIMESTAMP '${l.day} ${l.at ?? '00:00:00'}', ${l.end === undefined ? 'NULL::TIMESTAMP' : `TIMESTAMP '${l.end}'`}, '${l.account}', '${ACCOUNT_NAMES[l.account]}', ${sqlText(l.region ?? 'eu-west-1')}, ${l.service}, 'Compute',
    ${sqlText(l.description ?? 'usage')}, 1.0, 'arn:res', ${String(l.billed ?? (l.pricing === 'Committed' ? 0 : l.effective))}::DOUBLE, ${String(l.effective)}::DOUBLE,
    ${String(l.contracted * 1.2)}::DOUBLE, ${String(l.contracted)}::DOUBLE, '${l.category ?? 'Usage'}',
    ${sqlText(l.pricing)}, ${sqlText(l.status)}, ${sqlText(l.commitment?.[0])}, ${sqlText(l.commitment?.[1])}, ${sqlText(l.unit)},
    ${sqlText(l.operation)}, ${sqlText(l.meter ?? 'EU-BoxUsage:m5.large')}, ${tags}, ${sqlText(l.frequency)}, ${sqlText(l.priceId)})`;
}

async function writeLines(conn: DuckDBConnection, dir: string, lines: readonly Line[], exclude = '', extra = ''): Promise<void> {
  await mkdir(dir, { recursive: true });
  const select = `${exclude.length > 0 ? `* EXCLUDE (${exclude})` : '*'}${extra}`;
  await conn.run(`
    COPY (SELECT ${select} FROM (VALUES ${lines.map(renderLine).join(',\n')}) AS t(${COLUMNS}))
    TO ${sqlStringLiteral(join(dir, 'data.parquet').replaceAll('\\', '/'))} (FORMAT PARQUET)
  `);
}

const JAN: DateRange = { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') };

function provider(name: string, periods: readonly string[]): ProviderSourceSpec {
  return { name: asProviderName(name), type: 'aws', availablePeriods: periods };
}
const AWS = provider('aws', ['2026-01', '2026-02']);

const NO_SPOT = { cost: 0, onDemandCost: 0 };

describe('commitment queries (DuckDB execution)', () => {
  let db: DuckDBInstance;
  let conn: DuckDBConnection;
  let dataDir: string;

  function opts(...providers: ProviderSourceSpec[]): CommitmentQueryOptions {
    return { dataDir, dimensions, providers };
  }

  async function run(query: ParameterizedQuery | null): Promise<Row[]> {
    if (query === null) throw new Error('expected a query');
    return runPrepared(conn, query.sql, query.params);
  }

  async function series(range: DateRange, granularity?: Granularity, ...providers: ProviderSourceSpec[]) {
    return buildCommitmentSeries(await run(buildCommitmentSeriesQuery({ dateRange: range, granularity }, opts(...(providers.length > 0 ? providers : [AWS])))));
  }

  beforeAll(async () => {
    dataDir = (await mkdtemp(join(tmpdir(), 'cg-commitments-'))).replaceAll('\\', '/');
    db = await DuckDBInstance.create();
    conn = await db.connect();
    await writeLines(conn, join(dataDir, 'aws', 'raw', 'daily-2026-01'), JANUARY);
    await writeLines(conn, join(dataDir, 'aws', 'raw', 'daily-2026-02'), FEBRUARY);
    // A second export with on-demand usage of the kind the first one's
    // commitments cover, and none of its own.
    await writeLines(conn, join(dataDir, 'twin', 'raw', 'daily-2026-01'), [
      { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 1000, contracted: 1000 },
    ]);
    // An export from a provider that writes none of the optional columns.
    await writeLines(conn, join(dataDir, 'bare', 'raw', 'daily-2026-01'), [
      { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 500, contracted: 500 },
    ], 'CommitmentDiscountId, CommitmentDiscountType, PricingUnit, ChargePeriodEnd, ChargeFrequency, SkuPriceId');
    // An export billed in another currency, with the rate to US dollars on
    // every row: 2 of its currency to the dollar.
    await writeLines(conn, join(dataDir, 'euro', 'raw', 'daily-2026-01'), [
      { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP, 'Savings Plan'], effective: 60, contracted: 100 },
      { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 50, contracted: 50 },
      { day: '2026-01-05', account: '999', service: SP_SERVICE, operation: '', unit: '', pricing: 'Committed', status: 'Unused', commitment: [SP, 'Savings Plan'], effective: 10, contracted: 10 },
    ], '', ', 2.0::DOUBLE AS x_CurrencyConversionRate');
    await writeLines(conn, join(dataDir, 'periods', 'raw', 'daily-2026-03'), MARCH);
    await writeLines(conn, join(dataDir, 'periods', 'raw', 'daily-2026-04'), APRIL);
    await writeLines(conn, join(dataDir, 'free', 'raw', 'daily-2026-03'), FREE_MARCH);
    await writeLines(conn, join(dataDir, 'fees', 'raw', 'daily-2026-08'), AUGUST);
    await writeLines(conn, join(dataDir, 'fees', 'raw', 'daily-2026-09'), SEPTEMBER);
    await writeLines(conn, join(dataDir, 'solo', 'raw', 'daily-2026-09'), SOLO_SEPTEMBER);
    await writeLines(conn, join(dataDir, 'hours', 'raw', 'hourly-2026-05'), MAY_HOURS);
    await writeLines(conn, join(dataDir, 'hours', 'raw', 'hourly-2026-06'), JUNE_HOURS);
    await writeLines(conn, join(dataDir, 'residue', 'raw', 'hourly-2026-07'), RESIDUE_HOURS);
    await writeLines(conn, join(dataDir, 'split', 'raw', 'daily-2026-01'), SPLIT);
    await writeLines(conn, join(dataDir, 'shared', 'raw', 'daily-2026-01'), SHARED);
    await writeLines(conn, join(dataDir, 'plans', 'raw', 'daily-2026-01'), PLANS);
    await writeLines(conn, join(dataDir, 'spots', 'raw', 'daily-2026-10'), SPOT_OCTOBER);
    await writeLines(conn, join(dataDir, 'spots', 'raw', 'hourly-2026-10'), SPOT_OCTOBER);
    await writeLines(conn, join(dataDir, 'corrected', 'raw', 'daily-2026-11'), SPOT_CORRECTED);
    await writeLines(conn, join(dataDir, 'corrected', 'raw', 'hourly-2026-11'), SPOT_CORRECTED);
  });

  afterAll(async () => {
    conn.closeSync();
    db.closeSync();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('sums used, unused, covered and eligible on-demand cost over the range', async () => {
    const { totals } = await series(JAN);
    expect(totals).toEqual({ usedCost: 113, unusedCost: 10, coveredOnDemandCost: 172, uncoveredOnDemandCost: 50 });
    const metrics = commitmentMetrics(totals);
    expect(metrics.netSavings).toBe(49);
    expect(metrics.utilization).toBeCloseTo(113 / 123, 10);
    expect(metrics.coverage).toBeCloseTo(172 / 222, 10);
    expect(metrics.effectiveSavingsRate).toBeCloseTo(49 / 222, 10);
  });

  it('splits the totals by commitment type, the costliest first', async () => {
    const { byType } = await series(JAN);
    expect(byType).toEqual([
      { type: 'Savings Plan', usedCost: 60, unusedCost: 10, coveredOnDemandCost: 100, uncoveredOnDemandCost: 0 },
      { type: 'Reservation', usedCost: 53, unusedCost: 0, coveredOnDemandCost: 72, uncoveredOnDemandCost: 0 },
    ]);
  });

  it('buckets the series by day, week or month', async () => {
    const daily = await series(JAN);
    expect(daily.series).toEqual([
      { date: '2026-01-05', usedCost: 90, unusedCost: 0, coveredOnDemandCost: 140, uncoveredOnDemandCost: 50, spot: { cost: 5, onDemandCost: 6 }, coveredByType: { 'Savings Plan': 100, Reservation: 40 } },
      { date: '2026-01-06', usedCost: 0, unusedCost: 10, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0, spot: NO_SPOT, coveredByType: {} },
      { date: '2026-01-07', usedCost: 8, unusedCost: 0, coveredOnDemandCost: 12, uncoveredOnDemandCost: 0, spot: NO_SPOT, coveredByType: { Reservation: 12 } },
      { date: '2026-01-12', usedCost: 15, unusedCost: 0, coveredOnDemandCost: 20, uncoveredOnDemandCost: 0, spot: NO_SPOT, coveredByType: { Reservation: 20 } },
    ]);
    const weekly = await series(JAN, 'weekly');
    expect(weekly.series.map(p => [p.date, p.usedCost, p.unusedCost])).toEqual([['2026-01-05', 98, 10], ['2026-01-12', 15, 0]]);
    const monthly = await series(JAN, 'monthly');
    expect(monthly.series.map(p => [p.date, p.usedCost])).toEqual([['2026-01-01', 113]]);
    expect(monthly.totals).toEqual(daily.totals);
  });

  it('reads the days of the range only, from whichever file holds them', async () => {
    const both = await series({ start: asDateString('2026-01-12'), end: asDateString('2026-02-28') });
    expect(both.totals).toEqual({ usedCost: 22, unusedCost: 0, coveredOnDemandCost: 29, uncoveredOnDemandCost: 0 });
  });

  it('counts on-demand usage as eligible only where a commitment covered that kind in the range', async () => {
    // The 6th has the unused line only: with no covered usage in the range,
    // no on-demand usage is of a covered kind.
    const oneDay = await series({ start: asDateString('2026-01-06'), end: asDateString('2026-01-06') });
    expect(oneDay.totals).toEqual({ usedCost: 0, unusedCost: 10, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0 });
  });

  it('keeps one provider\'s commitments from making another\'s usage eligible', async () => {
    const twin = provider('twin', ['2026-01']);
    const { totals } = await series(JAN, undefined, AWS, twin);
    expect(totals.uncoveredOnDemandCost).toBe(50);
  });

  it('reads an export without the commitment columns as having no commitments', async () => {
    const bare = provider('bare', ['2026-01']);
    expect((await series(JAN, undefined, bare)).totals).toEqual({ usedCost: 0, unusedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0 });
    expect(buildCommitmentList(await run(buildCommitmentListQuery({ dateRange: JAN }, opts(bare))), new Map())).toEqual({ commitments: [], commitmentCount: 0, endedUnused: { cost: 0, count: 0, ofCost: 0 } });
  });

  it('converts the commitment amounts of a provider the workspace converts', async () => {
    const euro: ProviderSourceSpec = { name: asProviderName('euro'), type: 'gcp', availablePeriods: ['2026-01'] };
    const billed = { usedCost: 60, unusedCost: 10, coveredOnDemandCost: 100, uncoveredOnDemandCost: 50 };
    expect((await series(JAN, undefined, euro)).totals).toEqual(billed);
    const converted: ProviderSourceSpec = { ...euro, convertTo: 'USD' };
    expect((await series(JAN, undefined, converted)).totals).toEqual({ usedCost: 30, unusedCost: 5, coveredOnDemandCost: 50, uncoveredOnDemandCost: 25 });
    const { commitments } = buildCommitmentList(await run(buildCommitmentListQuery({ dateRange: JAN }, opts(converted))), new Map());
    expect(commitments.map(c => [c.usedCost, c.unusedCost, c.coveredOnDemandCost])).toEqual([[30, 5, 50]]);
    const { rows } = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service') }, opts(converted))));
    expect(rows.map(r => [r.usedCost, r.coveredOnDemandCost, r.uncoveredOnDemandCost])).toEqual([[30, 50, 25]]);
  });

  it('builds no query when no provider holds a day of the range', () => {
    const december: DateRange = { start: asDateString('2025-12-01'), end: asDateString('2025-12-31') };
    const none = opts(provider('aws', []));
    expect(buildCommitmentSeriesQuery({ dateRange: december }, none)).toBeNull();
    expect(buildCommitmentListQuery({ dateRange: december }, none)).toBeNull();
    expect(buildCommitmentCoverageQuery({ dateRange: december, groupBy: asDimensionId('service') }, none)).toBeNull();
  });

  it('lists each commitment, the most unused first, described by its purchase line', async () => {
    const { commitments, commitmentCount } = buildCommitmentList(
      await run(buildCommitmentListQuery({ dateRange: JAN }, opts(AWS))),
      new Map([['222', 'Development']]),
    );
    expect(commitmentCount).toBe(3);
    expect(commitments).toEqual([
      {
        provider: 'aws', id: SP, type: 'Savings Plan',
        description: '1 year No Upfront Compute Savings Plan', skuMeter: 'ComputeSP:1yrNoUpfront',
        service: 'Savings Plans for AWS Compute usage', region: '',
        accountId: '999', accountName: 'Payer',
        usedCost: 60, unusedCost: 10, coveredOnDemandCost: 100,
        offer: null, billedFrom: null, endsAt: null,
      },
      {
        provider: 'aws', id: RI, type: 'Reservation',
        description: 'USD 0.04 hourly fee per Linux/UNIX, m5.large instance', skuMeter: 'EU-HeavyUsage:m5.large',
        service: 'Amazon Elastic Compute Cloud', region: 'eu-west-1',
        accountId: '222', accountName: 'Development',
        usedCost: 45, unusedCost: 0, coveredOnDemandCost: 60,
        offer: null, billedFrom: null, endsAt: null,
      },
      // No purchase or unused line: only what the covered usage says.
      {
        provider: 'aws', id: RI_NO_PURCHASE, type: 'Reservation',
        description: '', skuMeter: '',
        service: 'Amazon Relational Database Service', region: 'us-east-1',
        accountId: '', accountName: '',
        usedCost: 8, unusedCost: 0, coveredOnDemandCost: 12,
        offer: null, billedFrom: null, endsAt: null,
      },
    ]);
  });

  it('describes a commitment by its purchase line when the range starts after it', async () => {
    // The reservation's fee is on the 1st; the range starts on the 10th.
    const { commitments } = buildCommitmentList(
      await run(buildCommitmentListQuery({ dateRange: { start: asDateString('2026-01-10'), end: asDateString('2026-01-31') } }, opts(AWS))),
      new Map(),
    );
    expect(commitments.map(c => [c.id, c.description, c.usedCost])).toEqual([[RI, 'USD 0.04 hourly fee per Linux/UNIX, m5.large instance', 15]]);
  });

  describe('unused commitment over its charge period', () => {
    const PERIODS = provider('periods', ['2026-03', '2026-04']);
    const MAR: DateRange = { start: asDateString('2026-03-01'), end: asDateString('2026-03-31') };
    const APR: DateRange = { start: asDateString('2026-04-01'), end: asDateString('2026-04-30') };

    async function unusedByDay(range: DateRange): Promise<(readonly [string, number])[]> {
      const { series: points } = await series(range, undefined, PERIODS);
      return points.filter(p => p.unusedCost !== 0).map(p => [p.date, Math.round(p.unusedCost * 1e6) / 1e6] as const);
    }

    it('puts a reservation\'s monthly unused line on the days it sat idle', async () => {
      expect(await unusedByDay(MAR)).toEqual([
        ...Array.from({ length: 10 }, (_, i) => [dayOf('2026-03', i + 11), 5] as const),
        // ri-late: the half day between its start and its first usage.
        ['2026-03-21', 1],
      ]);
      // A closed period keeps the provider's own amounts, to the cent.
      expect((await series(MAR, undefined, PERIODS)).totals.unusedCost).toBe(51);
    });

    it('counts the part of a monthly line that falls in the range, not the line dated in it', async () => {
      // The line is dated the 1st, outside this range.
      const mid = await series({ start: asDateString('2026-03-11'), end: asDateString('2026-03-15') }, undefined, PERIODS);
      expect(mid.totals.unusedCost).toBeCloseTo(25, 9);
      // The line is dated inside this range, and none of the idle days are.
      const early = await series({ start: asDateString('2026-03-01'), end: asDateString('2026-03-10') }, undefined, PERIODS);
      expect(early.totals.unusedCost).toBe(0);
      expect(early.totals.usedCost).toBe(100);
    });

    it('does not call the rest of a running month unused', async () => {
      const april = await series(APR, undefined, PERIODS);
      // ri-april: 120 of fee accrued through the 12th, 114 paid for usage.
      // sp-april: its line of the 3rd. Nothing from the 13th on, where usage
      // is not in yet.
      expect(await unusedByDay(APR)).toEqual([['2026-04-03', 5], ['2026-04-05', 6]]);
      expect(april.totals.unusedCost).toBeCloseTo(11, 9);
      expect(april.totals.usedCost).toBe(131.5);
    });

    it('gives the list the same unused cost per commitment, and no unused cost to a fully used one', async () => {
      const listed = async (range: DateRange) => buildCommitmentList(await run(buildCommitmentListQuery({ dateRange: range }, opts(PERIODS))), new Map())
        .commitments.map(c => [c.id, c.usedCost, Math.round(c.unusedCost * 1e6) / 1e6]);
      expect(await listed(MAR)).toEqual([[RI_MARCH, 260, 50], [RI_LATE, 20, 1]]);
      expect(await listed(APR)).toEqual([[RI_APRIL, 116.5, 6], [SP_APRIL, 15, 5]]);
      // A range before the line's idle days lists the reservation as used in full.
      expect(await listed({ start: asDateString('2026-03-01'), end: asDateString('2026-03-10') })).toEqual([[RI_MARCH, 100, 0]]);
    });

    it('leaves the others their unused cost next to a commitment that cost nothing', async () => {
      // ri-free's line is 0 and nothing drew on it: there is no fee to put on
      // its days, and no share of one to work out.
      const free = provider('free', ['2026-03']);
      const range: DateRange = { start: asDateString('2026-03-01'), end: asDateString('2026-03-03') };
      const { totals, series: points } = await series(range, undefined, free);
      expect(points.map(p => [p.date, p.unusedCost])).toEqual([['2026-03-01', 0], ['2026-03-02', 6], ['2026-03-03', 0]]);
      expect(totals.unusedCost).toBe(6);
      const listRows = await run(buildCommitmentListQuery({ dateRange: range }, opts(free)));
      expect(listRows.map(r => [r['commitment_id'], r['unused_cost']])).toEqual([[RI_PAID, 6], [RI_FREE, 0]]);
    });
  });

  describe('what a commitment\'s fee says of it', () => {
    const FEES = provider('fees', ['2026-08', '2026-09']);

    async function listed(range: DateRange, ...providers: ProviderSourceSpec[]) {
      const { commitments } = buildCommitmentList(await run(buildCommitmentListQuery({ dateRange: range }, opts(...(providers.length > 0 ? providers : [FEES])))), new Map());
      return new Map(commitments.map(c => [c.id, c]));
    }

    // The page hides the ended commitments: how much of the unused cost
    // sits on them is counted over all of them, for the tile to say.
    it('sums the unused cost of the commitments ended by the last day read', async () => {
      const ended = async (end: string) => buildCommitmentList(
        await run(buildCommitmentListQuery({ dateRange: { start: asDateString('2026-09-01'), end: asDateString(end) } }, opts(FEES))),
        new Map(),
      ).endedUnused;
      // Its fee stops on the 10th: the day before, it is still running.
      const before = await ended('2026-09-09');
      expect([before.cost, before.count]).toEqual([0, 0]);
      expect(before.ofCost).toBeGreaterThan(0);
      const later = await ended('2026-09-15');
      expect(later.count).toBe(1);
      expect(later.cost).toBeCloseTo(3, 10);
      // It is the one commitment of the fixture with an unused part.
      expect(later.ofCost).toBe(later.cost);
      expect(await ended('2026-09-30')).toEqual(later);
    });

    it('says when a commitment ended, from where its fee stops while others are billed on', async () => {
      const rows = await listed({ start: asDateString('2026-09-01'), end: asDateString('2026-09-15') });
      expect([...rows].map(([id, c]) => [id, c.endsAt]).sort()).toEqual([
        // Usage drew on it after its fee stopped: that fee line is not its end.
        [RI_DRAWN, null],
        [RI_EXPIRED, '2026-09-10 12:16'],
        [RI_NEW, null],
        // No fee that recurs: nothing to read an end from.
        [RI_UPFRONT, null],
        [RI_RUNS, null],
        [SP_RUNS, null],
      ]);
    });

    it('reads a fee that is not billed again the month after as ended with its month', async () => {
      const rows = await listed({ start: asDateString('2026-08-20'), end: asDateString('2026-09-15') });
      expect(rows.get(RI_GONE)?.endsAt).toBe('2026-08-31 23:59');
      expect(rows.get(RI_RUNS)?.endsAt).toBeNull();
    });

    it('does not call a commitment ended with nothing billed later to tell it by', async () => {
      // August alone: every fee runs to the end of the month read.
      const rows = await listed({ start: asDateString('2026-08-01'), end: asDateString('2026-08-31') });
      expect([...rows.values()].map(c => c.endsAt)).toEqual([null, null, null, null]);
      // An export's only commitment: its fee stops on the 10th, with no other to stop before.
      const solo = await listed({ start: asDateString('2026-09-01'), end: asDateString('2026-09-15') }, provider('solo', ['2026-09']));
      expect([...solo.values()].map(c => [c.id, c.endsAt])).toEqual([[RI_SOLO, null]]);
    });

    it('says when the fee starts, for a commitment that began in the periods read', async () => {
      const rows = await listed({ start: asDateString('2026-09-01'), end: asDateString('2026-09-15') });
      expect(rows.get(RI_NEW)?.billedFrom).toBe('2026-09-05 08:30');
      // Billed from the first minute of the month: already running.
      expect(rows.get(RI_RUNS)?.billedFrom).toBeNull();
      expect(rows.get(SP_RUNS)?.billedFrom).toBeNull();
      expect(rows.get(RI_UPFRONT)?.billedFrom).toBeNull();
    });

    it('reads the term and payment off the price of the fee, else of the unused line', async () => {
      const rows = await listed({ start: asDateString('2026-09-01'), end: asDateString('2026-09-15') });
      expect(rows.get(RI_RUNS)?.offer).toEqual({ term: 'OneYear', paymentOption: 'NoUpfront', offeringClass: 'Standard' });
      expect(rows.get(RI_EXPIRED)?.offer).toEqual({ term: 'ThreeYears', paymentOption: 'NoUpfront', offeringClass: 'Convertible' });
      // A savings plan has no offering class.
      expect(rows.get(SP_RUNS)?.offer).toEqual({ term: 'ThreeYears', paymentOption: 'NoUpfront', offeringClass: '' });
      expect(rows.get(RI_UPFRONT)?.offer).toEqual({ term: 'ThreeYears', paymentOption: 'AllUpfront', offeringClass: 'Standard' });
      // A price id that names no offer the app knows, and no price id at all.
      expect(rows.get(RI_NEW)?.offer).toBeNull();
      expect(rows.get(RI_DRAWN)?.offer).toBeNull();
    });

    it('lists the commitments of an export without the fee columns, with none of this', async () => {
      const rows = await listed(JAN, provider('bare', ['2026-01']));
      expect(rows.size).toBe(0);
      const january = await listed(JAN, AWS);
      expect([...january.values()].map(c => [c.offer, c.billedFrom, c.endsAt])).toEqual(Array.from({ length: 3 }, () => [null, null, null]));
    });
  });

  describe('by the hour', () => {
    const HOURS = provider('hours', ['2026-05', '2026-06']);
    const MAY: DateRange = { start: asDateString('2026-05-01'), end: asDateString('2026-05-02') };

    async function unusedByHour(range: DateRange): Promise<(readonly [string, number])[]> {
      const { series: points } = await series(range, 'hourly', HOURS);
      return points.filter(p => p.unusedCost !== 0).map(p => [p.date, Math.round(p.unusedCost * 1e6) / 1e6] as const);
    }

    it('reads the hourly files and buckets the series by the hour', async () => {
      const { totals, series: points } = await series(MAY, 'hourly', HOURS);
      expect(totals).toEqual({ usedCost: 42, unusedCost: 11, coveredOnDemandCost: 84, uncoveredOnDemandCost: 8 });
      expect(points).toHaveLength(48);
      expect(points[0]?.date).toBe('2026-05-01 00:00');
      expect(points[5]).toEqual({
        date: '2026-05-01 05:00', usedCost: 4, unusedCost: 2, coveredOnDemandCost: 8, uncoveredOnDemandCost: 4, spot: NO_SPOT,
        coveredByType: { Reservation: 2, 'Savings Plan': 6 },
      });
      expect(points.at(-1)).toEqual({ date: '2026-05-02 23:00', usedCost: 0, unusedCost: 1, coveredOnDemandCost: 0, uncoveredOnDemandCost: 4, spot: NO_SPOT, coveredByType: {} });
    });

    it('puts a reservation\'s unused line on the hours it sat idle', async () => {
      expect(await unusedByHour(MAY)).toEqual([
        // sp-hour's own line, on its hour.
        ['2026-05-01 05:00', 2],
        ...Array.from({ length: 6 }, (_, i) => [`2026-05-02 ${String(i + 12)}:00`, 0.5] as const),
        ...Array.from({ length: 6 }, (_, i) => [`2026-05-02 ${String(i + 18)}:00`, 1] as const),
      ]);
      // The line is dated the 1st: a range of the 2nd alone still has its idle hours.
      const second = await series({ start: asDateString('2026-05-02'), end: asDateString('2026-05-02') }, 'hourly', HOURS);
      expect(second.totals.unusedCost).toBe(9);
      expect(second.series).toHaveLength(24);
    });

    it('does not call the hours usage is not in for unused', async () => {
      const june: DateRange = { start: asDateString('2026-06-01'), end: asDateString('2026-06-30') };
      expect(await unusedByHour(june)).toEqual([['2026-06-01 03:00', 0.75]]);
      const { totals, series: points } = await series(june, 'hourly', HOURS);
      expect(totals.usedCost).toBe(35.25);
      expect(points.at(-1)?.date).toBe('2026-06-02 11:00');
    });

    // Only a commitment's idle days are read by the hour. A day used in full
    // has none of the line, not the hair of it float arithmetic leaves.
    it('reads no idle hour into a day used in full', async () => {
      const july: DateRange = { start: asDateString('2026-07-01'), end: asDateString('2026-07-03') };
      const { totals, series: points } = await series(july, 'hourly', provider('residue', ['2026-07']));
      expect(points).toHaveLength(72);
      expect([...new Set(points.filter(p => p.unusedCost !== 0).map(p => p.date.slice(0, 10)))]).toEqual(['2026-07-02']);
      expect(totals.unusedCost).toBeCloseTo(RESIDUE_RATES.reduce((sum, rate) => sum + 6 * rate, 0), 9);
    });

    it('builds no hourly query for a provider with no hourly period of the range', () => {
      expect(buildCommitmentSeriesQuery({ dateRange: JAN, granularity: 'hourly' }, opts(HOURS))).toBeNull();
    });
  });

  it('splits coverage by a built-in dimension, without the unused commitment', async () => {
    const { rows, entityCount } = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('account') }, opts(AWS))));
    expect(entityCount).toBe(2);
    expect(rows).toEqual([
      { entity: '111', usedCost: 75, coveredOnDemandCost: 120, uncoveredOnDemandCost: 50, spotCost: 5 },
      { entity: '222', usedCost: 38, coveredOnDemandCost: 52, uncoveredOnDemandCost: 0, spotCost: 0 },
    ]);
  });

  it('splits coverage by a tag, untagged usage under the empty value', async () => {
    const { rows } = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: TEAM_ID }, opts(AWS))));
    expect(rows).toEqual([
      { entity: 'core', usedCost: 60, coveredOnDemandCost: 100, uncoveredOnDemandCost: 50, spotCost: 0 },
      { entity: 'data', usedCost: 30, coveredOnDemandCost: 40, uncoveredOnDemandCost: 0, spotCost: 0 },
      { entity: '', usedCost: 23, coveredOnDemandCost: 32, uncoveredOnDemandCost: 0, spotCost: 5 },
    ]);
  });

  it('fills a tag from its account fallback when splitting by it, and joins the org accounts for nothing else', async () => {
    const orgAccountsPath = join(dataDir, 'org-accounts.json');
    await writeFile(orgAccountsPath, JSON.stringify([
      { id: '111', ouPath: '/', tags: { team: 'platform' } },
      { id: '222', ouPath: '/', tags: {} },
    ]));
    const withFallback: CommitmentQueryOptions = {
      dataDir,
      dimensions: { ...dimensions, tags: [{ ...TEAM, accountTagFallback: 'team' }] },
      orgAccountsPath,
      providers: [AWS],
    };
    const byTeam = buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: TEAM_ID }, withFallback);
    // The untagged reservation hours of account 111 take its team; those of
    // account 222, which has none, stay untagged.
    expect(buildCommitmentCoverage(await run(byTeam)).rows).toEqual([
      { entity: 'core', usedCost: 60, coveredOnDemandCost: 100, uncoveredOnDemandCost: 50, spotCost: 0 },
      { entity: 'data', usedCost: 30, coveredOnDemandCost: 40, uncoveredOnDemandCost: 0, spotCost: 0 },
      { entity: 'platform', usedCost: 15, coveredOnDemandCost: 20, uncoveredOnDemandCost: 0, spotCost: 5 },
      { entity: '', usedCost: 8, coveredOnDemandCost: 12, uncoveredOnDemandCost: 0, spotCost: 0 },
    ]);
    // The join costs a hash probe per row: only the split by that tag pays it.
    expect(byTeam?.sql).toContain('read_json');
    expect(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('account') }, withFallback)?.sql).not.toContain('read_json');
    expect(buildCommitmentSeriesQuery({ dateRange: JAN }, withFallback)?.sql).not.toContain('read_json');
    expect(buildCommitmentListQuery({ dateRange: JAN }, withFallback)?.sql).not.toContain('read_json');
    expect((await series(JAN)).totals).toEqual(buildCommitmentSeries(await run(buildCommitmentSeriesQuery({ dateRange: JAN }, withFallback))).totals);
  });

  it('joins the short descriptions only for a split by them', async () => {
    const SHORT = asDimensionId('short_description');
    const withShort: CommitmentQueryOptions = {
      dataDir,
      dimensions: { ...dimensions, builtIn: [...dimensions.builtIn, { name: SHORT, label: 'Short Description', field: 'short_description' }] },
      providers: [AWS],
    };
    const byShort = buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: SHORT }, withShort);
    expect(byShort?.sql).toContain('short_description');
    const { rows } = buildCommitmentCoverage(await run(byShort));
    // Every usage line of the fixture is described 'usage'.
    expect(rows).toEqual([{ entity: 'usage', usedCost: 113, coveredOnDemandCost: 172, uncoveredOnDemandCost: 50, spotCost: 5 }]);
    expect(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service') }, withShort)?.sql).not.toContain('short_description');
    expect(buildCommitmentSeriesQuery({ dateRange: JAN }, withShort)?.sql).not.toContain('short_description');
    expect(buildCommitmentListQuery({ dateRange: JAN }, withShort)?.sql).not.toContain('short_description');
  });

  it('refuses a group-by that is no configured dimension', () => {
    expect(() => buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('x; DROP TABLE t') }, opts(AWS))).toThrow(/Unknown dimension/);
  });

  describe('under usage filters', () => {
    const RDS = 'Amazon Relational Database Service';
    const COMPUTE = 'Amazon Elastic Compute Cloud';
    const FUNCTIONS = 'AWS Lambda';
    type Filters = Readonly<Record<string, readonly string[]>>;

    async function filtered(filters: Filters, range: DateRange = JAN, granularity?: Granularity, options: CommitmentQueryOptions = opts(AWS)) {
      return buildCommitmentSeries(await run(buildCommitmentSeriesQuery({ dateRange: range, granularity, filters: toFilterMap(filters) }, options)));
    }

    async function listed(filters: Filters, options: CommitmentQueryOptions = opts(AWS), range: DateRange = JAN) {
      return buildCommitmentList(await run(buildCommitmentListQuery({ dateRange: range, filters: toFilterMap(filters) }, options)), new Map());
    }

    async function coverage(groupBy: string, filters: Filters, options: CommitmentQueryOptions = opts(AWS)) {
      return buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId(groupBy), filters: toFilterMap(filters) }, options)));
    }

    function sums(used: number, unused: number, covered: number, uncovered: number) {
      return { usedCost: used, unusedCost: unused, coveredOnDemandCost: covered, uncoveredOnDemandCost: uncovered };
    }

    it('reads the same query, and the same figures, with no filter or one that lists no value', async () => {
      const whole = buildCommitmentSeriesQuery({ dateRange: JAN }, opts(AWS));
      expect(buildCommitmentSeriesQuery({ dateRange: JAN, filters: {} }, opts(AWS))).toEqual(whole);
      expect(buildCommitmentSeriesQuery({ dateRange: JAN, filters: toFilterMap({ service: [] }) }, opts(AWS))).toEqual(whole);
      expect(buildCommitmentListQuery({ dateRange: JAN, filters: {} }, opts(AWS))).toEqual(buildCommitmentListQuery({ dateRange: JAN }, opts(AWS)));
      // A filter that keeps every row keeps every figure.
      for (const granularity of ['daily', 'weekly', 'monthly'] as const) {
        expect(await filtered({ service: [RDS, COMPUTE, 'Savings Plans for AWS Compute usage'] }, JAN, granularity)).toEqual(await series(JAN, granularity));
      }
    });

    it('keeps the used, covered and on-demand usage of the service a filter names', async () => {
      const rds = await filtered({ service: [RDS] });
      expect(rds.totals).toEqual(sums(8, 0, 12, 0));
      expect(rds.series).toEqual([{ date: '2026-01-07', ...sums(8, 0, 12, 0), spot: NO_SPOT, coveredByType: { Reservation: 12 } }]);
      expect(rds.byType).toEqual([{ type: 'Reservation', ...sums(8, 0, 12, 0) }]);
      // The plan paid for instance hours alone: all its unused cost follows them.
      const compute = await filtered({ service: [COMPUTE] });
      expect(compute.totals).toEqual(sums(105, 10, 160, 50));
      expect(compute.series.map(p => [p.date, p.usedCost, p.unusedCost, p.uncoveredOnDemandCost])).toEqual([
        ['2026-01-05', 90, 0, 50], ['2026-01-06', 0, 10, 0], ['2026-01-12', 15, 0, 0],
      ]);
      expect(await filtered({ service: ['Amazon ElastiCache'] })).toEqual({ totals: sums(0, 0, 0, 0), spot: NO_SPOT, byType: [], series: [] });
    });

    it('keeps the rows that match every dimension filtered, as each entity of the coverage split has them', async () => {
      const byAccount = await coverage('account', {});
      for (const row of byAccount.rows) {
        const { totals } = await filtered({ account: [row.entity] });
        expect([totals.usedCost, totals.coveredOnDemandCost, totals.uncoveredOnDemandCost]).toEqual([row.usedCost, row.coveredOnDemandCost, row.uncoveredOnDemandCost]);
      }
      expect((await filtered({ account: ['222'], service: [COMPUTE] })).totals).toEqual(sums(30, 0, 40, 0));
    });

    it('filters by a tag, the empty value keeping the usage with none', async () => {
      expect((await filtered({ [TEAM_ID]: ['core'] })).totals).toEqual(sums(60, 10, 100, 50));
      expect((await filtered({ [TEAM_ID]: [''] })).totals).toEqual(sums(23, 0, 32, 0));
      expect((await filtered({ [TEAM_ID]: ['data', ''] })).totals).toEqual(sums(53, 0, 72, 0));
    });

    describe('unused commitment', () => {
      const shared = (): CommitmentQueryOptions => opts(provider('shared', ['2026-01']));

      // The plan paid 30 for instance hours and 10 for functions, and left 8
      // unused. The reservation paid for nothing and left 5.
      it('splits a commitment\'s unused cost by the share of its use the filter keeps', async () => {
        const whole = await filtered({}, JAN, undefined, shared());
        expect(whole.totals).toEqual(sums(40, 13, 74, 20));
        const functions = await filtered({ service: [FUNCTIONS] }, JAN, undefined, shared());
        expect(functions.totals).toEqual(sums(10, 2, 14, 20));
        expect(functions.series.map(p => [p.date, p.usedCost, p.unusedCost])).toEqual([['2026-01-05', 10, 0], ['2026-01-06', 0, 2]]);
        expect(functions.byType).toEqual([{ type: 'Savings Plan', ...sums(10, 2, 14, 0) }]);
        // The plan's utilization is the same under the filter as without it.
        expect(commitmentMetrics(functions.totals).utilization).toBeCloseTo(40 / 48, 12);
      });

      it('gives a commitment that paid for nothing to the filter its own unused line matches', async () => {
        // The idle reservation's line is of the compute service, in account 222.
        const compute = await filtered({ service: [COMPUTE] }, JAN, undefined, shared());
        expect(compute.totals).toEqual(sums(30, 11, 60, 0));
        expect(compute.byType).toEqual([
          { type: 'Savings Plan', ...sums(30, 6, 60, 0) },
          { type: 'Reservation', ...sums(0, 5, 0, 0) },
        ]);
        expect((await filtered({ account: ['222'] }, JAN, undefined, shared())).totals).toEqual(sums(0, 5, 0, 0));
        expect((await filtered({ account: ['111'] }, JAN, undefined, shared())).totals).toEqual(sums(40, 8, 74, 20));
      });

      it('adds up to the whole unused cost over filters that split the usage', async () => {
        const parts = await Promise.all([COMPUTE, FUNCTIONS, 'Amazon ElastiCache'].map(service => filtered({ service: [service] }, JAN, undefined, shared())));
        expect(parts.reduce((sum, part) => sum + part.totals.unusedCost, 0)).toBeCloseTo(13, 12);
        expect(parts.reduce((sum, part) => sum + part.totals.usedCost, 0)).toBe(40);
      });

      it('lists the commitments a filter keeps a share of, each with its whole figures', async () => {
        const whole = await listed({}, shared());
        expect(whole.commitments.map(c => [c.id, c.usedCost, c.unusedCost])).toEqual([[SP_TWO, 40, 8], [RI_IDLE, 0, 5]]);
        expect(await listed({ service: [FUNCTIONS] }, shared())).toEqual({ commitments: whole.commitments.slice(0, 1), commitmentCount: 1, endedUnused: { cost: 0, count: 0, ofCost: 2 } });
        // Both commitments stay, the plan with the three quarters of its unused cost that follow its EC2 use.
        expect(await listed({ service: [COMPUTE] }, shared())).toEqual({ ...whole, endedUnused: { cost: 0, count: 0, ofCost: 11 } });
        expect(await listed({ account: ['222'] }, shared())).toEqual({ commitments: whole.commitments.slice(1), commitmentCount: 1, endedUnused: { cost: 0, count: 0, ofCost: 5 } });
        expect(await listed({ service: [RDS] }, shared())).toEqual({ commitments: [], commitmentCount: 0, endedUnused: { cost: 0, count: 0, ofCost: 0 } });
      });

      // What says a commitment ended is the fee of another billed later: that
      // other one need not be among those the filter lists.
      it('still tells an ended commitment from every fee of its provider', async () => {
        const fees = opts(provider('fees', ['2026-08', '2026-09']));
        const september: DateRange = { start: asDateString('2026-09-01'), end: asDateString('2026-09-30') };
        const whole = await listed({}, fees, september);
        const expired = whole.commitments.find(c => c.id === RI_EXPIRED);
        expect(expired?.endsAt).toBe('2026-09-10 12:16');
        // Every reservation of the fixture is held by account 222, where its usage ran.
        const kept = await listed({ account: ['222'] }, fees, september);
        expect(kept.commitments.find(c => c.id === RI_EXPIRED)).toEqual(expired);
        // Its unused cost counts as ended under the filter that keeps it, and not under one that does not.
        expect(kept.endedUnused).toEqual(whole.endedUnused);
        expect(whole.endedUnused.count).toBe(1);
        expect((await listed({ service: [FUNCTIONS] }, fees, september)).endedUnused).toEqual({ cost: 0, count: 0, ofCost: 0 });
      });
    });

    // Account 111 has on-demand instance hours and no covered usage of its
    // own: the reservation that makes them eligible ran in account 222.
    it('counts on-demand usage as eligible by what commitments covered outside the filter too', async () => {
      const split = opts(provider('split', ['2026-01']));
      expect((await filtered({}, JAN, undefined, split)).totals).toEqual(sums(30, 0, 60, 50));
      expect((await filtered({ account: ['111'] }, JAN, undefined, split)).totals).toEqual(sums(0, 0, 0, 50));
      expect((await coverage('service', { account: ['111'] }, split)).rows).toEqual([
        { entity: COMPUTE, usedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 50, spotCost: 0 },
      ]);
    });

    it('filters the coverage split, and counts the entities left', async () => {
      expect(await coverage('service', { account: ['222'] })).toEqual({
        rows: [
          { entity: COMPUTE, usedCost: 30, coveredOnDemandCost: 40, uncoveredOnDemandCost: 0, spotCost: 0 },
          { entity: RDS, usedCost: 8, coveredOnDemandCost: 12, uncoveredOnDemandCost: 0, spotCost: 0 },
        ],
        entityCount: 2,
      });
      // A filter on the dimension the split is by leaves the entities it lists.
      expect(await coverage('service', { service: [RDS] })).toEqual({
        rows: [{ entity: RDS, usedCost: 8, coveredOnDemandCost: 12, uncoveredOnDemandCost: 0, spotCost: 0 }],
        entityCount: 1,
      });
      expect(await coverage('account', { [TEAM_ID]: ['core'] })).toEqual({
        rows: [{ entity: '111', usedCost: 60, coveredOnDemandCost: 100, uncoveredOnDemandCost: 50, spotCost: 0 }],
        entityCount: 1,
      });
    });

    it('takes an account by the name the split shows it under', async () => {
      const named: CommitmentQueryOptions = { ...opts(AWS), accountReverseMap: new Map([['Dev', ['222']]]) };
      expect((await filtered({ account: ['Dev'] }, JAN, undefined, named)).totals).toEqual(sums(38, 0, 52, 0));
      expect((await coverage('account', { account: ['Dev'] }, named)).rows.map(r => r.entity)).toEqual(['222']);
    });

    it('filters a series by the hour, a commitment\'s idle hours going with its share', async () => {
      const hours = opts(provider('hours', ['2026-05', '2026-06']));
      const may: DateRange = { start: asDateString('2026-05-01'), end: asDateString('2026-05-02') };
      // Account 111 has the savings plan's hour, its unused part and the on-demand usage.
      expect(await filtered({ account: ['111'] }, may, 'hourly', hours)).toEqual({
        totals: sums(3, 2, 6, 8),
        spot: NO_SPOT,
        byType: [{ type: 'Savings Plan', ...sums(3, 2, 6, 0) }],
        series: [
          { date: '2026-05-01 05:00', ...sums(3, 2, 6, 4), spot: NO_SPOT, coveredByType: { 'Savings Plan': 6 } },
          { date: '2026-05-02 23:00', ...sums(0, 0, 0, 4), spot: NO_SPOT, coveredByType: {} },
        ],
      });
      // Account 222 has the reservation: its twelve idle hours, and no other.
      const reserved = await filtered({ account: ['222'] }, may, 'hourly', hours);
      expect(reserved.totals).toEqual(sums(39, 9, 78, 0));
      expect(reserved.series.filter(p => p.unusedCost !== 0).map(p => p.date)).toEqual(Array.from({ length: 12 }, (_, i) => `2026-05-02 ${String(i + 12)}:00`));
      expect(buildCommitmentSeriesQuery({ dateRange: JAN, granularity: 'hourly', filters: toFilterMap({ account: ['111'] }) }, hours)).toBeNull();
    });

    it('reads a tag\'s account fallback and the short descriptions only for a filter on them', async () => {
      const orgAccountsPath = join(dataDir, 'org-accounts-filter.json');
      await writeFile(orgAccountsPath, JSON.stringify([{ id: '111', ouPath: '/', tags: { team: 'platform' } }, { id: '222', ouPath: '/', tags: {} }]));
      const SHORT = asDimensionId('short_description');
      const wide: CommitmentQueryOptions = {
        dataDir,
        dimensions: {
          builtIn: [...dimensions.builtIn, { name: SHORT, label: 'Short Description', field: 'short_description' }],
          tags: [{ ...TEAM, accountTagFallback: 'team' }],
        },
        orgAccountsPath,
        providers: [AWS],
      };
      const query = (filters: Filters) => buildCommitmentSeriesQuery({ dateRange: JAN, filters: toFilterMap(filters) }, wide);
      const list = (filters: Filters) => buildCommitmentListQuery({ dateRange: JAN, filters: toFilterMap(filters) }, wide);
      // The untagged reservation hours of account 111 take its team.
      expect(buildCommitmentSeries(await run(query({ [TEAM_ID]: ['platform'] }))).totals).toEqual(sums(15, 0, 20, 0));
      expect(buildCommitmentList(await run(list({ [TEAM_ID]: ['platform'] })), new Map()).commitments.map(c => c.id)).toEqual([RI]);
      expect(query({ [TEAM_ID]: ['platform'] })?.sql).toContain('read_json');
      expect(list({ [TEAM_ID]: ['platform'] })?.sql).toContain('read_json');
      // Every usage line of the fixture is described 'usage'; the plan's unused line is not.
      expect(buildCommitmentSeries(await run(query({ short_description: ['usage'] }))).totals).toEqual(sums(113, 10, 172, 50));
      expect(query({ short_description: ['usage'] })?.sql).toContain('short_description');
      for (const plain of [query({ service: [RDS] }), list({ service: [RDS] }), buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service'), filters: toFilterMap({ account: ['111'] }) }, wide)]) {
        expect(plain?.sql).not.toContain('read_json');
        expect(plain?.sql).not.toContain('short_description');
      }
      // The coverage split reads the tag of a filter as it reads the tag it splits by.
      const byService = buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service'), filters: toFilterMap({ [TEAM_ID]: ['platform'] }) }, wide);
      expect(buildCommitmentCoverage(await run(byService)).rows).toEqual([{ entity: COMPUTE, usedCost: 15, coveredOnDemandCost: 20, uncoveredOnDemandCost: 0, spotCost: 5 }]);
    });

    it('binds a filter\'s values and refuses a dimension that is not configured', async () => {
      const hostile = `${RDS}' OR '1'='1`;
      for (const build of [buildCommitmentSeriesQuery, buildCommitmentListQuery]) {
        const query = build({ dateRange: JAN, filters: toFilterMap({ service: [hostile] }) }, opts(AWS));
        expect(query?.sql).not.toContain(hostile);
        expect(query?.params).toContain(hostile);
        expect(await run(query)).toEqual([]);
        expect(() => build({ dateRange: JAN, filters: toFilterMap({ 'x; DROP TABLE t': ['a'] }) }, opts(AWS))).toThrow(/Unknown dimension/);
      }
      expect(() => buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service'), filters: toFilterMap({ nope: ['a'] }) }, opts(AWS))).toThrow(/Unknown dimension/);
    });

    it('builds no query when no provider holds a day of the range', () => {
      const december: DateRange = { start: asDateString('2025-12-01'), end: asDateString('2025-12-31') };
      const none = opts(provider('aws', []));
      expect(buildCommitmentSeriesQuery({ dateRange: december, filters: toFilterMap({ service: [RDS] }) }, none)).toBeNull();
      expect(buildCommitmentListQuery({ dateRange: december, filters: toFilterMap({ service: [RDS] }) }, none)).toBeNull();
    });
  });

  // Spot usage is priced by the market and no commitment can cover it: it is
  // read beside the four sums and is in none of them.
  describe('spot usage', () => {
    const SPOT_PROVIDER = provider('spots', ['2026-10']);
    // Built per test: the data directory exists once the fixtures are written.
    const spots = (): CommitmentQueryOptions => opts(SPOT_PROVIDER);
    const FIRST: DateRange = { start: asDateString('2026-10-01'), end: asDateString('2026-10-01') };
    const filteredBy = async (filters: Record<string, string[]>, options: CommitmentQueryOptions = opts(AWS), range: DateRange = JAN, granularity?: Granularity) =>
      buildCommitmentSeries(await run(buildCommitmentSeriesQuery({ dateRange: range, granularity, filters: toFilterMap(filters) }, options)));

    it('gives what spot usage cost and its on-demand worth, in no commitment figure', async () => {
      const jan = await series(JAN);
      expect(jan.spot).toEqual({ cost: 5, onDemandCost: 6 });
      expect(jan.series.map(p => [p.date, p.spot.cost, p.spot.onDemandCost])).toEqual([
        ['2026-01-05', 5, 6], ['2026-01-06', 0, 0], ['2026-01-07', 0, 0], ['2026-01-12', 0, 0],
      ]);
      // Neither covered nor eligible on-demand usage, and no commitment type of its own.
      expect(jan.totals).toEqual({ usedCost: 113, unusedCost: 10, coveredOnDemandCost: 172, uncoveredOnDemandCost: 50 });
      expect(jan.byType.map(t => t.type).sort()).toEqual(['Reservation', 'Savings Plan']);
      expect((await series(JAN, 'monthly')).series.map(p => [p.date, p.spot.cost])).toEqual([['2026-01-01', 5]]);
    });

    it('counts a spot line with no list price at what it cost, and buckets it where no commitment is', async () => {
      const day = await series(FIRST, undefined, SPOT_PROVIDER);
      expect(day.spot).toEqual({ cost: 7, onDemandCost: 8 });
      expect(day.totals).toEqual({ usedCost: 4, unusedCost: 0, coveredOnDemandCost: 8, uncoveredOnDemandCost: 0 });
      const hours = await series(FIRST, 'hourly', SPOT_PROVIDER);
      expect(hours.spot).toEqual(day.spot);
      expect(hours.totals).toEqual(day.totals);
      expect(hours.series).toEqual([
        { date: '2026-10-01 03:00', usedCost: 4, unusedCost: 0, coveredOnDemandCost: 8, uncoveredOnDemandCost: 0, spot: { cost: 5, onDemandCost: 6 }, coveredByType: { Reservation: 8 } },
        // An hour with spot usage alone has its bucket.
        { date: '2026-10-01 07:00', usedCost: 0, unusedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0, spot: { cost: 2, onDemandCost: 2 }, coveredByType: {} },
      ]);
    });

    // The greater of list price and cost would count a correction at what it
    // cost alone, and leave the rest of the corrected line's list price standing.
    it('takes a corrected spot line\'s on-demand worth back whole, by the day and by the hour', async () => {
      const corrected = provider('corrected', ['2026-11']);
      const day: DateRange = { start: asDateString('2026-11-01'), end: asDateString('2026-11-01') };
      for (const granularity of [undefined, 'hourly'] as const) {
        const { spot, totals } = await series(day, granularity, corrected);
        expect(spot).toEqual({ cost: 5, onDemandCost: 6 });
        expect(totals).toEqual({ usedCost: 4, unusedCost: 0, coveredOnDemandCost: 8, uncoveredOnDemandCost: 0 });
      }
    });

    it('follows the usage filters, by the day and by the hour', async () => {
      expect((await filteredBy({ account: ['111'] })).spot).toEqual({ cost: 5, onDemandCost: 6 });
      expect((await filteredBy({ account: ['222'] })).spot).toEqual(NO_SPOT);
      expect((await filteredBy({ service: ['Amazon Relational Database Service'] })).spot).toEqual(NO_SPOT);
      for (const granularity of [undefined, 'hourly'] as const) {
        expect((await filteredBy({ account: ['222'] }, spots(), FIRST, granularity)).spot).toEqual({ cost: 2, onDemandCost: 2 });
        expect((await filteredBy({ service: ['Amazon Elastic Compute Cloud'] }, spots(), FIRST, granularity)).spot).toEqual({ cost: 5, onDemandCost: 6 });
      }
    });

    it('gives each entity of the coverage split its spot cost, one with spot usage alone after the others', async () => {
      const split = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: FIRST, groupBy: asDimensionId('service') }, spots())));
      expect(split).toEqual({
        rows: [
          { entity: 'Amazon Elastic Compute Cloud', usedCost: 4, coveredOnDemandCost: 8, uncoveredOnDemandCost: 0, spotCost: 5 },
          { entity: 'Amazon Elastic Container Service', usedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0, spotCost: 2 },
        ],
        entityCount: 2,
      });
      // A Compute savings plan's services hold the spot usage of both.
      const compute = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: FIRST, groupBy: asDimensionId('service'), plan: 'compute' }, spots())));
      expect(compute.rows.map(r => [r.entity, r.spotCost])).toEqual([['Amazon Elastic Compute Cloud', 5], ['Amazon Elastic Container Service', 2]]);
    });
  });

  describe('the usage a kind of savings plan covers', () => {
    const PLAN_SERVICE = 'Savings Plans for AWS Compute usage';
    async function services(plan: 'compute' | 'database' | 'sagemaker', options: CommitmentQueryOptions): Promise<string[]> {
      const query = buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service'), plan }, options);
      return buildCommitmentCoverage(await run(query)).rows.map(r => r.entity);
    }

    it('keeps the services AWS lists for the plan, whatever commitment covered them', async () => {
      // January's instance hours are covered by a plan and a reservation; its
      // database hours by a reservation alone.
      // A plan's own unused line comes last: see the next test.
      expect(await services('compute', opts(AWS))).toEqual(['Amazon Elastic Compute Cloud', PLAN_SERVICE]);
      expect(await services('database', opts(AWS))).toEqual(['Amazon Relational Database Service']);
      expect(await services('sagemaker', opts(AWS))).toEqual([]);
      expect(await services('compute', opts(provider('shared', ['2026-01'])))).toEqual(['Amazon Elastic Compute Cloud', 'AWS Lambda', PLAN_SERVICE]);
    });

    // A plan that paid for nothing has only its own unused line to place it,
    // and that line's service is the plan's. The split lists it, so that the
    // filter the page sets from it keeps the plan's unused cost.
    it('lists the service of a plan\'s own unused line, which keeps an idle plan under the filter', async () => {
      const shared = opts(provider('shared', ['2026-01']));
      // The 6th: the plan paid for nothing that day, and left 8 unused.
      const sixth: DateRange = { start: asDateString('2026-01-06'), end: asDateString('2026-01-06') };
      const split = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: sixth, groupBy: asDimensionId('service'), plan: 'compute' }, shared)));
      expect(split.rows).toEqual([{ entity: PLAN_SERVICE, usedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0, spotCost: 0 }]);
      const totalsUnder = async (range: DateRange, names: string[]) => buildCommitmentSeries(await run(buildCommitmentSeriesQuery({ dateRange: range, filters: toFilterMap({ service: names }) }, shared))).totals.unusedCost;
      expect(await totalsUnder(sixth, [PLAN_SERVICE])).toBeCloseTo(8, 10);
      // Without it the plan is in no service's figures that day.
      expect(await totalsUnder(sixth, ['Amazon Elastic Compute Cloud', 'AWS Lambda'])).toBeCloseTo(5, 10);
      // Over the month the plan has use, and its service changes nothing: 8 by its use, 5 on the idle reservation.
      expect(await totalsUnder(JAN, await services('compute', shared))).toBeCloseTo(13, 10);
      expect(await totalsUnder(JAN, ['Amazon Elastic Compute Cloud', 'AWS Lambda'])).toBeCloseTo(13, 10);
    });

    it('adds what a plan of the kind paid for, told by the plan\'s own lines', async () => {
      const plans = opts(provider('plans', ['2026-01']));
      // OpenSearch is on the list; Kendra is not, and the Database plan paid for it.
      expect(await services('database', plans)).toEqual(['Amazon OpenSearch Service', 'Amazon Kendra']);
      expect(await services('compute', plans)).toEqual(['Amazon Elastic Compute Cloud']);
      const query = buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service'), plan: 'database' }, plans);
      expect(query?.params).toContain('DatabaseSavingsPlans');
      expect(query?.sql).not.toContain('DatabaseSavingsPlans');
    });

    it('keeps the usage the filters keep as well', async () => {
      const query = buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('service'), plan: 'compute', filters: toFilterMap({ account: ['222'] }) }, opts(AWS));
      expect(buildCommitmentCoverage(await run(query)).rows).toEqual([{ entity: 'Amazon Elastic Compute Cloud', usedCost: 30, coveredOnDemandCost: 40, uncoveredOnDemandCost: 0, spotCost: 0 }]);
    });
  });
});
