import { asBucketPath } from '../types/branded.js';
import type { BucketPath } from '../types/branded.js';
import type { SyncTierConfig } from '../types/config.js';
import { hasControlChar } from './control-chars.js';

/** The checks every config validator builds on, in a module of their own so
 *  that the per-source validators (`sources/<type>/config.ts`) and
 *  `validator.ts`, which dispatches to them, share them without importing
 *  each other. */

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValidationError';
  }
}

export function assertObject(value: unknown, context: string): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ConfigValidationError(`${context} must be an object`);
  }
}

export function assertArray(value: unknown, context: string): asserts value is unknown[] {
  if (!Array.isArray(value)) {
    throw new ConfigValidationError(`${context} must be an array`);
  }
}

export function assertString(value: unknown, context: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new ConfigValidationError(`${context} must be a string`);
  }
}

export function assertNumber(value: unknown, context: string): asserts value is number {
  if (typeof value !== 'number') {
    throw new ConfigValidationError(`${context} must be a number`);
  }
}

/** The sync bucket is interpolated into an `aws s3 sync` source argument
 *  (`s3://<bucket>/<prefix>`), spawned via an argv array (no shell) and always
 *  carrying the `s3://` scheme — so the value can't act as a shell injection or
 *  a leading-dash flag. We therefore reject only genuinely malformed input: an
 *  empty value, a leading dash, `..` traversal, or control characters (which
 *  would corrupt logs / the argument). S3 keys legitimately contain `=`, `+`,
 *  `:`, spaces, etc. (e.g. Hive partition dirs like `billing_period=…`), so
 *  the key charset is intentionally left unrestricted — over-restricting it
 *  would reject valid existing configs on load.
 *
 *  A GCS location gets these rules plus one more. Its object prefix keeps the
 *  same permissive charset (GCS object names allow it too), but its BUCKET
 *  half is not a harmless API parameter: the Storage SDK puts it in the
 *  request URL unencoded, and on Windows it is also the `gcloud storage
 *  rsync` source on a cmd.exe command line (gcloud.cmd needs a shell). So
 *  `validateGcsSyncTier` additionally checks the bucket against the GCS
 *  naming rules (`isValidGcsBucketName`). `store` only selects the wording of
 *  the rejection message. */
export function validateBucketPath(raw: unknown, context: string, store: 'S3' | 'GCS' = 'S3'): BucketPath {
  assertString(raw, context);
  if (raw.length === 0 || raw.startsWith('-') || raw.includes('..') || hasControlChar(raw)) {
    throw new ConfigValidationError(`${context} is not a valid ${store} bucket location`);
  }
  return asBucketPath(raw);
}

export function validateSyncTier(raw: unknown, context: string): SyncTierConfig {
  assertObject(raw, context);
  const bucket = validateBucketPath(raw['bucket'], `${context}.bucket`);
  assertNumber(raw['retentionDays'], `${context}.retentionDays`);
  return {
    bucket,
    retentionDays: raw['retentionDays'],
  };
}
