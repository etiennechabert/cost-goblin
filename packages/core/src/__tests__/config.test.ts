import { afterEach, describe, it, expect, vi } from 'vitest';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, loadDimensions, loadOrgTree, ConfigValidationError } from '../config/index.js';
import { validateConfig, validateDimensions, validateOrgTree } from '../config/validator.js';
import { MAX_NAME_STRIP_PATTERN_LENGTH, MAX_NAME_STRIP_PATTERNS, nameStripPatternViolations } from '../config/strip-pattern-limits.js';
import { logger } from '../logger/logger.js';
import { dimensionsConfigToYaml } from '../config/dimensions-serialize.js';
import type { AwsProviderConfig, DimensionsConfig, GcpProviderConfig, ProviderConfig } from '../types/config.js';
import { OU_PATH_SOURCE_KEY } from '../types/config.js';
import { asDimensionId, tagSqlColumn } from '../types/branded.js';

const fixturesDir = join(import.meta.dirname, '..', '__fixtures__', 'config');

/** Narrow a validated provider to the `aws` arm — `credentialsProfile` only
 *  exists there, so every assertion on it goes through this. Throws (failing
 *  the test loudly) when the arm is wrong. */
function awsArm(p: ProviderConfig | undefined): AwsProviderConfig {
  if (p?.type !== 'aws') throw new Error(`expected an 'aws' provider, got ${String(p?.type)}`);
  return p;
}

function gcpArm(p: ProviderConfig | undefined): GcpProviderConfig {
  if (p?.type !== 'gcp') throw new Error(`expected a 'gcp' provider, got ${String(p?.type)}`);
  return p;
}

describe('loadConfig', () => {
  it('loads and validates costgoblin.yaml', async () => {
    const config = await loadConfig(join(fixturesDir, 'costgoblin.yaml'));
    expect(config.providers).toHaveLength(1);
    expect(config.providers[0]?.type).toBe('aws');
    expect(config.providers[0]?.name).toBe('aws-main');
    expect(awsArm(config.providers[0]).credentialsProfile).toBe('test-profile');
    expect(config.providers[0]?.sync.daily.retentionDays).toBe(365);
    expect(config.providers[0]?.sync.hourly?.retentionDays).toBe(30);
    expect(config.defaults.periodDays).toBe(30);
  });
});

describe('loadDimensions', () => {
  it('loads built-in and tag dimensions', async () => {
    const dims = await loadDimensions(join(fixturesDir, 'dimensions.yaml'));
    expect(dims.builtIn).toHaveLength(11);
    expect(dims.builtIn[0]?.name).toBe('account');
    expect(dims.builtIn[0]?.displayField).toBe('account_name');
    expect(dims.tags).toHaveLength(4);
    expect(dims.tags[0]?.concept).toBe('owner');
    expect(dims.tags[0]?.normalize).toBe('lowercase-kebab');
    expect(dims.tags[0]?.aliases?.['core-banking']).toContain('corebanking');
  });
});

describe('loadOrgTree', () => {
  it('loads org tree with virtual and real nodes', async () => {
    const tree = await loadOrgTree(join(fixturesDir, 'org-tree.yaml'));
    expect(tree.tree).toHaveLength(1);
    const company = tree.tree[0];
    expect(company?.name).toBe('Company');
    expect(company?.virtual).toBe(true);
    expect(company?.children).toHaveLength(3);

    const engineering = company?.children?.[0];
    expect(engineering?.name).toBe('Engineering');
    expect(engineering?.virtual).toBe(true);
    expect(engineering?.children).toHaveLength(4);

    const sre = company?.children?.[2];
    expect(sre?.name).toBe('SRE');
    expect(sre?.virtual).toBeUndefined();
    expect(sre?.children).toHaveLength(2);
  });

  it('reads a missing org-tree.yaml as an empty tree', async () => {
    await expect(loadOrgTree(join(fixturesDir, 'no-such-org-tree.yaml'))).resolves.toEqual({ tree: [] });
  });

  // Write-only: the read fails with EACCES. It used to read as an empty tree,
  // so owner rollups lost the tree and exports left it out without a word.
  // Root reads it anyway, so the case can't be built there.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('rejects an org-tree.yaml it cannot read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cg-org-tree-'));
    try {
      const path = join(dir, 'org-tree.yaml');
      await writeFile(path, 'tree: []\n');
      await chmod(path, 0o200);

      await expect(loadOrgTree(path)).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('validateConfig', () => {
  it('throws on invalid input', () => {
    expect(() => validateConfig(null)).toThrow(ConfigValidationError);
    expect(() => validateConfig({})).toThrow(ConfigValidationError);
    expect(() => validateConfig({ providers: 'not-array' })).toThrow(ConfigValidationError);
  });

  it('throws on missing provider fields', () => {
    expect(() => validateConfig({
      providers: [{ name: 'test' }],
      defaults: { periodDays: 30, costMetric: 'x', lagDays: 1 },
    })).toThrow(ConfigValidationError);
  });

  it('accepts the flattened credentialsProfile field', () => {
    const config = validateConfig({
      providers: [{
        name: 'payer-a', type: 'aws', credentialsProfile: 'billing-a',
        sync: { daily: { bucket: 's3://b/daily', retentionDays: 30 }, intervalMinutes: 60 },
      }],
      defaults: { periodDays: 30, costMetric: 'unblended_cost', lagDays: 1 },
    });
    expect(awsArm(config.providers[0]).credentialsProfile).toBe('billing-a');
  });

  it('accepts the legacy nested credentials.profile shape and migrates it', () => {
    const config = validateConfig({
      providers: [{
        name: 'payer-a', type: 'aws', credentials: { profile: 'legacy-profile' },
        sync: { daily: { bucket: 's3://b/daily', retentionDays: 30 }, intervalMinutes: 60 },
      }],
      defaults: { periodDays: 30, costMetric: 'unblended_cost', lagDays: 1 },
    });
    expect(awsArm(config.providers[0]).credentialsProfile).toBe('legacy-profile');
  });

  it('rejects a provider name that is not filesystem/SQL-safe', () => {
    const withName = (name: string): unknown => ({
      providers: [{
        name, type: 'aws', credentialsProfile: 'p',
        sync: { daily: { bucket: 's3://b/daily', retentionDays: 30 }, intervalMinutes: 60 },
      }],
      defaults: { periodDays: 30, costMetric: 'unblended_cost', lagDays: 1 },
    });
    expect(() => validateConfig(withName('../escape'))).toThrow(ConfigValidationError);
    expect(() => validateConfig(withName("payer'; DROP"))).toThrow(ConfigValidationError);
    expect(() => validateConfig(withName('raw'))).toThrow(ConfigValidationError);
    expect(() => validateConfig(withName('ok-name'))).not.toThrow();
  });

  it('rejects duplicate provider names case-insensitively', () => {
    const provider = (name: string): unknown => ({
      name, type: 'aws', credentialsProfile: 'p',
      sync: { daily: { bucket: 's3://b/daily', retentionDays: 30 }, intervalMinutes: 60 },
    });
    expect(() => validateConfig({
      providers: [provider('payer-a'), provider('Payer-A')],
      defaults: { periodDays: 30, costMetric: 'unblended_cost', lagDays: 1 },
    })).toThrow(ConfigValidationError);
    expect(() => validateConfig({
      providers: [provider('payer-a'), provider('payer-b')],
      defaults: { periodDays: 30, costMetric: 'unblended_cost', lagDays: 1 },
    })).not.toThrow();
  });

  it('rejects a sync bucket that is not a plausible S3 location', () => {
    const withBucket = (bucket: string): unknown => ({
      providers: [{
        name: 'aws', type: 'aws', credentialsProfile: 'p',
        sync: { daily: { bucket, retentionDays: 30 }, intervalMinutes: 60 },
      }],
      defaults: { periodDays: 30, costMetric: 'unblended_cost', lagDays: 1 },
    });
    // An imported bundle must not smuggle a leading-dash flag, a newline/control
    // char, or `..` traversal into the `aws s3 sync` source argument.
    expect(() => validateConfig(withBucket('-rf'))).toThrow(ConfigValidationError);
    expect(() => validateConfig(withBucket('bucket/../../../etc'))).toThrow(ConfigValidationError);
    expect(() => validateConfig(withBucket('evil\n--profile=x'))).toThrow(ConfigValidationError);
    // Normal S3 locations still pass — including legitimate key characters like
    // a CUR 2.0 Hive partition prefix, which must not be over-rejected.
    expect(() => validateConfig(withBucket('s3://my-cur-bucket/daily/'))).not.toThrow();
    expect(() => validateConfig(withBucket('my-cur-bucket/daily'))).not.toThrow();
    expect(() => validateConfig(withBucket('s3://my-bucket/cur/BILLING_PERIOD=2026-06/'))).not.toThrow();
  });
});

describe('validateConfig — focus provider arm', () => {
  const focus = (sync: Record<string, unknown> = {}): unknown => ({
    providers: [{
      name: 'azure-main',
      type: 'focus',
      sync: { daily: { bucket: '/Users/me/exports/azure', retentionDays: 365 }, intervalMinutes: 60, ...sync },
    }],
    defaults: { periodDays: 30, costMetric: 'effective', lagDays: 1 },
  });

  it('accepts a folder of FOCUS files, with no credential field', () => {
    expect(validateConfig(focus()).providers[0]).toEqual({
      name: 'azure-main',
      type: 'focus',
      sync: { daily: { bucket: '/Users/me/exports/azure', retentionDays: 365 }, intervalMinutes: 60 },
    });
  });

  it.each([
    ['a Windows drive path', 'C:\\exports\\azure'],
    ['a UNC share', '\\\\nas\\billing\\azure'],
    ['a path with spaces and brackets', '/Volumes/Billing [2026]/azure export'],
  ])('accepts %s', (_label, bucket) => {
    expect(String(validateConfig(focus({ daily: { bucket, retentionDays: 365 } })).providers[0]?.sync.daily.bucket)).toBe(bucket);
  });

  it.each([
    ['a relative path', 'exports/azure'],
    ['a home shorthand', '~/exports/azure'],
    ['a bucket URL', 's3://billing/focus'],
    ['a path that climbs out of itself', '/Users/me/exports/../../other'],
    ['a path with a control character', '/Users/me/exp\norts'],
    ['an empty path', ''],
  ])('rejects %s', (_label, bucket) => {
    expect(() => validateConfig(focus({ daily: { bucket, retentionDays: 365 } }))).toThrow(
      "sync.daily.bucket of a 'focus' provider must be an absolute path to a folder on this computer, such as /Users/me/exports/azure or C:\\exports\\azure",
    );
  });

  it.each(['hourly', 'costOptimization'])('rejects a %s tier rather than dropping it', (tier) => {
    expect(() => validateConfig(focus({ [tier]: { bucket: '/Users/me/exports/other', retentionDays: 30 } }))).toThrow(
      `sync.${tier} is not supported for a 'focus' provider — a folder of FOCUS files has a daily tier only`,
    );
  });
});

describe('validateConfig — gcp provider arm', () => {
  const gcp = (overrides: Record<string, unknown> = {}): unknown => ({
    providers: [{
      name: 'gcp-main',
      type: 'gcp',
      sync: { daily: { bucket: 'gs://billing-export/focus', retentionDays: 365 }, intervalMinutes: 60 },
      ...overrides,
    }],
    defaults: { periodDays: 30, costMetric: 'effective', lagDays: 1 },
  });

  it('accepts a minimal gcp provider and defaults to Application Default Credentials', () => {
    const provider = gcpArm(validateConfig(gcp()).providers[0]);
    expect(provider.type).toBe('gcp');
    expect(String(provider.sync.daily.bucket)).toBe('gs://billing-export/focus');
    expect(provider.sync.daily.retentionDays).toBe(365);
    expect(provider.sync.intervalMinutes).toBe(60);
    // Absent rather than an explicit undefined value — the key must not be
    // written back to YAML on a round-trip.
    expect('keyFile' in provider).toBe(false);
  });

  it('keeps an explicit service-account key file', () => {
    const provider = gcpArm(validateConfig(gcp({ keyFile: '/home/me/sa-key.json' })).providers[0]);
    expect(provider.keyFile).toBe('/home/me/sa-key.json');
  });

  it('rejects an empty or control-character keyFile', () => {
    expect(() => validateConfig(gcp({ keyFile: '' }))).toThrow(ConfigValidationError);
    expect(() => validateConfig(gcp({ keyFile: 'key\n.json' }))).toThrow(ConfigValidationError);
    expect(() => validateConfig(gcp({ keyFile: 42 }))).toThrow(ConfigValidationError);
  });

  it('accepts a bare bucket/prefix as well as a gs:// URL, and rejects an s3:// one', () => {
    const withBucket = (bucket: string): unknown =>
      gcp({ sync: { daily: { bucket, retentionDays: 365 }, intervalMinutes: 60 } });
    expect(() => validateConfig(withBucket('gs://billing-export/focus/'))).not.toThrow();
    expect(() => validateConfig(withBucket('billing-export/focus'))).not.toThrow();
    // The exporter writes lowercase Hive folders — those characters must pass.
    expect(() => validateConfig(withBucket('gs://bkt/focus/billing_period=2026-07/'))).not.toThrow();
    // Pasting the AWS bucket into the GCP form is a real mistake; catch it at
    // load time rather than as a silently empty listing.
    expect(() => validateConfig(withBucket('s3://my-cur-bucket/daily'))).toThrow(ConfigValidationError);
    expect(() => validateConfig(withBucket('-rf'))).toThrow(ConfigValidationError);
    expect(() => validateConfig(withBucket('b/../../etc'))).toThrow(ConfigValidationError);
  });

  it('rejects a bucket name outside the GCS naming rules on both tiers', () => {
    // The Storage SDK puts the bucket in its request URL unencoded (so `\`,
    // `#`, `?`, `%2F` redirect the listing) and on Windows the name is the
    // rsync source on a cmd.exe line (so `"&calc&"` would run a command).
    // A shared config must not be able to carry either.
    const payloads = [
      String.raw`gs://evil-bkt\o#"&calc&"/focus/daily`,
      'gs://bkt"&calc&"/f',
      'gs://bkt?x=1/f',
      'gs://bkt%2Fo/f',
      'gs://Bkt/f',
      'gs:///f',
    ];
    for (const bad of payloads) {
      expect(() => validateConfig(gcp({
        sync: { daily: { bucket: bad, retentionDays: 365 }, intervalMinutes: 60 },
      })), `daily ${bad}`).toThrow(ConfigValidationError);
      expect(() => validateConfig(gcp({
        sync: {
          daily: { bucket: 'gs://billing-export/focus/daily', retentionDays: 365 },
          hourly: { bucket: bad, retentionDays: 14 },
          intervalMinutes: 60,
        },
      })), `hourly ${bad}`).toThrow(ConfigValidationError);
    }
    expect(() => validateConfig(gcp({
      sync: { daily: { bucket: 'gs://Bkt/f', retentionDays: 365 }, intervalMinutes: 60 },
    }))).toThrow(/invalid GCS bucket name/);
  });

  it('still accepts legal gs:// and bare GCS locations, stored unchanged', () => {
    for (const ok of ['gs://billing-export/focus', 'billing-export/focus', 'billing-export', 'gs://bkt/focus/billing_period=2026-07/']) {
      const provider = gcpArm(validateConfig(gcp({
        sync: { daily: { bucket: ok, retentionDays: 365 }, intervalMinutes: 60 },
      })).providers[0]);
      expect(String(provider.sync.daily.bucket)).toBe(ok);
    }
  });

  it('leaves the AWS key charset unrestricted by the GCS bucket rules', () => {
    // S3 keys legitimately carry `=`, `+`, `:` and spaces.
    const config = validateConfig({
      providers: [{
        name: 'payer-a', type: 'aws', credentialsProfile: 'p',
        sync: { daily: { bucket: 's3://My_Bucket/a=1/b+c/d:e/f g', retentionDays: 30 }, intervalMinutes: 60 },
      }],
      defaults: { periodDays: 30, costMetric: 'effective', lagDays: 1 },
    });
    expect(String(awsArm(config.providers[0]).sync.daily.bucket)).toBe('s3://My_Bucket/a=1/b+c/d:e/f g');
  });

  it('accepts a service account to impersonate, and rejects a malformed one', () => {
    const sa = 'costgoblin-reader@billing-504501.iam.gserviceaccount.com';
    expect(gcpArm(validateConfig(gcp({ impersonateServiceAccount: sa })).providers[0]).impersonateServiceAccount).toBe(sa);
    // Absent rather than an explicit undefined — it must not be written back
    // to YAML on a round-trip.
    expect('impersonateServiceAccount' in gcpArm(validateConfig(gcp()).providers[0])).toBe(false);

    // The value reaches the gcloud CLI as `--impersonate-service-account=<v>`
    // in an argv array, and a config can arrive from a shared bundle — so it
    // is checked against the service-account grammar, not taken on trust.
    for (const bad of [
      'not-an-email',
      'someone@gmail.com',
      'reader@project.example.com',
      '--flag-injection@p.iam.gserviceaccount.com',
      'x@p.iam.gserviceaccount.com evil',
      '',
      42,
    ]) {
      expect(() => validateConfig(gcp({ impersonateServiceAccount: bad })), String(bad)).toThrow(ConfigValidationError);
    }
  });

  it('rejects a key file combined with impersonation, which would split the two halves of a sync', () => {
    const sa = 'costgoblin-reader@billing-504501.iam.gserviceaccount.com';
    // Each alone is fine.
    expect(() => validateConfig(gcp({ keyFile: '/home/me/sa-key.json' }))).not.toThrow();
    expect(() => validateConfig(gcp({ impersonateServiceAccount: sa }))).not.toThrow();

    // Together they are contradictory, and the failure was silent: the download
    // half passes `--impersonate-service-account` to gcloud while the listing
    // half authenticates with the key alone, so listing ran as the key holder —
    // who the least-privilege recipe grants nothing — and returned a bare 403.
    expect(() => validateConfig(gcp({ keyFile: '/home/me/sa-key.json', impersonateServiceAccount: sa })))
      .toThrow(ConfigValidationError);
  });

  it('accepts an hourly tier alongside daily', () => {
    // The GCP FOCUS export is delivered at HOURLY grain; the exporter
    // publishes it untouched under …/hourly/ and a rollup under …/daily/,
    // so a GCP provider carries the same two tiers an AWS one does.
    const provider = gcpArm(validateConfig(gcp({
      sync: {
        daily: { bucket: 'gs://bkt/focus/daily', retentionDays: 365 },
        hourly: { bucket: 'gs://bkt/focus/hourly', retentionDays: 14 },
        intervalMinutes: 60,
      },
    })).providers[0]);
    expect(String(provider.sync.hourly?.bucket)).toBe('gs://bkt/focus/hourly');
    expect(provider.sync.hourly?.retentionDays).toBe(14);
  });

  it('omits hourly entirely when it is not configured', () => {
    // Absent rather than an explicit undefined, so a round-trip through the
    // sharing bundle does not write an empty `hourly:` key back to YAML.
    expect('hourly' in gcpArm(validateConfig(gcp()).providers[0])).toBe(false);
  });

  it('applies the gs:// bucket rules to the hourly tier too', () => {
    expect(() => validateConfig(gcp({
      sync: {
        daily: { bucket: 'gs://bkt/focus/daily', retentionDays: 365 },
        hourly: { bucket: 's3://b/focus/hourly', retentionDays: 14 },
        intervalMinutes: 60,
      },
    }))).toThrow(ConfigValidationError);
  });

  it('rejects two tiers pointed at one folder', () => {
    // Both tiers reading the same objects would sync identical rows into
    // raw/daily-* AND raw/hourly-*, so the intraday views would render the
    // daily grain and the tiers would fight over retention.
    expect(() => validateConfig(gcp({
      sync: {
        daily: { bucket: 'gs://bkt/focus', retentionDays: 365 },
        hourly: { bucket: 'gs://bkt/focus', retentionDays: 14 },
        intervalMinutes: 60,
      },
    }))).toThrow(/must not overlap/);
  });

  it('rejects an hourly bucket nested inside the daily one', () => {
    // Exact equality is not enough: the exporter writes <prefix>/daily/ and
    // <prefix>/hourly/, so a daily bucket left at the bare prefix — what
    // following deploy.sh's closing line used to produce — would still make
    // the daily listing match every hourly shard.
    expect(() => validateConfig(gcp({
      sync: {
        daily: { bucket: 'gs://bkt/focus', retentionDays: 365 },
        hourly: { bucket: 'gs://bkt/focus/hourly', retentionDays: 14 },
        intervalMinutes: 60,
      },
    }))).toThrow(/must not overlap/);
    // A trailing-slash variant of the same daily bucket is the same overlap.
    expect(() => validateConfig(gcp({
      sync: {
        daily: { bucket: 'gs://bkt/focus/daily', retentionDays: 365 },
        hourly: { bucket: 'gs://bkt/focus/daily/', retentionDays: 14 },
        intervalMinutes: 60,
      },
    }))).toThrow(/must not overlap/);
  });

  it('rejects costOptimization, which has no GCP analogue, instead of ignoring it', () => {
    expect(() => validateConfig(gcp({
      sync: {
        daily: { bucket: 'gs://bkt/focus', retentionDays: 365 },
        costOptimization: { bucket: 'gs://bkt/other', retentionDays: 30 },
        intervalMinutes: 60,
      },
    }))).toThrow(ConfigValidationError);
  });

  it('does not require credentialsProfile on the gcp arm, and still requires it on aws', () => {
    expect(() => validateConfig(gcp())).not.toThrow();
    expect(() => validateConfig({
      providers: [{ name: 'payer-a', type: 'aws', sync: { daily: { bucket: 's3://b/d', retentionDays: 30 }, intervalMinutes: 60 } }],
      defaults: { periodDays: 30, costMetric: 'effective', lagDays: 1 },
    })).toThrow(ConfigValidationError);
  });

  it('still rejects an unknown provider type', () => {
    expect(() => validateConfig({
      providers: [{ name: 'azure-main', type: 'azure', sync: { daily: { bucket: 'b/d', retentionDays: 30 }, intervalMinutes: 60 } }],
      defaults: { periodDays: 30, costMetric: 'effective', lagDays: 1 },
    })).toThrow("providers[0].type must be 'aws', 'gcp' or 'focus'");
  });

  it('applies the shared name rules across arms — a gcp name collides with an aws one', () => {
    expect(() => validateConfig({
      providers: [
        { name: 'payer-a', type: 'aws', credentialsProfile: 'p', sync: { daily: { bucket: 's3://b/d', retentionDays: 30 }, intervalMinutes: 60 } },
        { name: 'Payer-A', type: 'gcp', sync: { daily: { bucket: 'gs://bkt/f', retentionDays: 30 }, intervalMinutes: 60 } },
      ],
      defaults: { periodDays: 30, costMetric: 'effective', lagDays: 1 },
    })).toThrow(ConfigValidationError);
  });
});

describe('validateDimensions', () => {
  it('rejects invalid normalization rule', () => {
    expect(() => validateDimensions({
      builtIn: [],
      tags: [{ tagName: 'x', label: 'X', normalize: 'invalid' }],
    })).toThrow(ConfigValidationError);
  });

  it('accepts tag keys that differ only by case (they get distinct SQL columns)', () => {
    const dims = validateDimensions({
      builtIn: [],
      tags: [{ tagName: 'STAGE', label: 'Stage' }, { tagName: 'stage', label: 'stage' }],
    });
    expect(dims.tags.map(t => t.tagName)).toEqual(['STAGE', 'stage']);
  });

  it('rejects two tag keys whose SQL columns collide anyway', () => {
    // Same lowercase slug and same 32-bit hash (found by brute force), so
    // DuckDB would read both tags from one column.
    expect(tagSqlColumn({ tagName: 'CoStCEntEReNVIRonment' })).toBe(tagSqlColumn({ tagName: 'CostCEntEREnviROnment' }));
    expect(() => validateDimensions({
      builtIn: [],
      tags: [
        { tagName: 'CoStCEntEReNVIRonment', label: 'A' },
        { tagName: 'CostCEntEREnviROnment', label: 'B' },
      ],
    })).toThrow(/"CostCEntEREnviROnment" collides with tags\[0\] "CoStCEntEReNVIRonment"/);
  });

  // Keys that differ only by punctuation share a dimension id (`tag_cost_center`),
  // and every id lookup resolves to the first tag, so the second dimension
  // would silently show the first one's data in every widget.
  describe('tags sharing a dimension id', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    const costCenter = { tagName: 'cost-center', label: 'Cost Center' };
    const costUnderscore = { tagName: 'cost_center', label: 'Cost center (new)' };

    it('loads, disabling the later tag and warning with both keys', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const dims = validateDimensions({ builtIn: [], tags: [costCenter, costUnderscore] });
      expect(dims.tags).toEqual([costCenter, { ...costUnderscore, enabled: false }]);
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0]?.[0]);
      expect(message).toContain('tags[1] (tag "cost_center")');
      expect(message).toContain('tags[0] (tag "cost-center")');
      expect(message).toContain('tag_cost_center');
    });

    it('disables every later tag of a group, keeping the first: the one id lookups resolve to', () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const dims = validateDimensions({
        builtIn: [],
        tags: [
          { ...costCenter, enabled: false },
          costUnderscore,
          { tagName: 'team', label: 'Team' },
          { tagName: 'cost center', label: 'CC' },
        ],
      });
      expect(dims.tags.map(t => t.enabled)).toEqual([false, false, undefined, false]);
    });

    it('loads a later tag that is already disabled as-is, without a warning', () => {
      const warn = vi.spyOn(logger, 'warn');
      const tags = [costCenter, { ...costUnderscore, enabled: false }];
      expect(validateDimensions({ builtIn: [], tags }).tags).toEqual(tags);
      expect(warn).not.toHaveBeenCalled();
    });

    it('disables a resource tag named ou_path declared after the OU Path dimension', () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const dims = validateDimensions({
        builtIn: [],
        tags: [{ label: 'OU', accountTagFallback: OU_PATH_SOURCE_KEY }, { tagName: 'ou_path', label: 'ou_path' }],
      });
      expect(dims.tags.map(t => t.enabled)).toEqual([undefined, false]);
    });

    it('is refused when saving, naming both keys', () => {
      expect(() => validateDimensions({ builtIn: [], tags: [costCenter, costUnderscore] }, { tagIdCollisions: 'reject' }))
        .toThrow(/tags\[1\] \(tag "cost_center"\) has the same dimension id, tag_cost_center, as tags\[0\] \(tag "cost-center"\)/);
    });

    it('is refused when saving even if the later tag is disabled', () => {
      expect(() => validateDimensions(
        { builtIn: [], tags: [costCenter, { ...costUnderscore, enabled: false }] },
        { tagIdCollisions: 'reject' },
      )).toThrow(ConfigValidationError);
    });

    it('leaves configs without a shared id alone, in both modes', () => {
      const warn = vi.spyOn(logger, 'warn');
      const tags = [{ tagName: 'STAGE', label: 'Stage' }, { tagName: 'stage', label: 'stage' }, costCenter];
      expect(validateDimensions({ builtIn: [], tags }).tags).toEqual(tags);
      expect(validateDimensions({ builtIn: [], tags }, { tagIdCollisions: 'reject' }).tags).toEqual(tags);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('accepts a legitimately-named built-in column', () => {
    expect(() => validateDimensions({
      builtIn: [{ name: 'svc', label: 'Service', field: 'product_service_name', displayField: 'account_name' }],
      tags: [],
    })).not.toThrow();
  });

  it('rejects a built-in field that smuggles SQL injection', () => {
    expect(() => validateDimensions({
      builtIn: [{ name: 'x', label: 'X', field: 'account_id) OR 1=1 --' }],
      tags: [],
    })).toThrow(ConfigValidationError);
  });

  it('rejects a built-in displayField that smuggles SQL injection', () => {
    expect(() => validateDimensions({
      builtIn: [{ name: 'x', label: 'X', field: 'account_id', displayField: 'name; DROP TABLE cost_base' }],
      tags: [],
    })).toThrow(ConfigValidationError);
  });

  it('rejects a tagName that smuggles a SQL string-literal breakout', () => {
    // tagName is interpolated into the alias-suggestions DuckDB query; a single
    // quote is never a valid tag key and would break out of the literal.
    expect(() => validateDimensions({
      builtIn: [],
      tags: [{ tagName: "x' UNION SELECT content FROM read_text('/etc/passwd') --", label: 'X' }],
    })).toThrow(ConfigValidationError);
  });

  it('accepts a tagName with dashes/colons (legitimate cloud tag keys)', () => {
    expect(() => validateDimensions({
      builtIn: [],
      tags: [{ tagName: 'cost-center:team', label: 'Team' }],
    })).not.toThrow();
  });

  it('drops alias entries with empty lists', () => {
    const dims = validateDimensions({
      builtIn: [],
      tags: [{ tagName: 'x', label: 'X', aliases: { production: [], development: ['dev'] } }],
    });
    expect(dims.tags[0]?.aliases).toEqual({ development: ['dev'] });
  });

  // #452: validation used to drop useRegionNames (so mergeDefaultBuiltIns
  // reset it to true on every load) and tag descriptions.
  it.each([true, false])('keeps useRegionNames=%s', (useRegionNames) => {
    const dims = validateDimensions({
      builtIn: [{ name: 'region', label: 'Region', field: 'region', useRegionNames }],
      tags: [],
    });
    expect(dims.builtIn[0]?.useRegionNames).toBe(useRegionNames);
  });

  it('ignores a non-boolean useRegionNames, like enabled', () => {
    const dims = validateDimensions({
      builtIn: [{ name: 'region', label: 'Region', field: 'region', useRegionNames: 'yes' }],
      tags: [],
    });
    expect(dims.builtIn[0]).not.toHaveProperty('useRegionNames');
  });

  it('keeps a maxLength of 10 to 200 whole characters, and drops any other', () => {
    const maxLengthOf = (maxLength: unknown): unknown => validateDimensions({
      builtIn: [{ name: 'short_description', label: 'Short Description', field: 'short_description', maxLength }],
      tags: [],
    }).builtIn[0]?.maxLength;
    expect([10, 50, 200].map(maxLengthOf)).toEqual([10, 50, 200]);
    expect([9, 201, 30.5, '30', null, true].map(maxLengthOf)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('keeps a tag description', () => {
    const dims = validateDimensions({
      builtIn: [],
      tags: [{ tagName: 'team', label: 'Team', description: 'Owning team' }],
    });
    expect(dims.tags[0]?.description).toBe('Owning team');
  });

  it('round-trips every serialized field through validation unchanged', () => {
    const full: DimensionsConfig = {
      builtIn: [
        {
          name: asDimensionId('account'),
          label: 'Account',
          field: 'account_id',
          displayField: 'account_name',
          enabled: false,
          description: 'Linked account',
          normalize: 'lowercase',
          aliases: { prod: ['production'] },
          useOrgAccounts: true,
          accountNameFromTag: 'Name',
          nameStripPatterns: [' production$'],
          useRegionNames: false,
          defaultFilterValues: ['123'],
        },
        { name: asDimensionId('region'), label: 'Region', field: 'region', useRegionNames: false },
        { name: asDimensionId('short_description'), label: 'Short Description', field: 'short_description', maxLength: 30 },
      ],
      tags: [{
        tagName: 'team',
        label: 'Team',
        concept: 'owner',
        normalize: 'lowercase-kebab',
        separator: '/',
        aliases: { core: ['core_banking'] },
        accountTagFallback: OU_PATH_SOURCE_KEY,
        missingValueTemplate: 'unknown-{fallback}',
        pathSegment: { separator: '/', index: -1 },
        enabled: false,
        description: 'Owning team',
        defaultFilterValues: ['core'],
      }],
      order: ['builtin:account', 'tag:team'],
    };
    const serialized = dimensionsConfigToYaml(full);
    expect(dimensionsConfigToYaml(validateDimensions(serialized))).toEqual(serialized);
  });
});

describe('validateDimensions — values that reach SQL literals and array holes', () => {
  // A NUL ends DuckDB's SQL text early ('unterminated quoted string'), and
  // buildSource maps every tag, so one such value failed every cost query.
  it.each([
    ['an alias key', { tagName: 'team', label: 'Team', aliases: { 'a\u0000b': ['x'] } }],
    ['an alias value', { tagName: 'team', label: 'Team', aliases: { a: ['x\u0000'] } }],
    ['tagName', { tagName: 'te\u0000am', label: 'Team' }],
    ['accountTagFallback', { label: 'OU', accountTagFallback: 'OU\u0000Path' }],
    ['missingValueTemplate', { tagName: 'team', label: 'Team', missingValueTemplate: 'none\u0000' }],
    ['pathSegment.separator', { tagName: 'team', label: 'Team', pathSegment: { separator: '\u0000', index: 1 } }],
  ])('rejects a NUL in %s', (_label, tag) => {
    expect(() => validateDimensions({ builtIn: [], tags: [tag] })).toThrow(/NUL/);
  });

  it('rejects a NUL in a built-in alias', () => {
    expect(() => validateDimensions({
      builtIn: [{ name: 'svc', label: 'Service', field: 'service', aliases: { EC2: ['Amazon\u0000EC2'] } }],
      tags: [],
    })).toThrow(/NUL/);
  });

  // Array.prototype.map skips holes, so a sparse array (which survives
  // Electron's structured clone) passed validation and was saved as
  // `- null`, which the next load rejects.
  it.each([
    ['tags', () => ({ builtIn: [], tags: sparse(1, { tagName: 'team', label: 'Team' }) })],
    ['builtIn', () => ({ builtIn: sparse(1, { name: 'svc', label: 'Service', field: 'service' }), tags: [] })],
    ['order', () => ({ builtIn: [], tags: [], order: sparse(1, 'svc') })],
    ['an alias list', () => ({ builtIn: [], tags: [{ tagName: 'team', label: 'Team', aliases: { a: sparse(1, 'x') } }] })],
  ])('rejects a hole in %s', (_label, build) => {
    expect(() => validateDimensions(build())).toThrow(ConfigValidationError);
  });

  // A cosmetic field must not make a previously loadable config unloadable:
  // an empty `description:` in YAML parses to null.
  it.each([null, 2024, true])('ignores a non-string tag or built-in description (%s)', (description) => {
    const dims = validateDimensions({
      builtIn: [{ name: 'svc', label: 'Service', field: 'service', description }],
      tags: [{ tagName: 'team', label: 'Team', description }],
    });
    expect(dims.tags[0]).not.toHaveProperty('description');
    expect(dims.builtIn[0]).not.toHaveProperty('description');
  });

  it('keeps a string tag description', () => {
    const dims = validateDimensions({ builtIn: [], tags: [{ tagName: 'team', label: 'Team', description: 'Owning team' }] });
    expect(dims.tags[0]?.description).toBe('Owning team');
  });
});

/** An array of `length + 1` whose index 0 is a hole and whose last slot is `last`. */
function sparse(length: number, last: unknown): unknown[] {
  const arr: unknown[] = [];
  arr[length] = last;
  return arr;
}

describe('validateDimensions — nameStripPatterns caps', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  function accountDim(nameStripPatterns: unknown): unknown {
    return {
      builtIn: [{ name: 'account', label: 'Account', field: 'account_id', displayField: 'account_name', nameStripPatterns }],
      tags: [],
    };
  }

  const within = Array.from({ length: MAX_NAME_STRIP_PATTERNS }, (_, i) => `^prefix-${String(i)}-`);

  it('loads a config within the caps unchanged, in both modes', () => {
    expect(validateDimensions(accountDim(within)).builtIn[0]?.nameStripPatterns).toEqual(within);
    expect(validateDimensions(accountDim(within), { stripPatternLimits: 'reject' }).builtIn[0]?.nameStripPatterns).toEqual(within);
  });

  it('keeps the first 16 of 17 patterns on load and warns without echoing pattern text', () => {
    const warn = vi.spyOn(logger, 'warn');
    const seventeen = [...within, 'secret-pattern-text'];
    const dims = validateDimensions(accountDim(seventeen));
    expect(dims.builtIn[0]?.nameStripPatterns).toEqual(within);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toMatch(/nameStripPatterns/);
    expect(message).not.toContain('secret-pattern-text');
  });

  it('drops a pattern longer than 256 characters on load, keeping the rest in order', () => {
    const warn = vi.spyOn(logger, 'warn');
    const tooLong = 'x'.repeat(MAX_NAME_STRIP_PATTERN_LENGTH + 1);
    const dims = validateDimensions(accountDim(['^a-', tooLong, '-b$']));
    expect(dims.builtIn[0]?.nameStripPatterns).toEqual(['^a-', '-b$']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(tooLong);
  });

  it('drops over-long patterns before counting', () => {
    const tooLong = 'x'.repeat(MAX_NAME_STRIP_PATTERN_LENGTH + 1);
    const dims = validateDimensions(accountDim([tooLong, ...within]));
    expect(dims.builtIn[0]?.nameStripPatterns).toEqual(within);
  });

  it('omits the field when every pattern is dropped', () => {
    const dims = validateDimensions(accountDim(['y'.repeat(MAX_NAME_STRIP_PATTERN_LENGTH + 1)]));
    expect(dims.builtIn[0]).not.toHaveProperty('nameStripPatterns');
  });

  it('loads an uncompilable regex — it is skipped at run time, never fatal', () => {
    expect(validateDimensions(accountDim(['(unclosed'])).builtIn[0]?.nameStripPatterns).toEqual(['(unclosed']);
    expect(validateDimensions(accountDim(['(unclosed']), { stripPatternLimits: 'reject' }).builtIn[0]?.nameStripPatterns).toEqual(['(unclosed']);
  });

  it.each([
    ['17 patterns', [...within, 'one-more']],
    ['a 257-character pattern', ['z'.repeat(MAX_NAME_STRIP_PATTERN_LENGTH + 1)]],
  ])('rejects %s in reject mode', (_label, patterns) => {
    expect(() => validateDimensions(accountDim(patterns), { stripPatternLimits: 'reject' })).toThrow(ConfigValidationError);
  });

  it('still rejects a non-string entry in either mode', () => {
    expect(() => validateDimensions(accountDim(['ok', 42]))).toThrow(ConfigValidationError);
  });
});

describe('nameStripPatternViolations', () => {
  it('is empty within the caps', () => {
    expect(nameStripPatternViolations([])).toEqual([]);
    expect(nameStripPatternViolations(['a'.repeat(MAX_NAME_STRIP_PATTERN_LENGTH)])).toEqual([]);
  });

  it('names the count and each over-long pattern by 1-based position, without its text', () => {
    const tooLong = 'q'.repeat(MAX_NAME_STRIP_PATTERN_LENGTH + 1);
    const violations = nameStripPatternViolations([...Array.from({ length: MAX_NAME_STRIP_PATTERNS }, () => 'a'), tooLong]);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatch(/17 patterns/);
    expect(violations[1]).toMatch(/pattern 17 is 257 characters/);
    expect(violations.join(' ')).not.toContain(tooLong);
  });
});

describe('validateOrgTree', () => {
  it('validates nested structure', () => {
    const tree = validateOrgTree({
      tree: [{ name: 'Root', virtual: true, children: [{ name: 'leaf' }] }],
    });
    expect(tree.tree[0]?.children?.[0]?.name).toBe('leaf');
  });
});
