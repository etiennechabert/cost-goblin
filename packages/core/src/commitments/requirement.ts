import type { Requirement } from '../sources/capabilities.js';

/** The sentence a workspace with Google Cloud billing is told about
 *  commitments: the page's own notice in a legacy workspace that mixes
 *  sources, the whole page in one that has no other. */
export const GCP_COMMITMENTS_NOTE = 'Google Cloud reports committed use discounts as credits rather than commitment lines, so this page does not count them yet.';

/** The sentence any other source without AWS's commitment lines is told: a
 *  FOCUS folder, whatever vendor wrote it, and a workspace with no source.
 *  Commitment rules differ by vendor, so another vendor's would be a plugin
 *  of its own. */
export const AWS_ONLY_COMMITMENTS_NOTE = 'Commitments reads AWS savings plan and reservation lines only.';

/** What the Commitments page and its queries need: AWS usage rows that name
 *  the savings plan or reservation that priced them. */
export const COMMITMENTS_REQUIREMENT: Requirement = {
  capabilities: ['commitmentLines'],
  reason: sources => (sources.includes('gcp') ? GCP_COMMITMENTS_NOTE : AWS_ONLY_COMMITMENTS_NOTE),
};
