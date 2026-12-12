import type { SavingsPlanKind } from '../types/commitments.js';

/** What tells a kind of AWS savings plan apart, and the usage it covers. */
export interface SavingsPlanKindSpec {
  readonly kind: SavingsPlanKind;
  readonly label: string;
  /** The service code (`x_ServiceCode`) of the plan's own lines: its fee and
   *  its unused part. EC2 Instance plans are billed under the Compute code. */
  readonly planServiceCode: string;
  /** The service codes of the usage AWS says the plan applies to. A list, so
   *  it ages: AWS added OpenSearch to the Database plans three months after
   *  they launched. The usage a plan of the kind covered in the range counts
   *  too (`buildCommitmentCoverageQuery`), whatever its service. */
  readonly serviceCodes: readonly string[];
}

export const SAVINGS_PLAN_KINDS: readonly SavingsPlanKindSpec[] = [
  { kind: 'compute', label: 'Compute', planServiceCode: 'ComputeSavingsPlans', serviceCodes: ['AmazonEC2', 'AmazonECS', 'AmazonEKS', 'AWSLambda'] },
  {
    kind: 'database',
    label: 'Database',
    planServiceCode: 'DatabaseSavingsPlans',
    // Aurora is billed under AmazonRDS, Keyspaces under AmazonMCS, OpenSearch under AmazonES.
    serviceCodes: ['AmazonRDS', 'AmazonDynamoDB', 'AmazonElastiCache', 'AmazonDocDB', 'AmazonNeptune', 'AmazonMCS', 'AmazonTimestream', 'AWSDatabaseMigrationSvc', 'AmazonES'],
  },
  { kind: 'sagemaker', label: 'SageMaker', planServiceCode: 'MachineLearningSavingsPlans', serviceCodes: ['AmazonSageMaker'] },
];

export function savingsPlanKindSpec(kind: SavingsPlanKind): SavingsPlanKindSpec {
  const spec = SAVINGS_PLAN_KINDS.find(k => k.kind === kind);
  if (spec === undefined) throw new Error(`Unknown savings plan kind "${kind}"`);
  return spec;
}
