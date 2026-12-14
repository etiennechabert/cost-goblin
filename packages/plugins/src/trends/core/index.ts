// The Trends plugin's logic: the change rows built from the trend query.
// The query itself (`buildTrendQuery`) stays in core, whose source tests
// run it as their representative query.
export { buildTrendResult, mergeTrendRowsByEntity } from './result.js';
