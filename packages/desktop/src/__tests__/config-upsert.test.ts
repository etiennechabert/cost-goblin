import { describe, it, expect } from 'vitest';
import { ProviderNameError } from '@costgoblin/core';
import { validateConfig } from '@costgoblin/core';
import { upsertWizardProvider, swapProviderCredentialsProfile } from '../main/config-upsert.js';

function providerA(): Record<string, unknown> {
  return {
    name: 'aws-main',
    type: 'aws',
    credentialsProfile: 'main-profile',
    sync: {
      daily: { bucket: 's3://bucket-a/daily/', retentionDays: 90 },
      hourly: { bucket: 's3://bucket-a/hourly/', retentionDays: 14 },
      intervalMinutes: 30,
    },
  };
}

function providerB(): Record<string, unknown> {
  return {
    name: 'aws-payer-b',
    type: 'aws',
    credentialsProfile: 'payer-b',
    sync: { daily: { bucket: 's3://bucket-b/daily/', retentionDays: 365 }, intervalMinutes: 60 },
  };
}

function providerGcp(): Record<string, unknown> {
  return {
    name: 'gcp-main',
    type: 'gcp',
    sync: { daily: { bucket: 'gs://billing-export/focus/', retentionDays: 365 }, intervalMinutes: 60 },
  };
}

function providers(config: Record<string, unknown>): unknown[] {
  const value = config['providers'];
  if (!Array.isArray(value)) throw new Error('expected providers array');
  return value;
}

describe('upsertWizardProvider', () => {
  it('adds the first provider to a config that lists none', () => {
    const result = upsertWizardProvider({ providers: [] }, {
      providerName: 'aws-payer-b',
      profile: 'payer-b',
      dailyBucket: 's3://bucket-b/daily/',
    });
    expect(providers(result)).toEqual([{
      name: 'aws-payer-b',
      type: 'aws',
      credentialsProfile: 'payer-b',
      sync: { intervalMinutes: 60, daily: { bucket: 's3://bucket-b/daily/', retentionDays: 365 } },
    }]);
  });

  it('refuses a second source: a workspace holds one', () => {
    const wizard = { providerName: 'aws-payer-b', profile: 'payer-b', dailyBucket: 's3://bucket-b/daily/' };
    expect(() => upsertWizardProvider({ providers: [providerA()] }, wizard))
      .toThrow('This workspace already reads "aws-main". Each workspace holds one billing source: create a new workspace for "aws-payer-b" instead.');
    expect(() => upsertWizardProvider({ providers: [providerA(), providerGcp()] }, wizard)).toThrow('already reads "aws-main", "gcp-main"');
    expect(() => upsertWizardProvider({ providers: ['odd'] }, wizard)).toThrow('already reads a billing source');
  });

  it('replaces a matching provider in place, preserving its position and the other entries', () => {
    const a = providerA();
    const b = providerB();
    const c = { name: 'aws-payer-c', type: 'aws', credentialsProfile: 'payer-c', sync: { daily: { bucket: 's3://bucket-c/daily/', retentionDays: 365 }, intervalMinutes: 60 } };
    const result = upsertWizardProvider({ providers: [a, b, c] }, {
      providerName: 'aws-payer-b',
      profile: 'payer-b-readonly',
      dailyBucket: 's3://bucket-b2/daily/',
      retentionDays: 30,
    });
    const list = providers(result);
    expect(list).toHaveLength(3);
    expect(list[0]).toBe(a);
    expect(list[2]).toBe(c);
    expect(list[1]).toEqual({
      name: 'aws-payer-b',
      type: 'aws',
      credentialsProfile: 'payer-b-readonly',
      sync: { intervalMinutes: 60, daily: { bucket: 's3://bucket-b2/daily/', retentionDays: 30 } },
    });
  });

  it('merges the TARGETED provider existing sync sub-fields, not those of providers[0]', () => {
    const a = providerA(); // has an hourly sync block
    const b = providerB(); // daily only
    const result = upsertWizardProvider({ providers: [a, b] }, {
      providerName: 'aws-payer-b',
      profile: 'payer-b',
      dailyBucket: 's3://bucket-b/daily/',
    });
    const list = providers(result);
    const rewritten = list[1];
    expect(rewritten).toEqual({
      name: 'aws-payer-b',
      type: 'aws',
      credentialsProfile: 'payer-b',
      // no `hourly` leaked from provider A
      sync: { intervalMinutes: 60, daily: { bucket: 's3://bucket-b/daily/', retentionDays: 365 } },
    });
  });

  it('keeps existing sync sub-fields the wizard run did not mention (hourly/costOptimization) and preserves the daily retention', () => {
    const a = providerA(); // daily retentionDays 90, hourly retentionDays 14
    const result = upsertWizardProvider({ providers: [a] }, {
      providerName: 'aws-main',
      profile: 'main-profile-2',
      dailyBucket: 's3://bucket-a2/daily/',
    });
    const list = providers(result);
    expect(list[0]).toEqual({
      name: 'aws-main',
      type: 'aws',
      credentialsProfile: 'main-profile-2',
      sync: {
        hourly: { bucket: 's3://bucket-a/hourly/', retentionDays: 14 },
        intervalMinutes: 60,
        // Bucket changed but no retention was re-picked → the existing 90 is
        // preserved, not reset to the default. (Was 365 before the fix.)
        daily: { bucket: 's3://bucket-a2/daily/', retentionDays: 90 },
      },
    });
  });

  it('writes hourly and costOptimization blocks when the wizard provides those buckets', () => {
    const result = upsertWizardProvider({}, {
      providerName: 'aws-main',
      profile: 'default',
      dailyBucket: 's3://b/daily/',
      hourlyBucket: 's3://b/hourly/',
      costOptBucket: 's3://b/co/',
    });
    expect(providers(result)[0]).toEqual({
      name: 'aws-main',
      type: 'aws',
      credentialsProfile: 'default',
      sync: {
        intervalMinutes: 60,
        // Tier defaults come from the shared DEFAULT_RETENTION_DAYS
        // (daily 365, hourly 30, cost-opt 90) when the wizard picks none.
        daily: { bucket: 's3://b/daily/', retentionDays: 365 },
        hourly: { bucket: 's3://b/hourly/', retentionDays: 30 },
        costOptimization: { bucket: 's3://b/co/', retentionDays: 90 },
      },
    });
  });

  it('honours the wizard-picked cost-opt retention instead of hardcoding a default', () => {
    // Cost-opt-only run (per-tier Configure on an existing provider): no
    // daily/hourly in the payload, and the picker value arrives as
    // costOptRetentionDays (was silently discarded before).
    const result = upsertWizardProvider({ providers: [providerA()] }, {
      providerName: 'aws-main',
      profile: 'default',
      dailyBucket: '',
      costOptBucket: 's3://b/co/',
      costOptRetentionDays: 180,
    });
    expect(providers(result)[0]).toMatchObject({
      sync: { costOptimization: { bucket: 's3://b/co/', retentionDays: 180 } },
    });
  });

  it('honours the wizard-picked hourly retention instead of hardcoding 30', () => {
    // Hourly-only run (per-tier Configure on an existing provider): no daily
    // bucket in the payload, and the Confirm-step picker value arrives as
    // hourlyRetentionDays. It used to be discarded (hourly forced to 30), so
    // the retention picker shown for the hourly tier was a lie.
    const result = upsertWizardProvider({ providers: [providerA()] }, {
      providerName: 'aws-main',
      profile: 'default',
      dailyBucket: '',
      hourlyBucket: 's3://b/hourly/',
      hourlyRetentionDays: 90,
    });
    expect(providers(result)[0]).toEqual({
      name: 'aws-main',
      type: 'aws',
      credentialsProfile: 'default',
      sync: {
        intervalMinutes: 60,
        daily: { bucket: 's3://bucket-a/daily/', retentionDays: 90 },
        hourly: { bucket: 's3://b/hourly/', retentionDays: 90 },
      },
    });
  });

  it('preserves an existing hourly retention when re-configuring the bucket without re-picking it', () => {
    // Provider A's hourly retention is 14. Re-running the wizard to change the
    // hourly bucket (no hourlyRetentionDays) must keep 14, not reset it to 30.
    const a = providerA();
    const result = upsertWizardProvider({ providers: [a] }, {
      providerName: 'aws-main',
      profile: 'main-profile',
      dailyBucket: 's3://bucket-a/daily/',
      hourlyBucket: 's3://bucket-a/hourly-v2/',
    });
    expect(providers(result)[0]).toMatchObject({
      sync: { hourly: { bucket: 's3://bucket-a/hourly-v2/', retentionDays: 14 } },
    });
  });

  it('preserves unknown top-level YAML keys and an existing defaults block', () => {
    const defaults = { periodDays: 7, costMetric: 'AmortizedCost', lagDays: 1 };
    const result = upsertWizardProvider(
      { providers: [providerA()], defaults, customKey: { nested: true } },
      { providerName: 'aws-main', profile: 'p', dailyBucket: 's3://b/daily/' },
    );
    expect(result['customKey']).toEqual({ nested: true });
    expect(result['defaults']).toBe(defaults);
  });

  it('adds the standard defaults block when none exists', () => {
    const result = upsertWizardProvider({}, { providerName: 'aws-main', profile: 'p', dailyBucket: 's3://b/' });
    expect(result['defaults']).toEqual({ periodDays: 30, costMetric: 'effective', lagDays: 2 });
  });

  it('drops a legacy nested credentials key when rewriting the targeted provider', () => {
    const legacy = {
      name: 'aws-main',
      type: 'aws',
      credentials: { profile: 'old-profile' },
      sync: { daily: { bucket: 's3://old/', retentionDays: 365 }, intervalMinutes: 60 },
    };
    const result = upsertWizardProvider({ providers: [legacy] }, {
      providerName: 'aws-main',
      profile: 'new-profile',
      dailyBucket: 's3://new/',
    });
    const entry = providers(result)[0];
    expect(entry).toEqual({
      name: 'aws-main',
      type: 'aws',
      credentialsProfile: 'new-profile',
      sync: { intervalMinutes: 60, daily: { bucket: 's3://new/', retentionDays: 365 } },
    });
  });

  it('refuses to rewrite a gcp provider as aws when the wizard payload carries no type', () => {
    // The wizard has never sent a `type`, so `type` defaults to 'aws'. Without
    // this guard an upsert matching a gcp entry by name silently replaced it
    // with {type:'aws', credentialsProfile:…, sync.daily.bucket:'s3://…'} —
    // the GCP source vanished rather than the write failing.
    const gcpEntry = {
      name: 'gcp-main',
      type: 'gcp',
      sync: { daily: { bucket: 'gs://cost-goblin/focus/', retentionDays: 365 }, intervalMinutes: 60 },
    };
    expect(() => upsertWizardProvider({ providers: [gcpEntry] }, {
      providerName: 'gcp-main', profile: 'default', dailyBucket: 's3://some-bucket/daily/',
    })).toThrow(/GCP provider/);

    // An explicit gcp payload still targets it.
    expect(() => upsertWizardProvider({ providers: [gcpEntry] }, {
      providerName: 'gcp-main', type: 'gcp', profile: '', dailyBucket: 'gs://other/focus/',
    })).not.toThrow();
  });

  it('rejects invalid provider names with a friendly ProviderNameError', () => {
    const wizard = { profile: 'p', dailyBucket: 's3://b/' };
    expect(() => upsertWizardProvider({}, { ...wizard, providerName: '' })).toThrow(ProviderNameError);
    expect(() => upsertWizardProvider({}, { ...wizard, providerName: 'a/b' })).toThrow(ProviderNameError);
    expect(() => upsertWizardProvider({}, { ...wizard, providerName: 'raw' })).toThrow(/reserved/);
    expect(() => upsertWizardProvider({}, { ...wizard, providerName: '-lead' }))
      .toThrow('Provider names must start with a letter or number and may only contain letters, numbers, hyphens, and underscores.');
  });
});

describe('swapProviderCredentialsProfile', () => {
  it('defaults to the first provider and leaves the others untouched', () => {
    const a = providerA();
    const b = providerB();
    const result = swapProviderCredentialsProfile({ providers: [a, b], defaults: { periodDays: 30 } }, 'swapped');
    const list = providers(result);
    expect(list[0]).toEqual({ ...providerA(), credentialsProfile: 'swapped' });
    expect(list[1]).toBe(b);
    expect(result['defaults']).toEqual({ periodDays: 30 });
  });

  it('targets a provider by exact name, preserving positions', () => {
    const a = providerA();
    const b = providerB();
    const result = swapProviderCredentialsProfile({ providers: [a, b] }, 'swapped', 'aws-payer-b');
    const list = providers(result);
    expect(list[0]).toBe(a);
    expect(list[1]).toEqual({ ...providerB(), credentialsProfile: 'swapped' });
  });

  it('drops the legacy credentials key on the targeted entry only', () => {
    const legacyA = { name: 'aws-main', type: 'aws', credentials: { profile: 'old-a' }, sync: {} };
    const legacyB = { name: 'aws-payer-b', type: 'aws', credentials: { profile: 'old-b' }, sync: {} };
    const result = swapProviderCredentialsProfile({ providers: [legacyA, legacyB] }, 'new-b', 'aws-payer-b');
    const list = providers(result);
    expect(list[0]).toBe(legacyA); // untouched, keeps its legacy key
    expect(list[1]).toEqual({ name: 'aws-payer-b', type: 'aws', sync: {}, credentialsProfile: 'new-b' });
  });

  it('throws Unknown provider for a name that is not configured', () => {
    expect(() => swapProviderCredentialsProfile({ providers: [providerA()] }, 'p', 'nope'))
      .toThrow('Unknown provider "nope"');
  });

  it('throws when no providers are configured', () => {
    expect(() => swapProviderCredentialsProfile({}, 'p')).toThrow('No providers configured');
    expect(() => swapProviderCredentialsProfile({ providers: [] }, 'p')).toThrow('No providers configured');
  });

  it('throws when the targeted entry is not an object', () => {
    expect(() => swapProviderCredentialsProfile({ providers: ['bogus'] }, 'p')).toThrow('Provider entry is not an object');
  });

  it('refuses to stamp an AWS profile onto a gcp provider', () => {
    expect(() => swapProviderCredentialsProfile({ providers: [providerGcp()] }, 'p', 'gcp-main'))
      .toThrow(/GCP provider/);
    // Also when it is the implicit first-provider target.
    expect(() => swapProviderCredentialsProfile({ providers: [providerGcp()] }, 'p'))
      .toThrow(/GCP provider/);
  });
});

describe('upsertWizardProvider — gcp arm', () => {
  it('writes a gcp entry with no credentialsProfile, carrying both real tiers', () => {
    const result = upsertWizardProvider({}, {
      providerName: 'gcp-main',
      type: 'gcp',
      profile: '',
      dailyBucket: 'gs://billing-export/focus/daily/',
      retentionDays: 365,
      hourlyBucket: 'gs://billing-export/focus/hourly/',
      // Supplied by the shared wizard payload but meaningless for GCP, which
      // has no Cost Optimization Hub analogue — it must not reach the file.
      costOptBucket: 'gs://billing-export/cost-opt/',
    });
    expect(providers(result)[0]).toEqual({
      name: 'gcp-main',
      type: 'gcp',
      sync: {
        intervalMinutes: 60,
        daily: { bucket: 'gs://billing-export/focus/daily/', retentionDays: 365 },
        hourly: { bucket: 'gs://billing-export/focus/hourly/', retentionDays: 30 },
      },
    });
  });

  it('omits hourly for a gcp entry when the wizard did not supply one', () => {
    const result = upsertWizardProvider({}, {
      providerName: 'gcp-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://billing-export/focus/',
    });
    expect(providers(result)[0]).toEqual({
      name: 'gcp-main',
      type: 'gcp',
      sync: { intervalMinutes: 60, daily: { bucket: 'gs://billing-export/focus/', retentionDays: 365 } },
    });
  });

  it('keeps an explicit key file and omits it when blank', () => {
    const withKey = upsertWizardProvider({}, {
      providerName: 'gcp-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://acme-focus-export/focus/daily/', keyFile: '/home/me/sa.json',
    });
    expect(providers(withKey)[0]).toMatchObject({ keyFile: '/home/me/sa.json' });

    const blank = upsertWizardProvider({}, {
      providerName: 'gcp-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://acme-focus-export/focus/daily/', keyFile: '',
    });
    const entry = providers(blank)[0];
    expect(entry).not.toHaveProperty('keyFile');
  });

  it('writes the reader the wizard browsed with as impersonateServiceAccount', () => {
    const result = upsertWizardProvider({}, {
      providerName: 'gcp-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://billing-export/focus/daily/', impersonateServiceAccount: 'reader@proj.iam.gserviceaccount.com',
    });
    expect(providers(result)[0]).toMatchObject({ impersonateServiceAccount: 'reader@proj.iam.gserviceaccount.com' });

    const blank = upsertWizardProvider({}, {
      providerName: 'gcp-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://billing-export/focus/daily/', impersonateServiceAccount: '',
    });
    expect(providers(blank)[0]).not.toHaveProperty('impersonateServiceAccount');
  });

  it('lets a re-run name a different reader, and carries the old one when it names none', () => {
    const existing = { providers: [{ name: 'gcp-main', type: 'gcp', impersonateServiceAccount: 'old-reader@proj.iam.gserviceaccount.com', sync: { daily: { bucket: 'gs://billing-export/focus/daily/', retentionDays: 365 } } }] };
    const replaced = upsertWizardProvider(existing, {
      providerName: 'gcp-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://billing-export/focus/daily/', impersonateServiceAccount: 'new-reader@proj.iam.gserviceaccount.com',
    });
    expect(providers(replaced)[0]).toMatchObject({ impersonateServiceAccount: 'new-reader@proj.iam.gserviceaccount.com' });

    const carried = upsertWizardProvider(existing, {
      providerName: 'gcp-main', type: 'gcp', profile: '', dailyBucket: 'gs://billing-export/focus/daily/',
    });
    expect(providers(carried)[0]).toMatchObject({ impersonateServiceAccount: 'old-reader@proj.iam.gserviceaccount.com' });
  });

  it('clears an existing reader when the wizard explicitly names none', () => {
    // The wizard always sends the field for a GCP run ('' = browsed as the
    // ADC login), so the written entry matches the identity it browsed with.
    const existing = { providers: [{ ...providerGcp(), impersonateServiceAccount: 'old-reader@proj.iam.gserviceaccount.com' }] };
    const cleared = upsertWizardProvider(existing, {
      providerName: 'gcp-main', type: 'gcp', profile: '', dailyBucket: 'gs://billing-export/focus/daily/', impersonateServiceAccount: '',
    });
    expect(providers(cleared)[0]).not.toHaveProperty('impersonateServiceAccount');
  });

  it('never combines a newly named reader with a carried key file, which the validator rejects', () => {
    const existing = { providers: [{ name: 'gcp-main', type: 'gcp', keyFile: '/home/me/sa.json', sync: { daily: { bucket: 'gs://billing-export/focus/daily/', retentionDays: 365 } } }] };
    const result = upsertWizardProvider(existing, {
      providerName: 'gcp-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://billing-export/focus/daily/', impersonateServiceAccount: 'reader@proj.iam.gserviceaccount.com',
    });
    const entry = providers(result)[0];
    expect(entry).toMatchObject({ impersonateServiceAccount: 'reader@proj.iam.gserviceaccount.com' });
    expect(entry).not.toHaveProperty('keyFile');
    expect(() => validateConfig(result)).not.toThrow();
  });

  it('refuses to rewrite an aws entry as gcp under the same name', () => {
    // The mirror image of the aws-over-gcp guard above. Before this guard
    // covered both directions, a `type: 'gcp'` payload landing on an existing
    // aws entry replaced it wholesale — dropping `credentialsProfile` and the
    // inherited sync tiers, with the AWS billing source simply gone and no
    // error anywhere.
    expect(() => upsertWizardProvider({ providers: [providerA()] }, {
      providerName: 'aws-main', type: 'gcp', profile: '',
      dailyBucket: 'gs://acme-focus-export/focus/daily/',
    })).toThrow(/is a AWS provider — refusing to rewrite it as GCP/);
  });

  it('still writes an aws entry when type is omitted', () => {
    const result = upsertWizardProvider({}, {
      providerName: 'aws-main', profile: 'main-profile', dailyBucket: 's3://b/daily',
    });
    expect(providers(result)[0]).toMatchObject({ type: 'aws', credentialsProfile: 'main-profile' });
  });
});

/** The wizard's GCP arm produces a payload with no AWS profile and `gs://`
 *  tier paths. These close the loop the UI tests can't: what the wizard sends
 *  must survive `upsertWizardProvider` AND load through the real validator,
 *  or setup "succeeds" and the next launch refuses to start. */
describe('upsertWizardProvider — focus arm', () => {
  const wizard = { providerName: 'azure-main', type: 'focus', profile: '', dailyBucket: '/Users/me/exports/azure' } as const;

  it('writes a focus entry whose one tier is the folder, with no credential field', () => {
    expect(providers(upsertWizardProvider({}, { ...wizard, retentionDays: 180 }))[0]).toEqual({
      name: 'azure-main',
      type: 'focus',
      sync: { daily: { bucket: '/Users/me/exports/azure', retentionDays: 180 }, intervalMinutes: 60 },
    });
  });

  it('changes the folder of an existing entry and keeps its window and interval', () => {
    const existing = {
      providers: [
        { name: 'aws-main', type: 'aws', credentialsProfile: 'p', sync: { daily: { bucket: 's3://b/daily', retentionDays: 365 }, intervalMinutes: 60 } },
        { name: 'azure-main', type: 'focus', sync: { daily: { bucket: '/old/folder', retentionDays: 90 }, intervalMinutes: 15 } },
      ],
    };
    const result = upsertWizardProvider(existing, wizard);
    expect(providers(result)).toHaveLength(2);
    expect(providers(result)[1]).toEqual({
      name: 'azure-main',
      type: 'focus',
      sync: { daily: { bucket: '/Users/me/exports/azure', retentionDays: 90 }, intervalMinutes: 15 },
    });
  });

  it('refuses to land on a provider of another type, in either direction', () => {
    const aws = { providers: [{ name: 'azure-main', type: 'aws', credentialsProfile: 'p', sync: { daily: { bucket: 's3://b/daily', retentionDays: 365 }, intervalMinutes: 60 } }] };
    expect(() => upsertWizardProvider(aws, wizard))
      .toThrow('Provider "azure-main" is a AWS provider — refusing to rewrite it as FOCUS.');
    const focus = { providers: [{ name: 'azure-main', type: 'focus', sync: { daily: { bucket: '/old/folder', retentionDays: 90 }, intervalMinutes: 60 } }] };
    expect(() => upsertWizardProvider(focus, { providerName: 'azure-main', profile: 'default', dailyBucket: 's3://b/daily' }))
      .toThrow('Provider "azure-main" is a FOCUS provider — refusing to rewrite it as AWS.');
  });

  it('refuses a folder the loader would, before anything is written', () => {
    expect(() => upsertWizardProvider({}, { ...wizard, dailyBucket: 'exports/azure' }))
      .toThrow("Setup would write a costgoblin.yaml the app can't load: sync.daily.bucket of a 'focus' provider must be an absolute path");
  });
});

describe('setup wizard GCP payload round-trips through the config validator', () => {
  /** Exactly what `ConfirmStep` sends for a GCP run: empty profile (ADC), a
   *  browsed daily path, and no costOptBucket. */
  function gcpWizardPayload(overrides: Record<string, unknown> = {}) {
    return {
      providerName: 'gcp-main',
      type: 'gcp' as const,
      profile: '',
      dailyBucket: 'gs://acme-focus-export/focus/daily/',
      retentionDays: 365,
      ...overrides,
    };
  }

  it('writes a loadable single-tier gcp provider', () => {
    const written = upsertWizardProvider({}, gcpWizardPayload());
    const config = validateConfig(written);
    const provider = config.providers[0];
    expect(provider?.type).toBe('gcp');
    expect(String(provider?.sync.daily.bucket)).toBe('gs://acme-focus-export/focus/daily/');
  });

  it('omits credentialsProfile entirely rather than writing the empty string', () => {
    // Absent means Application Default Credentials — the documented default.
    // An empty `credentialsProfile` key would be a different thing entirely.
    const written = upsertWizardProvider({}, gcpWizardPayload());
    const entry = providers(written)[0];
    expect(entry).not.toHaveProperty('credentialsProfile');
    expect(entry).not.toHaveProperty('profile');
  });

  it('writes a loadable two-tier gcp provider from the sibling tier folders', () => {
    const written = upsertWizardProvider({}, gcpWizardPayload({
      hourlyBucket: 'gs://acme-focus-export/focus/hourly/',
    }));
    const config = validateConfig(written);
    expect(String(config.providers[0]?.sync.hourly?.bucket)).toBe('gs://acme-focus-export/focus/hourly/');
  });

  it('refuses to write tiers that overlap, since the loader would refuse to open them', () => {
    // The wizard enforces `gcsTiersOverlap` up front too; this is the writer's
    // backstop, which runs the loader's own validation before returning.
    expect(() => upsertWizardProvider({}, gcpWizardPayload({
      hourlyBucket: 'gs://acme-focus-export/focus/daily/',
    }))).toThrow(/can't load: .*must not overlap/);
  });

  it('keeps the hourly tier a gcp re-run did not mention, as the aws arm does', () => {
    // Hourly is optional in the GCP wizard: daily goes straight to Confirm.
    // The gcp arm used to rebuild sync from scratch, so that run deleted the
    // configured hourly tier along with its retention.
    const existing = {
      providers: [{
        name: 'gcp-main',
        type: 'gcp',
        sync: {
          daily: { bucket: 'gs://acme-focus-export/focus/daily/', retentionDays: 365 },
          hourly: { bucket: 'gs://acme-focus-export/focus/hourly/', retentionDays: 14 },
          intervalMinutes: 60,
        },
      }],
    };
    const written = upsertWizardProvider(existing, gcpWizardPayload({ retentionDays: 730 }));
    expect(validateConfig(written).providers[0]?.sync).toMatchObject({
      daily: { retentionDays: 730 },
      hourly: { bucket: 'gs://acme-focus-export/focus/hourly/', retentionDays: 14 },
    });
  });

  it('never carries a stale costOptimization block onto a gcp entry', () => {
    // validateGcpSync rejects the key, so inheriting it would make the whole
    // config unloadable.
    const existing = {
      providers: [{
        name: 'gcp-main',
        type: 'gcp',
        sync: {
          daily: { bucket: 'gs://acme-focus-export/focus/daily/', retentionDays: 365 },
          costOptimization: { bucket: 'gs://acme-focus-export/focus/co/', retentionDays: 90 },
          intervalMinutes: 60,
        },
      }],
    };
    const written = upsertWizardProvider(existing, gcpWizardPayload());
    expect(providers(written)[0]).not.toHaveProperty(['sync', 'costOptimization']);
  });

  it('refuses to add a gcp provider beside an existing aws one', () => {
    expect(() => upsertWizardProvider({ providers: [providerA()] }, gcpWizardPayload())).toThrow('already reads "aws-main"');
  });
});

describe('swapProviderCredentialsProfile on unnamed or malformed entries', () => {
  const awsPayer = { name: 'aws-payer', type: 'aws', credentialsProfile: 'payer', sync: { daily: { bucket: 's3://b/daily/', retentionDays: 365 } } };

  it('names a nameless GCP first provider as "" when refusing to give it an AWS profile', () => {
    expect(() => swapProviderCredentialsProfile({ providers: [{ type: 'gcp' }] }, 'billing'))
      .toThrow('Provider "" is a GCP provider');
  });

  it('finds the named provider past malformed entries', () => {
    const result = swapProviderCredentialsProfile({ providers: ['junk', { name: 7 }, awsPayer] }, 'billing-v2', 'aws-payer');

    expect(result['providers']).toEqual(['junk', { name: 7 }, { ...awsPayer, credentialsProfile: 'billing-v2' }]);
  });
});
