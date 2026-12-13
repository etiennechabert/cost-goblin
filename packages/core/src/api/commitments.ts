import type {
  CommitmentCoverageParams,
  CommitmentCoverageResult,
  CommitmentsParams,
  CommitmentsResult,
} from '../types/commitments.js';
import type { ChannelMap } from './channel-map.js';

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
