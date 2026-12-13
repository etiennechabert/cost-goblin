import type { ProviderName } from '../../types/branded.js';
import type { GcpProviderConfig, GcpSyncConfig, SyncTierConfig } from '../../types/config.js';
import { hasControlChar } from '../../config/control-chars.js';
import { SERVICE_ACCOUNT_EMAIL_RULE, isServiceAccountEmail } from '../../config/service-account.js';
import {
  ConfigValidationError,
  assertNumber,
  assertObject,
  assertString,
  validateBucketPath,
} from '../../config/validation-primitives.js';
import { gcsTiersOverlap } from '../../sync/gcs-export-layout.js';
import { GCS_BUCKET_NAME_RULES, isValidGcsBucketName, splitGcsLocation } from '../../sync/gcs-bucket-name.js';

/** A `gcp` provider's daily tier. The bucket is a `gs://bucket/prefix`
 *  location (the scheme is optional, matching how the AWS arm tolerates a
 *  bare `bucket/prefix`), but an `s3://` URL is rejected outright: it is a
 *  copy-paste mistake that would otherwise surface much later as an empty
 *  listing with no explanation. */
function validateGcsSyncTier(raw: unknown, context: string): SyncTierConfig {
  assertObject(raw, context);
  const bucketRaw: unknown = raw['bucket'];
  if (typeof bucketRaw === 'string' && bucketRaw.startsWith('s3://')) {
    throw new ConfigValidationError(`${context}.bucket is an S3 URL — a 'gcp' provider needs a gs:// bucket location`);
  }
  const bucket = validateBucketPath(bucketRaw, `${context}.bucket`, 'GCS');
  // The bucket half reaches the Storage SDK's request URL unencoded and, on
  // Windows, the `gcloud storage rsync` source on a cmd.exe line — so it must
  // meet the GCS naming rules, which admit no URL or shell metacharacter. The
  // value is stored unchanged: `gcsTiersOverlap` compares the raw strings.
  if (!isValidGcsBucketName(splitGcsLocation(String(bucket)).bucket)) {
    throw new ConfigValidationError(`${context}.bucket has an invalid GCS bucket name — ${GCS_BUCKET_NAME_RULES}`);
  }
  assertNumber(raw['retentionDays'], `${context}.retentionDays`);
  return {
    bucket,
    retentionDays: raw['retentionDays'],
  };
}

/** GCP syncs `daily` and, optionally, `hourly` — both published by
 *  `scripts/gcp-focus-exporter` from the one upstream table.
 *
 *  `costOptimization` is rejected rather than ignored: there is no GCP
 *  delivery behind that name, and silently dropping a tier the user configured
 *  would look like a sync bug. */
function validateGcpSync(raw: unknown): GcpSyncConfig {
  assertObject(raw, 'sync');
  const daily = validateGcsSyncTier(raw['daily'], 'sync.daily');
  const hourly = raw['hourly'] === undefined ? undefined : validateGcsSyncTier(raw['hourly'], 'sync.hourly');
  if (raw['costOptimization'] !== undefined) {
    throw new ConfigValidationError(`sync.costOptimization is not supported for a 'gcp' provider — it has no Cost Optimization Hub analogue`);
  }
  if (hourly !== undefined && gcsTiersOverlap(String(daily.bucket), String(hourly.bucket))) {
    // Both tiers reading one folder would sync the same rows into
    // `raw/daily-*` AND `raw/hourly-*`, so the intraday views would show the
    // daily grain and the two tiers would fight over retention.
    //
    // CONTAINMENT, not just equality: the exporter writes `<prefix>/daily/` and
    // `<prefix>/hourly/`, so `daily: gs://b/focus` + `hourly: gs://b/focus/hourly`
    // — which is what following the deploy script's closing line produces —
    // makes the daily listing match every hourly shard too.
    throw new ConfigValidationError(`sync.hourly.bucket must not overlap sync.daily.bucket — the exporter publishes each tier to its own folder`);
  }
  assertNumber(raw['intervalMinutes'], 'sync.intervalMinutes');
  return {
    daily,
    ...(hourly === undefined ? {} : { hourly }),
    intervalMinutes: raw['intervalMinutes'],
  };
}

/** Optional path to a service-account JSON key. Absent means Application
 *  Default Credentials — the documented default — so an explicitly empty
 *  string is rejected rather than silently treated as "use ADC": it almost
 *  always means a UI field was left blank by accident. */
function validateGcpKeyFile(raw: unknown, ctx: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  assertString(raw, `${ctx}.keyFile`);
  if (raw.length === 0 || hasControlChar(raw)) {
    throw new ConfigValidationError(`${ctx}.keyFile must be a path to a service-account JSON key, or omitted to use Application Default Credentials`);
  }
  return raw;
}

/** A service-account email to impersonate. The value is passed to the gcloud
 *  CLI as `--impersonate-service-account=<value>`, so it is checked against the
 *  documented service-account address grammar rather than accepted verbatim —
 *  a config file can arrive from a shared bundle, and an unvalidated value
 *  would land straight in an argv array. */
function validateServiceAccountEmail(raw: unknown, ctx: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  assertString(raw, `${ctx}.impersonateServiceAccount`);
  if (!isServiceAccountEmail(raw)) {
    throw new ConfigValidationError(
      `${ctx}.impersonateServiceAccount must be ${SERVICE_ACCOUNT_EMAIL_RULE}`,
    );
  }
  return raw;
}

export function validateGcpProvider(raw: Readonly<Record<string, unknown>>, name: ProviderName, ctx: string): GcpProviderConfig {
  const keyFile = validateGcpKeyFile(raw['keyFile'], ctx);
  const impersonate = validateServiceAccountEmail(raw['impersonateServiceAccount'], ctx);
  // Rejected rather than silently half-applied: they are two answers to the
  // same question. Impersonation mints the reader's token from the user's
  // own credentials (ADC for the listing, gcloud's account for the
  // download), so it needs no key file — and a key file is already the
  // reader's identity, with nothing left to impersonate.
  if (keyFile !== undefined && impersonate !== undefined) {
    throw new ConfigValidationError(
      `${ctx} sets both keyFile and impersonateServiceAccount — pick one. Impersonation reads as the service account from your own 'gcloud auth application-default login' and needs no key file.`,
    );
  }
  const sync = validateGcpSync(raw['sync']);
  return {
    name,
    type: 'gcp',
    ...(keyFile === undefined ? {} : { keyFile }),
    ...(impersonate === undefined ? {} : { impersonateServiceAccount: impersonate }),
    sync,
  };
}
