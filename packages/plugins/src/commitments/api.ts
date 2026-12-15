// The Commitments plugin's contract with the renderer. Pure data and types:
// the sandboxed preload bundles this file through `@costgoblin/core/api`.
import type {
  CommitmentCoverageParams,
  CommitmentCoverageResult,
  CommitmentsParams,
  CommitmentsResult,
} from '@costgoblin/core';
import type { ChannelMap } from '@costgoblin/core/api';

/** The commitments plugin: reservations and savings plans. */
export interface CommitmentsApi {
  /** What the reservations and savings plans did over the range: used and
   *  unused cost, the usage they covered, each commitment. */
  queryCommitments(params: CommitmentsParams): Promise<CommitmentsResult>;
  /** Commitment coverage of the usage, split by a dimension. */
  queryCommitmentCoverage(params: CommitmentCoverageParams): Promise<CommitmentCoverageResult>;
}

export const commitmentsChannels = {
  queryCommitments: { channel: 'query:commitments', args: 1 },
  queryCommitmentCoverage: { channel: 'query:commitment-coverage', args: 1 },
} satisfies ChannelMap<CommitmentsApi>;
