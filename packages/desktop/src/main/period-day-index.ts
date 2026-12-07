import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildPeriodCurrenciesQuery,
  buildPeriodDaysQuery,
  buildPeriodRatelessCurrenciesQuery,
  currencyCodes,
  isQueryCancelled,
  logger,
  providerRawDir,
  USD_RATE_COLUMN,
  type PeriodDays,
  type ProviderName,
  type ProviderType,
} from '@costgoblin/core';
import type { RawRow } from './duckdb-client.js';

interface PeriodDayIndexDeps {
  readonly dataDir: string;
  /** Runs a day-list query. Many queries wait on one answer, so whatever
   *  runs it must be out of reach of a view's cancel, as a rollup build is. */
  readonly runQuery: (sql: string) => Promise<RawRow[]>;
  /** True for a failure that says nothing about the files read (the query
   *  engine stopped): rethrown, as a cancelled query is. */
  readonly isEngineFailure?: (err: unknown) => boolean;
}

interface IndexedPeriod {
  readonly fingerprint: string;
  readonly values: readonly string[];
}

type ProviderRef = { readonly name: ProviderName; readonly type: ProviderType };

/** One thing the index reads from a period's files: the query that reads it,
 *  how its rows become values, and what the log says when it can't be read. */
interface PeriodFact {
  readonly id: 'days' | 'currencies' | 'rateless-currencies';
  readonly query: (dataDir: string, provider: ProviderRef, tier: string, period: string) => string;
  readonly parse: (rows: readonly RawRow[]) => string[];
  readonly unreadable: (tier: string, period: string, provider: string) => string;
}

/** Index queries running at once. A first use asks for every month on disk;
 *  each is a scan of one dictionary-encoded column. */
const MAX_CONCURRENT_QUERIES = 4;

function daysOf(rows: readonly RawRow[]): string[] {
  return rows.flatMap((row) => {
    const day = row['day'];
    return typeof day === 'string' ? [day] : [];
  });
}

const DAYS: PeriodFact = {
  id: 'days',
  query: buildPeriodDaysQuery,
  parse: daysOf,
  unreadable: (tier, period, provider) => `period-days: could not read the days of ${tier} ${period} (${provider}); `
    + 'ranges read it by its own month only',
};

const CURRENCIES: PeriodFact = {
  id: 'currencies',
  query: buildPeriodCurrenciesQuery,
  // A value that is not a currency code (the column holds free text) is not
  // taken as one: it would be shown beside every amount.
  parse: rows => currencyCodes(rows.map(row => row['currency'])),
  unreadable: (tier, period, provider) => `period-currencies: could not read the billing currency of ${tier} ${period} (${provider}); `
    + 'it is left out of the workspace currency',
};

const RATELESS_CURRENCIES: PeriodFact = {
  id: 'rateless-currencies',
  query: buildPeriodRatelessCurrenciesQuery,
  parse: rows => currencyCodes(rows.map(row => row['currency'])),
  unreadable: (tier, period, provider) => `period-currencies: could not read which amounts of ${tier} ${period} (${provider}) carry an exchange rate; `
    + 'it is left out of the decision to convert the workspace',
};

/**
 * Which UTC days each billing period's raw files hold rows of (`PeriodDays`):
 * what `periodsForRange` needs to tell which periods a date range reads. A
 * period's files hold days of other months too, so the answer comes from the
 * files themselves.
 *
 * The index also reads each period's billing currencies (`currenciesFor`), by
 * the same rules: what a workspace's amounts are shown in.
 *
 * A period's days are read once (about 30 ms for a month of 30 million line
 * items) and kept for as long as its files stay the same: every call checks
 * their names, sizes and modification times, so a sync, a deleted month or a
 * pulled share is seen without anyone having to say so. Nothing is written to
 * disk; a start reads every month again.
 *
 * A period whose days can't be read (a file a download left half written) is
 * left out of the answer and logged, and read again on the next call. The
 * range then takes it by the months it touches, as every period was before:
 * a file that can't be read fails the queries on its own month, not all of
 * them.
 */
export class PeriodDayIndex {
  private readonly dataDir: string;
  private readonly runQuery: (sql: string) => Promise<RawRow[]>;
  private readonly isEngineFailure: (err: unknown) => boolean;
  private readonly indexed = new Map<string, IndexedPeriod>();
  /** Queries in flight, by fact, period and fingerprint. */
  private readonly reading = new Map<string, Promise<readonly string[]>>();
  /** Fingerprints being read, by period. */
  private readonly listing = new Map<string, Promise<string | null>>();
  /** The periods whose last read failed: logged when they start failing, not
   *  on every query that finds them still unreadable. */
  private readonly failing = new Set<string>();
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(deps: PeriodDayIndexDeps) {
    this.dataDir = deps.dataDir;
    this.runQuery = deps.runQuery;
    this.isEngineFailure = deps.isEngineFailure ?? ((): boolean => false);
  }

  /** The days of each of `periods` (the provider's months on disk for
   *  `tier`). Rejects only with a cancellation or an engine failure. */
  async daysFor(
    provider: ProviderRef,
    tier: 'daily' | 'hourly',
    periods: readonly string[],
  ): Promise<PeriodDays> {
    const entries = await Promise.all(periods.map(async (period): Promise<[string, readonly string[]] | null> => {
      const days = await this.factOfPeriod(DAYS, provider, tier, period);
      return days === null ? null : [period, days];
    }));
    return Object.fromEntries(entries.filter(entry => entry !== null));
  }

  /** The billing currencies of `periods`' files, each once, sorted: ISO 4217
   *  codes. A period that can't be read, or whose files name no currency,
   *  adds none. Rejects only with a cancellation or an engine failure. */
  async currenciesFor(
    provider: ProviderRef,
    tier: 'daily' | 'hourly',
    periods: readonly string[],
  ): Promise<readonly string[]> {
    const perPeriod = await Promise.all(periods.map(period => this.factOfPeriod(CURRENCIES, provider, tier, period)));
    return currencyCodes(perPeriod.flatMap(codes => codes ?? []));
  }

  /** The billing currencies, among those of `periods`' files, of rows with
   *  no usable exchange rate: what can't be converted. For a provider whose
   *  export has no rate, that is every currency it bills in, which the
   *  currency read already answers. Same rules as `currenciesFor`. */
  async ratelessCurrenciesFor(
    provider: ProviderRef,
    tier: 'daily' | 'hourly',
    periods: readonly string[],
  ): Promise<readonly string[]> {
    if (USD_RATE_COLUMN[provider.type] === null) return this.currenciesFor(provider, tier, periods);
    const perPeriod = await Promise.all(periods.map(period => this.factOfPeriod(RATELESS_CURRENCIES, provider, tier, period)));
    return currencyCodes(perPeriod.flatMap(codes => codes ?? []));
  }

  private async factOfPeriod(
    fact: PeriodFact,
    provider: ProviderRef,
    tier: 'daily' | 'hourly',
    period: string,
  ): Promise<readonly string[] | null> {
    const key = `${fact.id}\0${String(provider.name)}\0${tier}\0${period}`;
    const fingerprint = await this.fingerprint(provider.name, tier, period);
    if (fingerprint === null) return null;
    const known = this.indexed.get(key);
    if (known?.fingerprint === fingerprint) return known.values;

    const readingKey = `${key}\0${fingerprint}`;
    let reading = this.reading.get(readingKey);
    if (reading === undefined) {
      reading = this.limited(async () => fact.parse(await this.runQuery(fact.query(this.dataDir, provider, tier, period))));
      this.reading.set(readingKey, reading);
      const done = (): void => { this.reading.delete(readingKey); };
      void reading.then(done, done);
    }
    try {
      const values = await reading;
      this.indexed.set(key, { fingerprint, values });
      this.failing.delete(key);
      return values;
    } catch (err: unknown) {
      if (isQueryCancelled(err) || this.isEngineFailure(err)) throw err;
      // Every query asks again until the files read; a file still being
      // downloaded changes on each, so the log says it once, not each time.
      if (!this.failing.has(key)) {
        this.failing.add(key);
        logger.warn(`${fact.unreadable(tier, period, String(provider.name))} — ${err instanceof Error ? err.message : String(err)}`);
      }
      return null;
    }
  }

  /** A period's fingerprint, read once for the callers that ask at the same
   *  time: every query asks for a period's days and its currencies together,
   *  and a dashboard sends a dozen queries at once, all over the same files. */
  private fingerprint(provider: ProviderName, tier: string, period: string): Promise<string | null> {
    const key = `${String(provider)}\0${tier}\0${period}`;
    let listing = this.listing.get(key);
    if (listing === undefined) {
      listing = this.readFingerprint(provider, tier, period);
      this.listing.set(key, listing);
      const done = (): void => { this.listing.delete(key); };
      void listing.then(done, done);
    }
    return listing;
  }

  /** What changes when the period's files do: each Parquet file's name, size
   *  and modification time. Null when the directory can't be listed, or holds
   *  no Parquet file: there is nothing to read the days of. */
  private async readFingerprint(provider: ProviderName, tier: string, period: string): Promise<string | null> {
    const dir = join(providerRawDir(this.dataDir, provider), `${tier}-${period}`);
    try {
      const files = (await readdir(dir)).filter(name => name.endsWith('.parquet')).sort((a, b) => a.localeCompare(b));
      if (files.length === 0) return null;
      const stamps = await Promise.all(files.map(async (name) => {
        const { size, mtimeMs } = await stat(join(dir, name));
        return `${name}\0${String(size)}\0${String(mtimeMs)}`;
      }));
      return stamps.join('\n');
    } catch {
      // The directory or a file went away under the listing (a sync replacing
      // the month): nothing to index until it is back.
      return null;
    }
  }

  /** Runs `task` once fewer than MAX_CONCURRENT_QUERIES are running. A task
   *  that ends hands its slot to the one waiting longest, so a newcomer never
   *  takes it first. */
  private async limited<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= MAX_CONCURRENT_QUERIES) {
      await new Promise<void>((resolve) => { this.waiting.push(resolve); });
    } else {
      this.running += 1;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next === undefined) this.running -= 1;
      else next();
    }
  }
}
