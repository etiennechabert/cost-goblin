// The baselines channels' renderer payloads, checked before they reach the
// store. A payload that is not what the channel takes rejects, naming the
// channel, rather than being stored or queried as it came.
import {
  asDimensionId,
  asDollars,
  BASELINE_TRIAGE_STATUSES,
  ConfigValidationError,
  validateBaselineScope,
  validateManualBand,
} from '@costgoblin/core';
import type {
  BaselineCreateInput,
  BaselinesDiscoveryConfig,
  BaselineSortKey,
  BaselinesListParams,
  BaselineTriageStatus,
  BaselineUpdatePatch,
  DimensionsConfig,
  ManualBand,
} from '@costgoblin/core';

const SORT_KEYS: readonly BaselineSortKey[] = ['potential', 'realized', 'current', 'scope'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(channel: string, why: string): Error {
  return new Error(`${channel}: ${why}`);
}

function triageStatusOf(value: unknown): BaselineTriageStatus | undefined {
  return BASELINE_TRIAGE_STATUSES.find(s => s === value);
}

function optionalString(raw: Record<string, unknown>, key: string, channel: string): string | undefined {
  const value = raw[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw invalid(channel, `${key} must be a string`);
  return value;
}

function optionalCount(raw: Record<string, unknown>, key: string, channel: string): number | undefined {
  const value = raw[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw invalid(channel, `${key} must be a whole number, 0 or more`);
  return value;
}

/** A baseline's id, as `get`, `update`, `delete`, `snapshots` and `drift` take it. */
export function parseBaselineId(raw: unknown, channel: string): string {
  if (typeof raw !== 'string' || raw === '') throw invalid(channel, 'expects a baseline id');
  return raw;
}

export function parseListParams(raw: unknown): BaselinesListParams {
  const channel = 'baselines:list';
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw invalid(channel, 'expects an object');
  let triage: BaselinesListParams['triage'];
  if (raw['triage'] !== undefined) {
    triage = raw['triage'] === 'open' ? 'open' : triageStatusOf(raw['triage']);
    if (triage === undefined) throw invalid(channel, 'triage is not a triage status');
  }
  let sortBy: BaselineSortKey | undefined;
  if (raw['sortBy'] !== undefined) {
    sortBy = SORT_KEYS.find(k => k === raw['sortBy']);
    if (sortBy === undefined) throw invalid(channel, 'sortBy is not a sort key');
  }
  const sortDir = raw['sortDir'];
  if (sortDir !== undefined && sortDir !== 'asc' && sortDir !== 'desc') throw invalid(channel, "sortDir must be 'asc' or 'desc'");
  const owner = optionalString(raw, 'owner', channel);
  const dimension = optionalString(raw, 'dimension', channel);
  const offset = optionalCount(raw, 'offset', channel);
  const limit = optionalCount(raw, 'limit', channel);
  return {
    ...(triage === undefined ? {} : { triage }),
    ...(owner === undefined ? {} : { owner }),
    ...(dimension === undefined ? {} : { dimension: asDimensionId(dimension) }),
    ...(sortBy === undefined ? {} : { sortBy }),
    ...(sortDir === undefined ? {} : { sortDir }),
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
  };
}

/** A new baseline. Its scope is held to the rules a stored one is: built-in
 *  dimensions only (a tag scope would drift as the tags change), or a view.
 *  The dimensions are read only once the payload has the right shape. */
export async function parseCreateInput(raw: unknown, getDimensions: () => Promise<DimensionsConfig>): Promise<BaselineCreateInput> {
  const channel = 'baselines:create';
  if (!isRecord(raw)) throw invalid(channel, 'expects { scope, name? }');
  const name = optionalString(raw, 'name', channel);
  if (!isRecord(raw['scope'])) throw invalid(channel, 'scope must be an object');
  const dimensions = await getDimensions();
  try {
    const scope = validateBaselineScope(raw['scope'], dimensions, 'scope');
    return { scope, ...(name === undefined ? {} : { name }) };
  } catch (err: unknown) {
    if (err instanceof ConfigValidationError) throw invalid(channel, err.message);
    throw err;
  }
}

/** The page's band editor gives absolute edges from 0 and percentiles from 0
 *  to 100: a negative floor would count savings below zero spend. */
function checkBandRange(band: ManualBand, channel: string): void {
  const percentile = band.mode === 'percentile';
  const check = (key: 'lower' | 'upper', value: number | undefined): void => {
    if (value === undefined || (value >= 0 && (!percentile || value <= 100))) return;
    throw invalid(channel, percentile ? `manualBand.${key} must be from 0 to 100` : `manualBand.${key} must be 0 or more`);
  };
  check('lower', band.lower);
  check('upper', band.upper);
}

export function parseUpdatePatch(raw: unknown): BaselineUpdatePatch {
  const channel = 'baselines:update';
  if (!isRecord(raw)) throw invalid(channel, 'expects a patch object');
  const name = optionalString(raw, 'name', channel);
  let manualBand: BaselineUpdatePatch['manualBand'];
  if (raw['manualBand'] === null) manualBand = null;
  else if (raw['manualBand'] !== undefined) {
    try { manualBand = validateManualBand(raw['manualBand'], 'manualBand'); } catch (err: unknown) {
      if (err instanceof ConfigValidationError) throw invalid(channel, err.message);
      throw err;
    }
    checkBandRange(manualBand, channel);
  }
  let triageStatus: BaselineTriageStatus | undefined;
  if (raw['triageStatus'] !== undefined) {
    triageStatus = triageStatusOf(raw['triageStatus']);
    if (triageStatus === undefined) throw invalid(channel, 'triageStatus is not a triage status');
  }
  let note: BaselineUpdatePatch['note'];
  if (raw['note'] !== undefined) {
    const n = raw['note'];
    if (!isRecord(n) || typeof n['text'] !== 'string') throw invalid(channel, 'note must be { text, ticket? }');
    const ticket = optionalString(n, 'ticket', channel);
    note = { text: n['text'], ...(ticket === undefined ? {} : { ticket }) };
  }
  const resnapshot = raw['resnapshotBasis'];
  if (resnapshot !== undefined && typeof resnapshot !== 'boolean') throw invalid(channel, 'resnapshotBasis must be a boolean');
  return {
    ...(name === undefined ? {} : { name }),
    ...(manualBand === undefined ? {} : { manualBand }),
    ...(triageStatus === undefined ? {} : { triageStatus }),
    ...(note === undefined ? {} : { note }),
    ...(resnapshot === undefined ? {} : { resnapshotBasis: resnapshot }),
  };
}

export function parseRecomputeOptions(raw: unknown): { readonly startFresh?: boolean } {
  const channel = 'baselines:recompute';
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw invalid(channel, 'expects { startFresh? }');
  const startFresh = raw['startFresh'];
  if (startFresh === undefined) return {};
  if (typeof startFresh !== 'boolean') throw invalid(channel, 'startFresh must be a boolean');
  return { startFresh };
}

export function parseChildDimension(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '') throw invalid('baselines:drift', 'expects a dimension id');
  return raw;
}

function numberIn(raw: Record<string, unknown>, key: string, min: number, max: number): number {
  const value = raw[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    const range = min === Number.MIN_VALUE ? 'above 0' : `from ${String(min)} to ${String(max)}`;
    throw invalid('baselines:set-config', `${key} must be a number ${range}`);
  }
  return value;
}

/** Discovery settings. Every field is required: the page sends the whole
 *  config back with its change. */
export function parseDiscoveryConfig(raw: unknown): BaselinesDiscoveryConfig {
  const channel = 'baselines:set-config';
  if (!isRecord(raw)) throw invalid(channel, 'expects a config object');
  const grain = raw['grainDimensions'];
  if (!Array.isArray(grain) || !grain.every((d): d is string => typeof d === 'string')) {
    throw invalid(channel, 'grainDimensions must be a list of dimension ids');
  }
  // No tighter than what the store hands out (its defaults can come from
  // COSTGOBLIN_BASELINES_* and its stored settings from baselines.json): the
  // page sends every field back, and one it didn't touch must not refuse the
  // change it did make.
  return {
    lookbackDays: numberIn(raw, 'lookbackDays', Number.MIN_VALUE, Number.MAX_SAFE_INTEGER),
    windowDays: numberIn(raw, 'windowDays', Number.MIN_VALUE, Number.MAX_SAFE_INTEGER),
    lowerPct: numberIn(raw, 'lowerPct', 0, 100),
    upperPct: numberIn(raw, 'upperPct', 0, 100),
    minMonthlyCost: asDollars(numberIn(raw, 'minMonthlyCost', 0, Number.MAX_SAFE_INTEGER)),
    minSavings: asDollars(numberIn(raw, 'minSavings', 0, Number.MAX_SAFE_INTEGER)),
    reopenPct: numberIn(raw, 'reopenPct', 0, Number.MAX_SAFE_INTEGER),
    grainDimensions: grain.map(d => asDimensionId(d)),
  };
}
