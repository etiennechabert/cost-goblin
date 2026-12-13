import type { Requirement } from '../sources/capabilities.js';

/** The sentence a workspace with Google Cloud billing is told about
 *  commitments: the page's own notice in a workspace that mixes sources, the
 *  whole page in one that has no other. */
export const GCP_COMMITMENTS_NOTE = 'Google Cloud reports committed use discounts as credits rather than commitment lines, so this page does not count them yet.';

/** What the Commitments page and its queries need: usage rows that name the
 *  commitment that priced them. */
export const COMMITMENTS_REQUIREMENT: Requirement = {
  capabilities: ['commitmentLines'],
  reason: sources => (sources.includes('gcp')
    ? GCP_COMMITMENTS_NOTE
    : 'This source\'s billing files name no commitment on their usage rows, so there are no commitments to count.'),
};
