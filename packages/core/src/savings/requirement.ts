import type { Requirement } from '../sources/capabilities.js';

/** What the Findings page and list_savings_recommendations need: a source
 *  with a recommendations export the app downloads. Only AWS Cost
 *  Optimization Hub is read. */
export const SAVINGS_REQUIREMENT: Requirement = {
  capabilities: ['recommendationsExport'],
  reason: () => 'Savings recommendations come from AWS Cost Optimization Hub, and this workspace\'s billing source has no such export.',
};
