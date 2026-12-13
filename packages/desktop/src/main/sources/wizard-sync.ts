import { DEFAULT_RETENTION_DAYS, isStringRecord } from '@costgoblin/core';
import type { WizardEntryInput } from './definition.js';

/** The retentionDays already configured for a tier on the entry being
 *  replaced, if any — so a wizard re-run that doesn't re-pick a tier's
 *  retention preserves it instead of resetting it to the default. */
export function existingTierRetention(existingSync: Readonly<Record<string, unknown>>, tier: string): number | undefined {
  const t: unknown = existingSync[tier];
  if (isStringRecord(t) && typeof t['retentionDays'] === 'number') return t['retentionDays'];
  return undefined;
}

/** The sync block of a bucket-backed entry (AWS, GCP). It inherits the
 *  previous entry's block, so a wizard run that didn't mention a tier keeps
 *  it: hourly is optional in both wizards, and a GCP re-run that picked only
 *  daily used to delete the hourly tier. `dropped` names keys the type's
 *  validator would reject, which are never carried.
 *
 *  Retention per tier: the wizard's picked value, else what the entry
 *  already had, else the shared DEFAULT_RETENTION_DAYS (single source of
 *  truth — the prune paths use the same constant, so a re-config can't drift
 *  a tier's cutoff). */
export function bucketTiersSync({ wizard, existingSync }: WizardEntryInput, dropped: readonly string[]): Record<string, unknown> {
  const sync: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(existingSync).filter(([key]) => !dropped.includes(key))),
    intervalMinutes: 60,
  };
  if (wizard.dailyBucket.length > 0) {
    const retentionDays = wizard.retentionDays ?? existingTierRetention(existingSync, 'daily') ?? DEFAULT_RETENTION_DAYS.daily;
    sync['daily'] = { bucket: wizard.dailyBucket, retentionDays };
  }
  // Both bucket types carry an hourly tier: GCP's FOCUS export is delivered
  // hourly and the exporter publishes that grain to its own folder.
  if (wizard.hourlyBucket !== undefined && wizard.hourlyBucket.length > 0) {
    const retentionDays = wizard.hourlyRetentionDays ?? existingTierRetention(existingSync, 'hourly') ?? DEFAULT_RETENTION_DAYS.hourly;
    sync['hourly'] = { bucket: wizard.hourlyBucket, retentionDays };
  }
  return sync;
}
