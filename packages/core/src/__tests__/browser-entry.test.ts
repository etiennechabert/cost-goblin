import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import * as browserEntry from '../browser.js';
import { walkImportGraph } from './helpers/import-graph.js';

// `@costgoblin/core/browser` is the renderer's only door into core. The
// bounded strip executor (normalize/strip-bounded.ts) needs node:vm, so it is
// exported from the Node entry alone — this guard walks every module the
// browser entry can load and fails if one of them reaches a Node-only
// isolation primitive, or if the executor leaks into the browser barrel.

const srcDir = join(import.meta.dirname, '..');
const browserEntryPath = join(srcDir, 'browser.ts');

const FORBIDDEN_SPECIFIERS = new Set(['node:vm', 'vm', 'node:worker_threads', 'worker_threads']);

describe('browser entry', () => {
  const { files, bareSpecifiers } = walkImportGraph(browserEntryPath);

  it('walks a non-trivial module graph (the walker is not vacuous)', () => {
    expect(files.size).toBeGreaterThan(10);
    expect(files.has(join(srcDir, 'config', 'strip-pattern-limits.ts'))).toBe(true);
  });

  it('never reaches node:vm or worker_threads', () => {
    expect([...bareSpecifiers].filter(s => FORBIDDEN_SPECIFIERS.has(s))).toEqual([]);
  });

  it('never loads the bounded strip executor', () => {
    expect(files.has(join(srcDir, 'normalize', 'strip-bounded.ts'))).toBe(false);
  });

  it('exports neither stripNamesBounded nor the removed applyStripPatterns', () => {
    expect(Object.keys(browserEntry)).not.toContain('stripNamesBounded');
    expect(Object.keys(browserEntry)).not.toContain('applyStripPatterns');
  });

  it('exports the pattern caps the editor validates against', () => {
    expect(typeof browserEntry.nameStripPatternViolations).toBe('function');
    expect(browserEntry.MAX_NAME_STRIP_PATTERNS).toBe(16);
    expect(browserEntry.MAX_NAME_STRIP_PATTERN_LENGTH).toBe(256);
  });
});
