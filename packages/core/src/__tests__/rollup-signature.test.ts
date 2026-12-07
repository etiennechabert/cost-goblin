import { describe, expect, it } from 'vitest';
import { asDimensionId, tagSqlColumn } from '../types/branded.js';
import type { DimensionsConfig } from '../types/config.js';
import type { ExclusionCondition, ExclusionRule } from '../types/cost-scope.js';
import {
  computeShapeSignature,
  computeOrgAccountsDigest,
  enabledGrainColumns,
  ROLLUP_SCHEMA_VERSION,
} from '../rollup/shape-signature.js';
import { validateManifest, computePartitionEtagHash, type RollupManifest } from '../rollup/manifest.js';
import { buildRuleMatchExpr } from '../query/builder.js';
import { validateDimensions } from '../config/validator.js';

function baseDims(): DimensionsConfig {
  return {
    builtIn: [
      { name: asDimensionId('account'), label: 'Account', field: 'account_id' },
      { name: asDimensionId('service'), label: 'Service', field: 'service' },
      { name: asDimensionId('sku_meter'), label: 'SKU Meter', field: 'sku_meter', enabled: false },
      { name: asDimensionId('region'), label: 'Region', field: 'region', enabled: false },
    ],
    tags: [
      { tagName: 'sb_team', label: 'Owner', normalize: 'lowercase-kebab', aliases: { architects: ['architecture'] } },
    ],
  };
}

function rulesOnService(): ExclusionRule[] {
  return [{ id: 'r1', name: 'Tax', enabled: true, builtIn: true, conditions: [{ dimensionId: asDimensionId('service'), values: ['AWSSupport'] }] }];
}

function dimsWithTeamAliases(aliases: Record<string, string[]>): DimensionsConfig {
  return { builtIn: baseDims().builtIn, tags: [{ tagName: 'sb_team', label: 'Owner', normalize: 'lowercase-kebab', aliases }] };
}

const sig = (over: Partial<Parameters<typeof computeShapeSignature>[0]> = {}) =>
  computeShapeSignature({
    providerType: 'aws',
    dimensions: baseDims(),
    costMetric: 'list',
    rules: rulesOnService(),
    orgAccountsDigest: 'orgX',
    ...over,
  });

describe('computeShapeSignature', () => {
  it('is stable for equal input and ignores rule-value order', () => {
    expect(sig()).toBe(sig());
    const twoVals = (values: string[]): ExclusionRule[] => [{ id: 'r1', name: 'r', enabled: true, builtIn: true, conditions: [{ dimensionId: asDimensionId('service'), values }] }];
    expect(sig({ rules: twoVals(['a', 'b']) })).toBe(sig({ rules: twoVals(['b', 'a']) }));
  });

  it('CHANGES when a disabled dim (sku_meter) is enabled', () => {
    const d: DimensionsConfig = { ...baseDims(), builtIn: baseDims().builtIn.map(b => b.name === 'sku_meter' ? { ...b, enabled: true } : b) };
    expect(sig({ dimensions: d })).not.toBe(sig());
  });

  // The source cuts short descriptions where it reads them, so the length is
  // in the values a partition stores.
  it('CHANGES with the Short Description length, once that dimension is on and the length is not the default', () => {
    const withShort = (extra: { enabled?: false; maxLength?: number }): DimensionsConfig => ({
      ...baseDims(),
      builtIn: [...baseDims().builtIn, { name: asDimensionId('short_description'), label: 'Short Description', field: 'short_description', ...extra }],
    });
    const on = sig({ dimensions: withShort({}) });
    expect(on).not.toBe(sig());
    expect(sig({ dimensions: withShort({ maxLength: 30 }) })).not.toBe(on);
    expect(sig({ dimensions: withShort({ maxLength: 30 }) })).not.toBe(sig({ dimensions: withShort({ maxLength: 31 }) }));
    // The default written out stores what leaving it unset stores.
    expect(sig({ dimensions: withShort({ maxLength: 50 }) })).toBe(on);
    // Off: the column is not in the grain, whatever its length.
    expect(sig({ dimensions: withShort({ enabled: false, maxLength: 30 }) })).toBe(sig());
  });

  // A rule on the column drops rows at build time by the cut values, so the
  // length decides which ones, also while the dimension is off.
  it('CHANGES with the Short Description length while an enabled rule reads the column, the dimension off', () => {
    const off = (maxLength?: number): DimensionsConfig => ({
      ...baseDims(),
      builtIn: [...baseDims().builtIn, {
        name: asDimensionId('short_description'), label: 'Short Description', field: 'short_description', enabled: false,
        ...(maxLength === undefined ? {} : { maxLength }),
      }],
    });
    const onShort = (enabled: boolean): ExclusionRule[] => [{
      id: 'nat', name: 'NAT', enabled, builtIn: false,
      conditions: [{ dimensionId: asDimensionId('short_description'), values: ['GB Data Processed by NAT Gateways'] }],
    }];
    const atDefault = sig({ dimensions: off(), rules: onShort(true) });
    expect(sig({ dimensions: off(30), rules: onShort(true) })).not.toBe(atDefault);
    expect(sig({ dimensions: off(50), rules: onShort(true) })).toBe(atDefault);
    // A rule that is off drops nothing: the length stays out.
    expect(sig({ dimensions: off(30), rules: onShort(false) })).toBe(sig({ dimensions: off(), rules: onShort(false) }));
  });

  it('CHANGES on metric, org-accounts, and added enabled rule', () => {
    expect(sig({ costMetric: 'effective' })).not.toBe(sig());
    expect(sig({ orgAccountsDigest: 'orgY' })).not.toBe(sig());
    expect(sig({ rules: [...rulesOnService(), { id: 'r2', name: 'x', enabled: true, builtIn: false, conditions: [{ dimensionId: asDimensionId('region'), values: ['eu'] }] }] })).not.toBe(sig());
  });

  it('does NOT change when a disabled rule is added (only enabled rules count)', () => {
    expect(sig({ rules: [...rulesOnService(), { id: 'r3', name: 'off', enabled: false, builtIn: false, conditions: [{ dimensionId: asDimensionId('region'), values: ['eu'] }] }] })).toBe(sig());
  });

  it('alias carve-out: alias change on a dim REFERENCED by an enabled rule changes the signature', () => {
    const teamRule: ExclusionRule[] = [{ id: 'rt', name: 't', enabled: true, builtIn: false, conditions: [{ dimensionId: asDimensionId('tag_sb_team'), values: ['architecture'] }] }];
    // 'architecture' is aliased in A but not B → the rule drops different rows.
    expect(sig({ dimensions: dimsWithTeamAliases({ architects: ['architecture'] }), rules: teamRule }))
      .not.toBe(sig({ dimensions: dimsWithTeamAliases({ architects: ['arch'] }), rules: teamRule }));
  });

  it('does NOT change when the dimensions go through validateDimensions (the IPC payload path)', () => {
    // The estimate handler now validates the renderer's candidate before
    // signing it; the signature must match the one getRollupShape computes
    // from the loaded (also validated) config, or the matched-check breaks.
    const withRules = { rules: rulesOnService() };
    expect(sig({ ...withRules, dimensions: validateDimensions(baseDims()) })).toBe(sig(withRules));
    const teamRule: ExclusionRule[] = [{ id: 'rt', name: 't', enabled: true, builtIn: false, conditions: [{ dimensionId: asDimensionId('tag_sb_team'), values: ['architecture'] }] }];
    expect(sig({ rules: teamRule, dimensions: validateDimensions(baseDims()) })).toBe(sig({ rules: teamRule }));
  });

  it('alias change on a dim NOT referenced by any rule does NOT change the signature', () => {
    // rules are on `service`, not the tag → the tag's aliases never enter the signature
    expect(sig({ dimensions: dimsWithTeamAliases({ architects: ['arch', 'foo'] }) })).toBe(sig());
  });

  describe('marketplace attribution', () => {
    const bedrock = { enabled: true, rules: [{ service: 'Amazon Bedrock', operations: ['InvokeModelInference', 'InvokeModelStreamingInference'] }] };

    it('CHANGES when enabled (rewrites service/cost bytes)', () => {
      expect(sig({ marketplaceAttribution: bedrock })).not.toBe(sig());
    });

    it('disabled hashes identically to absent (no spurious re-roll)', () => {
      expect(sig({ marketplaceAttribution: { enabled: false, rules: bedrock.rules } })).toBe(sig());
      expect(sig({ marketplaceAttribution: { enabled: true, rules: [] } })).toBe(sig());
    });

    it('ignores operation order within a rule', () => {
      const reversed = { enabled: true, rules: [{ service: 'Amazon Bedrock', operations: ['InvokeModelStreamingInference', 'InvokeModelInference'] }] };
      expect(sig({ marketplaceAttribution: bedrock })).toBe(sig({ marketplaceAttribution: reversed }));
    });

    it('CHANGES when the target service differs', () => {
      const other = { enabled: true, rules: [{ service: 'Amazon SageMaker', operations: ['InvokeModelInference', 'InvokeModelStreamingInference'] }] };
      expect(sig({ marketplaceAttribution: bedrock })).not.toBe(sig({ marketplaceAttribution: other }));
    });
  });

  // A rule with a condition on a dimension the config lacks matches nothing
  // when a partition is built (buildRuleMatchExpr); it used to drop just that
  // AND-leg. Partitions built that way must re-roll, and the dimension coming
  // back (a provider that fills it) must re-roll them again.
  describe('rules on a dimension the config lacks', () => {
    const onMissing = (...extra: ExclusionCondition[]): ExclusionRule[] => [
      ...rulesOnService(),
      { id: 'gone', name: 'Gone', enabled: true, builtIn: false, conditions: [{ dimensionId: asDimensionId('service_code'), values: ['x'] }, ...extra] },
    ];
    const withServiceCode = (): DimensionsConfig => ({
      ...baseDims(),
      builtIn: [...baseDims().builtIn, { name: asDimensionId('service_code'), label: 'Service Code', field: 'service_code', enabled: false }],
    });

    it('leaves such a rule out, like a disabled one', () => {
      expect(sig({ rules: onMissing() })).toBe(sig());
      expect(sig({ rules: onMissing({ dimensionId: asDimensionId('account'), values: ['111'] }) })).toBe(sig());
    });

    it('CHANGES once the dimension exists, even disabled', () => {
      expect(sig({ dimensions: withServiceCode(), rules: onMissing() })).not.toBe(sig({ dimensions: withServiceCode() }));
    });

    it('leaves out exactly the rules buildRuleMatchExpr turns into no exclusion', () => {
      const cases: ExclusionCondition[][] = [
        [{ dimensionId: asDimensionId('service_code'), values: ['x'] }],
        [{ dimensionId: asDimensionId('service_code'), values: [], matchMissing: true }],
        [{ dimensionId: asDimensionId('account'), values: ['111'] }, { dimensionId: asDimensionId('service_code'), values: ['x'] }],
        [{ dimensionId: asDimensionId('account'), values: ['111'] }, { dimensionId: asDimensionId('service_code'), values: [] }],
        [{ dimensionId: asDimensionId('tag_sb_team'), values: ['architects'] }],
      ];
      for (const conditions of cases) {
        const rule: ExclusionRule = { id: 'c', name: 'c', enabled: true, builtIn: false, conditions };
        const inert = buildRuleMatchExpr(rule, baseDims()) === null;
        expect(sig({ rules: [...rulesOnService(), rule] }) === sig(), JSON.stringify(conditions)).toBe(inert);
      }
    });

    it('keeps a rule whose only condition on the missing dimension is an empty draft', () => {
      const draft: ExclusionRule[] = [...rulesOnService(), {
        id: 'draft', name: 'Draft', enabled: true, builtIn: false,
        conditions: [{ dimensionId: asDimensionId('account'), values: ['111'] }, { dimensionId: asDimensionId('service_code'), values: [] }],
      }];
      expect(sig({ rules: draft })).not.toBe(sig());
    });
  });

  describe('missing values in rule conditions', () => {
    const serviceRule = (extra: Partial<ExclusionCondition> = {}): ExclusionRule[] =>
      [{ id: 'r1', name: 'Tax', enabled: true, builtIn: true, conditions: [{ dimensionId: asDimensionId('service'), values: ['AWSSupport'], ...extra }] }];
    const teamRule = (extra: Partial<ExclusionCondition> = {}): ExclusionRule[] =>
      [{ id: 'rt', name: 't', enabled: true, builtIn: false, conditions: [{ dimensionId: asDimensionId('tag_sb_team'), values: ['architecture'], ...extra }] }];

    it('CHANGES when a condition starts matching missing values', () => {
      expect(sig({ rules: serviceRule({ matchMissing: true }) })).not.toBe(sig({ rules: serviceRule() }));
      expect(sig({ rules: teamRule({ matchMissing: true }) })).not.toBe(sig({ rules: teamRule() }));
    });

    it('treats an unset and a false flag alike', () => {
      expect(sig({ rules: serviceRule({ matchMissing: false }) })).toBe(sig({ rules: serviceRule() }));
      expect(sig({ rules: teamRule({ matchMissing: false }) })).toBe(sig({ rules: teamRule() }));
    });

    // Digests of these exact inputs as the code from before rule conditions
    // became NULL-safe computes them, at the current ROLLUP_SCHEMA_VERSION (5:
    // the version is part of every digest, so a bump moves these). A built-in
    // column is never NULL, so those partitions are byte-identical and must
    // keep their digest; a rule on a tag also dropped the untagged rows, so
    // those partitions must re-roll.
    it('keeps the earlier digest for rules on built-in columns (no re-roll)', () => {
      expect(sig({ rules: serviceRule() })).toBe('ccdcba0cad335aa814b7d0292ae300f4f242e76ca0b48e1a90f09994e6890fb3');
    });

    it('moves the digest of rules on tags, whose partitions dropped untagged rows', () => {
      expect(sig({ rules: teamRule() })).not.toBe('93b85653494442167f6cb14bdbdefe6d1335ffbe5e546677b95be12455180583');
    });
  });

  describe('provider type', () => {
    // The base input's digest from before the provider type entered the
    // signature. AWS columns are read as they were, so an AWS rollup keeps it.
    it('keeps the earlier digest for an AWS rollup (no re-roll)', () => {
      expect(sig()).toBe('ccdcba0cad335aa814b7d0292ae300f4f242e76ca0b48e1a90f09994e6890fb3');
    });

    it('CHANGES for a GCP rollup, whose region and pricing_category are read differently', () => {
      expect(sig({ providerType: 'gcp' })).not.toBe(sig());
    });
  });
});

describe('computeOrgAccountsDigest', () => {
  const a = JSON.stringify({ accounts: [{ id: '2', name: 'B', ouPath: 'p2', tags: { team: 'x' } }, { id: '1', name: 'A', ouPath: 'p1', tags: { team: 'y', env: 'prod' } }] });

  it('is stable across account order, tag-key order, and whitespace', () => {
    const reordered = JSON.stringify({ accounts: [{ id: '1', ouPath: 'p1', tags: { env: 'prod', team: 'y' }, name: 'A' }, { id: '2', tags: { team: 'x' }, name: 'B', ouPath: 'p2' }] }, null, 2);
    expect(computeOrgAccountsDigest(reordered)).toBe(computeOrgAccountsDigest(a));
  });

  it('ignores the account name (display-only) but reacts to tags and ouPath', () => {
    const nameChanged = JSON.stringify({ accounts: [{ id: '2', name: 'B-renamed', ouPath: 'p2', tags: { team: 'x' } }, { id: '1', name: 'A', ouPath: 'p1', tags: { team: 'y', env: 'prod' } }] });
    expect(computeOrgAccountsDigest(nameChanged)).toBe(computeOrgAccountsDigest(a));
    const tagChanged = JSON.stringify({ accounts: [{ id: '2', name: 'B', ouPath: 'p2', tags: { team: 'z' } }, { id: '1', name: 'A', ouPath: 'p1', tags: { team: 'y', env: 'prod' } }] });
    expect(computeOrgAccountsDigest(tagChanged)).not.toBe(computeOrgAccountsDigest(a));
  });
});

describe('enabledGrainColumns', () => {
  it('returns enabled dim columns only, sorted', () => {
    expect(enabledGrainColumns(baseDims())).toEqual(['account_id', 'service', tagSqlColumn({ tagName: 'sb_team' })]);
  });
});

describe('validateManifest', () => {
  const etags = { '2026-05': { 'k1': 'h1' }, '2026-06': { 'k2': 'h2' } };
  const manifest = (over: Partial<RollupManifest> = {}): RollupManifest => ({
    schemaVersion: ROLLUP_SCHEMA_VERSION,
    shapeSignature: 'SIG',
    builtAt: '2026-06-23T00:00:00Z',
    grainDimensions: ['account_id', 'service'],
    partitions: {
      '2026-05': { rawEtagHash: computePartitionEtagHash(etags['2026-05']), rows: 10, bytes: 100 },
      '2026-06': { rawEtagHash: computePartitionEtagHash(etags['2026-06']), rows: 20, bytes: 200 },
    },
    ...over,
  });
  const opts = { currentSignature: 'SIG', currentSchemaVersion: ROLLUP_SCHEMA_VERSION, etagsByPeriod: etags };

  it('null manifest is fully invalid', () => {
    expect(validateManifest(null, opts).fullyInvalid).toBe(true);
  });

  it('signature or schema mismatch is fully invalid', () => {
    expect(validateManifest(manifest({ shapeSignature: 'OTHER' }), opts).fullyInvalid).toBe(true);
    expect(validateManifest(manifest({ schemaVersion: 999 }), opts).fullyInvalid).toBe(true);
  });

  it('matching signature: partitions valid; a changed period is stale', () => {
    const v1 = validateManifest(manifest(), opts);
    expect(v1.fullyInvalid).toBe(false);
    expect([...v1.validPeriods].sort()).toEqual(['2026-05', '2026-06']);
    expect(v1.stalePeriods.size).toBe(0);

    const changed = { ...etags, '2026-06': { 'k2': 'h2-NEW' } };
    const v2 = validateManifest(manifest(), { ...opts, etagsByPeriod: changed });
    expect([...v2.validPeriods]).toEqual(['2026-05']);
    expect([...v2.stalePeriods]).toEqual(['2026-06']);
  });
});
