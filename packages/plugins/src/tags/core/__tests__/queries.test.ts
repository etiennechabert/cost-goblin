import { describe, expect, it } from 'vitest';
import { asDateString, asDimensionId, asDollars, asHourString, asProviderName, asTagValue, SecurityError, tagDimColumn, tagSqlColumn } from '@costgoblin/core';
import type { DimensionsConfig, FilterMap, ProviderSourceSpec, QueryContextOptions, TagDimension } from '@costgoblin/core';
import { buildMissingTagsQuery, buildNonResourceCostQuery } from '../index.js';

// The SQL the missing-tags and non-resource queries build, and their input
// guards. Every value that reaches the SQL must arrive as a bound parameter.

const dimensions: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
  ],
  tags: [
    {
      tagName: 'org:team',
      label: 'Team',
      concept: 'owner',
      normalize: 'lowercase-kebab',
      aliases: {
        'core-banking': ['core_banking', 'corebanking'],
      },
    },
  ],
};

// Single provider named 'aws' keeps the '/data/aws/raw/...' path literals
// valid: the path segment is the provider name.
const providers: ProviderSourceSpec[] = [{ name: asProviderName('aws'), type: 'aws' }];

describe('buildMissingTagsQuery', () => {
  const baseParams = {
    dateRange: { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') },
    filters: {},
    minCost: asDollars(50),
    tagDimension: asDimensionId('tag_org_team'),
  };

  it('filters to resource-bound Usage lines (excludes Tax / Support / empty resource_id)', () => {
    const result = buildMissingTagsQuery(baseParams, { dataDir: '/data', dimensions, providers });
    // FOCUS: commitment-covered usage stays ChargeCategory='Usage', so a
    // single equality replaces the CUR-era Usage/DiscountedUsage IN-list.
    expect(result.sql).toContain("charge_category = 'Usage'");
    expect(result.sql).toContain("resource_id IS NOT NULL AND resource_id != ''");
    expect(result.sql).toContain('usage_date BETWEEN');
    // Verify date parameters
    expect(result.params).toContain('2026-01-01');
    expect(result.params).toContain('2026-01-31');
  });

  it('computes has_tag per resource and category tagged_ratio', () => {
    const result = buildMissingTagsQuery(baseParams, { dataDir: '/data', dimensions, providers });
    // Resource is tagged if ANY line for it has the tag populated — MAX over a
    // CASE expression does exactly that.
    expect(result.sql).toContain('MAX(CASE WHEN');
    expect(result.sql).toContain('AS has_tag');
    // Category coverage divides tagged cost by total cost.
    expect(result.sql).toContain('tagged_ratio');
    expect(result.sql).toContain('SUM(CASE WHEN has_tag = 1 THEN cost ELSE 0 END)');
  });

  it('buckets into actionable (ratio > 0) vs likely-untaggable (ratio = 0)', () => {
    const result = buildMissingTagsQuery(baseParams, { dataDir: '/data', dimensions, providers });
    expect(result.sql).toContain("WHEN c.tagged_ratio > 0 THEN 'actionable'");
    expect(result.sql).toContain("ELSE 'likely-untaggable'");
  });

  it('does not filter by minCost in SQL (filtering is done in JS for distribution)', () => {
    const result = buildMissingTagsQuery(baseParams, { dataDir: '/data', dimensions, providers });
    expect(result.sql).not.toContain('r.cost >= $');
  });

  it('treats default placeholder patterns as missing tags', () => {
    const result = buildMissingTagsQuery(baseParams, { dataDir: '/data', dimensions, providers });
    // Each default placeholder pattern becomes a parameterized NOT ILIKE clause.
    expect(result.sql).toMatch(/NOT ILIKE \$\d+/);
    expect(result.params).toContain('unknown-%');
    expect(result.params).toContain('unknown_%');
    expect(result.params).toContain('unassigned-%');
    expect(result.params).toContain('none');
    expect(result.params).toContain('n/a');
    expect(result.params).toContain('tbd');
  });

  it('uses custom placeholder patterns when provided', () => {
    const result = buildMissingTagsQuery(
      { ...baseParams, placeholderPatterns: ['placeholder-%', 'TODO'] },
      { dataDir: '/data', dimensions, providers },
    );
    expect(result.params).toContain('placeholder-%');
    expect(result.params).toContain('TODO');
    expect(result.params).not.toContain('unknown-%');
    expect(result.params).not.toContain('none');
  });

  it('treats empty placeholderPatterns as no placeholder filtering', () => {
    const result = buildMissingTagsQuery(
      { ...baseParams, placeholderPatterns: [] },
      { dataDir: '/data', dimensions, providers },
    );
    expect(result.sql).not.toContain('NOT ILIKE');
    expect(result.params).not.toContain('unknown-%');
    expect(result.params).not.toContain('none');
  });
});


describe('buildNonResourceCostQuery', () => {
  it('captures non-Usage lines and Usage lines with no resource_id', () => {
    const result = buildNonResourceCostQuery(
      {
        dateRange: { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') },
        filters: {},
        minCost: asDollars(0),
        tagDimension: asDimensionId('tag_org_team'),
      },
      { dataDir: '/data', dimensions, providers },
    );
    expect(result.sql).toContain("charge_category != 'Usage'");
    expect(result.sql).toContain("OR resource_id IS NULL OR resource_id = ''");
    expect(result.sql).toContain('GROUP BY service, service_category, charge_category');
    expect(result.sql).toContain('usage_date BETWEEN');
    // Verify date parameters
    expect(result.params).toContain('2026-01-01');
    expect(result.params).toContain('2026-01-31');
  });
});


describe('hour-bounded date ranges', () => {
  const hourRange = {
    start: asDateString('2026-04-30'),
    end: asDateString('2026-04-30'),
    startHour: asHourString('2026-04-30 14:00:00'),
    endHour: asHourString('2026-04-30 17:00:00'),
  };

  it('promotes the missing-tags query to the hourly tier when hour bounds are set', () => {
    const { sql } = buildMissingTagsQuery(
      {
        dateRange: hourRange,
        filters: {},
        minCost: asDollars(0),
        tagDimension: asDimensionId('tag_org_team'),
      },
      { dataDir: '/data', dimensions, providers },
    );
    expect(sql).toContain('usage_hour BETWEEN');
    expect(sql).toContain("'/data/aws/raw/hourly-2026-04/*.parquet'");
  });


  it('promotes non-resource cost to hourly tier when hour bounds are set', () => {
    const { sql } = buildNonResourceCostQuery(
      {
        dateRange: hourRange,
        filters: {},
        minCost: asDollars(0),
        tagDimension: asDimensionId('tag_org_team'),
      },
      { dataDir: '/data', dimensions, providers },
    );
    expect(sql).toContain('usage_hour BETWEEN');
    expect(sql).toContain("'/data/aws/raw/hourly-2026-04/*.parquet'");
  });

});

describe('input guards', () => {
  const opts: QueryContextOptions = { dataDir: '/data', dimensions, providers };
  const JAN = { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') };
  const noFilters: FilterMap = {};

  it('buildMissingTagsQuery refuses a non-finite minimum cost', () => {
    expect(() => buildMissingTagsQuery({
      tagDimension: asDimensionId('tag_org_team'), dateRange: JAN, filters: noFilters, minCost: asDollars(Number.POSITIVE_INFINITY),
    }, opts)).toThrow('Query parameter "minCost" must be a non-negative finite number, got Infinity');
  });

});

describe('SQL injection', () => {
  // Configs built here deliberately skip validateDimensions: the builder
  // must not rely on its caller having validated.
  const unsafeBuiltIn: DimensionsConfig = {
    builtIn: [
      { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
      { name: asDimensionId('service'), label: 'Service', field: 'service) OR (1=1' },
    ],
    tags: [],
  };
  const range = { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') };

  it('prevents injection via minCost in buildMissingTagsQuery', () => {
    const result = buildMissingTagsQuery(
      {
        dateRange: { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') },
        filters: {},
        minCost: asDollars(7919),
        tagDimension: asDimensionId('tag_org_team'),
      },
      { dataDir: '/data', dimensions, providers },
    );
    // A value the query text holds nowhere else (50 is the length the short
    // description is cut to).
    expect(result.sql).not.toContain('7919');
  });

  it('buildMissingTagsQuery rejects an unsafe built-in field', () => {
    expect(() => buildMissingTagsQuery(
      { dateRange: range, filters: {}, minCost: asDollars(0), tagDimension: asDimensionId('service') },
      { dataDir: '/data', dimensions: unsafeBuiltIn, providers },
    )).toThrow(SecurityError);
  });


  it('keeps the slugified raw_ column for a quote-bearing tag name with an account fallback', () => {
    const dims: DimensionsConfig = {
      builtIn: [],
      tags: [{ tagName: "team'); x", label: 'Team', accountTagFallback: 'team' }],
    };
    const result = buildMissingTagsQuery(
      { dateRange: range, filters: {}, minCost: asDollars(0), tagDimension: asDimensionId('tag_team____x') },
      { dataDir: '/data', dimensions: dims, providers, orgAccountsPath: '/state/org-account-tags.json' },
    );
    expect(result.sql).toContain('raw_tag_team____x');
  });

describe('buildNonResourceCostQuery security', () => {
  it('parameterizes date and filter values', () => {
    const result = buildNonResourceCostQuery(
      {
        dateRange: { start: asDateString("2026-01-01' OR 1=1 --"), end: asDateString('2026-01-31') },
        filters: { [asDimensionId('account')]: [asTagValue("'; DROP TABLE x; --")] },
        minCost: asDollars(0),
        tagDimension: asDimensionId('tag_org_team'),
      },
      { dataDir: '/data', dimensions, providers },
    );
    expect(result.params).toContain("2026-01-01' OR 1=1 --");
    expect(result.params).toContain("'; DROP TABLE x; --");
    expect(result.sql).not.toContain('DROP TABLE');
    expect(result.sql).not.toContain('OR 1=1');
  });
});
});

describe('buildMissingTagsQuery tag check column', () => {
  const TEAM: TagDimension = { tagName: 'team', label: 'Team' };
  const COST_CENTER: TagDimension = { tagName: 'cc', label: 'Cost Center', accountTagFallback: 'CostCenter' };
  const BU: TagDimension = { label: 'Business Unit', accountTagFallback: 'BusinessUnit' };
  const withFallbacks: DimensionsConfig = { builtIn: dimensions.builtIn, tags: [TEAM, COST_CENTER, BU] };
  const orgOpts: QueryContextOptions = { dataDir: '/data', dimensions: withFallbacks, providers, orgAccountsPath: '/state/org-accounts.json' };
  const JAN = { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') };
  const noFilters: FilterMap = {};

  function tagCheck(tagDimension: string, o: QueryContextOptions): string {
    const { sql } = buildMissingTagsQuery({ tagDimension: asDimensionId(tagDimension), dateRange: JAN, filters: noFilters, minCost: asDollars(0) }, o);
    const match = /MAX\(CASE WHEN (\S+) IS NOT NULL/.exec(sql);
    if (match === null) throw new Error('no tag check in the missing-tags SQL');
    return match[1] ?? '';
  }

  it('checks the resource-level raw column of a tag with an account fallback', () => {
    expect(tagCheck(tagDimColumn(COST_CENTER), orgOpts)).toBe(`raw_${tagSqlColumn(COST_CENTER)}`);
  });

  it('checks the resolved column when there is no org join to fall back from', () => {
    expect(tagCheck(tagDimColumn(COST_CENTER), { ...orgOpts, orgAccountsPath: undefined })).toBe(tagSqlColumn(COST_CENTER));
  });

  it('checks the resolved column of an account-only dimension', () => {
    expect(tagCheck(tagDimColumn(BU), orgOpts)).toBe(tagSqlColumn(BU));
  });

  it('checks a plain tag and a built-in dimension on their own columns', () => {
    expect(tagCheck(tagDimColumn(TEAM), orgOpts)).toBe(tagSqlColumn(TEAM));
    expect(tagCheck('service', orgOpts)).toBe('service');
  });
});

