import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sqlStringLiteral } from '@costgoblin/core';
import { FIXTURE_GCP_PROVIDER, type Harness } from './ipc-harness.js';

/** Rewrites the GCP provider's daily files, in a harness's copy of the
 *  synthetic tree, as billed in euros at `rate` euros to the dollar, the
 *  amounts untouched. Beside a provider billed in dollars the workspace then
 *  converts them: each reads as `amount / rate` dollars. */
export async function billGcpInEuros(h: Harness, rate: number): Promise<void> {
  const raw = join(h.ws.dataDir, FIXTURE_GCP_PROVIDER, 'raw');
  const months = (await readdir(raw)).filter(name => name.startsWith('daily-'));
  await Promise.all(months.map(async (dir) => {
    const from = join(raw, dir, 'part-0.parquet');
    const to = join(raw, dir, `euros-at-${String(rate)}.parquet`);
    await h.db.runQuery(`COPY (
      SELECT *, 'EUR' AS BillingCurrency, CAST(${String(rate)} AS DOUBLE) AS x_CurrencyConversionRate
      FROM read_parquet(${sqlStringLiteral(from)})
    ) TO ${sqlStringLiteral(to)} (FORMAT PARQUET)`);
    await rm(from);
  }));
}
