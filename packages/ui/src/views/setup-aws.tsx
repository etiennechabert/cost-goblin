import type { BackfillTier } from '@costgoblin/core/browser';
import { backfillCase, backfillCaseText, exportsStackQuickCreateUrl, isValidS3BucketName } from '@costgoblin/core/browser';
import { useState } from 'react';
import { Button } from '../components/ui/button.js';
import { BundleSummaryCard } from '../components/config-sharing.js';
import { ProfilePicker } from '../components/profile-picker.js';
import { RetryButton, SsoLoginButton } from '../components/sso-login-button.js';
import { SOURCE_LABELS } from './setup-wizard-shared.js';
import type { BackfillFilingState, WizardStep } from './setup-wizard-shared.js';

/** The setup wizard's AWS steps: the credentials profile, the S3 bucket and
 *  folder of each Data Export, a teammate's beacon in the bucket, and the
 *  one-click CloudFormation setup with its backfill request. The shell
 *  (`setup-wizard.tsx`) holds the state and moves between them. */


/** The vendors' own marks (this one, `GcpMark` in `setup-gcp.tsx` and
 *  `AzureMark` in `setup-focus-folder.tsx`), taken from their published SVGs —
 *  AWS's is Apache-2.0 artwork, Google Cloud's and Azure's are PD-textlogo on
 *  Wikimedia Commons; THIRD-PARTY-NOTICES.md lists each — and used unmodified.
 *  Nominative use: they identify whose billing data CostGoblin reads, not an
 *  endorsement.
 *
 *  Icon forms rather than the full wordmark lockups. Those run 1.67:1, 6.5:1
 *  and 1:1 respectively, which cannot be optically balanced in the setup hub's
 *  one row, and the tile already carries the provider's name in text beneath.
 *
 *  The previous marks were hand-drawn approximations. The AWS one in
 *  particular — a stroked arc beside a "W" that rendered as a bare V — read as
 *  two unrelated squiggles rather than a logo.
 */
export function AwsMark(): React.JSX.Element {
  // The smile is a wide swoosh; a square box would shrink it to a hairline
  // beside the other two, so it is matched on width instead of height.
  return (
    <svg viewBox="0 116 304 66" className="h-6 w-11" aria-hidden="true">
      <path fill="#FF9900" d="M273.5,143.7c-32.9,24.3-80.7,37.2-121.8,37.2c-57.6,0-109.5-21.3-148.7-56.7c-3.1-2.8-0.3-6.6,3.4-4.4c42.4,24.6,94.7,39.5,148.8,39.5c36.5,0,76.6-7.6,113.5-23.2C274.2,133.6,278.9,139.7,273.5,143.7z" />
      <path fill="#FF9900" d="M287.2,128.1c-4.2-5.4-27.8-2.6-38.5-1.3c-3.2,0.4-3.7-2.4-0.8-4.5c18.8-13.2,49.7-9.4,53.3-5c3.6,4.5-1,35.4-18.6,50.2c-2.7,2.3-5.3,1.1-4.1-1.9C282.5,155.7,291.4,133.4,287.2,128.1z" />
    </svg>
  );
}

export function BeaconStep({ state, onApply, onSkip, onBack }: Readonly<{
  state: Extract<WizardStep, { step: 'beacon' }>;
  onApply: () => void;
  onSkip: () => void;
  onBack: () => void;
}>) {
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">Team configuration found</h2>
        <p className="text-sm text-text-secondary mt-1">
          <code className="text-text-primary">{state.bucket}</code> contains a configuration published by your team — dimensions, dashboards and data locations are already set up.
        </p>
      </div>

      <BundleSummaryCard summary={state.summary} />

      {state.error.length > 0 && (
        <div className="rounded-lg border border-negative/50 bg-negative-muted px-4 py-3">
          <p className="text-sm text-negative break-words">{state.error}</p>
        </div>
      )}

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        <div className="flex items-center gap-3">
          <button type="button" onClick={onSkip} className="text-xs text-text-muted hover:text-text-secondary underline underline-offset-2">
            Set up manually instead
          </button>
          <Button
            onClick={onApply}
            disabled={state.applying}
            className="bg-accent hover:bg-accent-hover text-white px-8"
          >
            {state.applying ? 'Applying…' : 'Use this configuration'}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ProfileStep({ state, onSelect, onSkip, onBack }: Readonly<{
  state: Extract<WizardStep, { step: 'profile' }>;
  onSelect: (profile: string) => void;
  onSkip: () => void;
  onBack: () => void;
}>) {
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">AWS Profile</h2>
        <p className="text-sm text-text-secondary mt-1">Select the AWS profile to use for accessing your billing data</p>
        <p className="text-xs text-text-muted mt-1">
          Profiles are read from <code className="text-text-secondary">~/.aws/credentials</code> and <code className="text-text-secondary">~/.aws/config</code>
        </p>
      </div>

      {state.loading && (
        <div className="flex items-center justify-center py-8">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-border border-t-accent" />
          <span className="ml-2 text-sm text-text-secondary">Loading profiles...</span>
        </div>
      )}
      {!state.loading && state.profiles.length === 0 && (
        <div className="rounded-lg border border-border bg-bg-tertiary/30 px-4 py-6 text-center">
          <p className="text-sm text-text-secondary">No AWS profiles found</p>
          <p className="text-xs text-text-muted mt-1">
            Configure credentials in <code className="text-text-secondary">~/.aws/config</code> or <code className="text-text-secondary">~/.aws/credentials</code>
          </p>
        </div>
      )}
      {!state.loading && state.profiles.length > 0 && (
        <ProfilePicker
          profiles={state.profiles}
          selected={state.selected}
          onSelect={onSelect}
          listClassName="max-h-64"
          autoFocus
        />
      )}

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        <Button
          onClick={() => { onSelect(state.selected); }}
          disabled={state.selected.length === 0}
          className="bg-accent hover:bg-accent-hover text-white px-8"
        >
          Next
        </Button>
      </div>

      <button
        type="button"
        onClick={onSkip}
        className="text-xs text-text-muted hover:text-text-secondary text-center underline underline-offset-2"
      >
        Skip — I'll configure this manually
      </button>
    </div>
  );
}

/** Error panel shared by the AWS bucket and browse steps: an expired SSO token
 *  gets one-click re-auth, every other failure a plain Retry — so a credential
 *  failure is never rendered as a silent empty list. `setup:list-buckets` /
 *  `setup:browse-s3` funnel EVERY failure into `error`, hence the sniff rather
 *  than an exhaustive match. */
function AwsCredentialErrorPanel({ error, profile, onRetry }: Readonly<{
  error: string;
  profile: string;
  onRetry: () => void;
}>) {
  if (error.length === 0) return null;
  return (
    <div className="rounded-lg border border-negative bg-negative-muted px-4 py-3" role="alert">
      <p className="text-sm text-negative break-words">{error}</p>
      {error.includes('aws sso login') ? (
        <SsoLoginButton profile={profile} onRetry={onRetry} />
      ) : (
        <div className="mt-2"><RetryButton onRetry={onRetry} /></div>
      )}
    </div>
  );
}

export function BucketStep({ state, onSelect, onSkip, onBack, onRetry, onCreateExports }: Readonly<{
  state: Extract<WizardStep, { step: 'bucket' }>;
  onSelect: (bucket: string) => void;
  onSkip?: (() => void) | undefined;
  /** Offered on first setup: create the exports with CloudFormation instead. */
  onCreateExports?: (() => void) | undefined;
  onBack: () => void;
  /** Re-lists the buckets. The wizard has no other way back out of an expired-
   *  token error: ← Back returns to the profile picker, and re-picking the same
   *  profile was the only route to a second attempt. */
  onRetry: () => void;
}>) {
  const [filter, setFilter] = useState('');
  const filtered = state.buckets.filter(b => filter.length === 0 || b.name.toLowerCase().includes(filter.toLowerCase()));
  const sourceLabel = SOURCE_LABELS[state.source];

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">{sourceLabel.title}</h2>
        <p className="text-sm text-text-secondary mt-1">{sourceLabel.description}</p>
        <p className="text-xs text-text-muted mt-0.5">Select the S3 bucket</p>
      </div>

      <AwsCredentialErrorPanel error={state.error} profile={state.profile} onRetry={onRetry} />

      {state.loading ? (
        <div className="flex items-center justify-center py-8">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-border border-t-accent" />
          <span className="ml-2 text-sm text-text-secondary">Loading buckets...</span>
        </div>
      ) : (
        <>
          {state.buckets.length > 5 && (
            <input
              type="text"
              value={filter}
              onChange={(e) => { setFilter(e.target.value); }}
              placeholder="Filter buckets..."
              className="h-9 rounded-md border border-border bg-bg-primary px-3 text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
            />
          )}
          <div className="flex flex-col gap-1 max-h-64 overflow-y-auto">
            {filtered.map(bucket => (
              <button
                key={bucket.name}
                type="button"
                onClick={() => { onSelect(bucket.name); }}
                className={[
                  'flex items-center rounded-lg border px-4 py-2.5 text-left text-sm transition-colors',
                  state.selected === bucket.name
                    ? 'border-accent bg-accent-muted text-accent'
                    : 'border-border bg-bg-tertiary/20 text-text-primary hover:bg-bg-tertiary/40',
                ].join(' ')}
              >
                <span className="font-mono text-xs">{bucket.name}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {onCreateExports !== undefined && (
        <p className="text-xs text-text-muted">
          No export yet?{' '}
          <button type="button" onClick={onCreateExports} className="text-accent underline underline-offset-2 hover:text-accent-hover">
            Create one with CloudFormation
          </button>
        </p>
      )}

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        <div className="flex items-center gap-3">
          {onSkip !== undefined && (
            <button type="button" onClick={onSkip} className="text-xs text-text-muted hover:text-text-secondary underline underline-offset-2">Skip</button>
          )}
          <Button
            onClick={() => { onSelect(state.selected); }}
            disabled={state.selected.length === 0}
            className="bg-accent hover:bg-accent-hover text-white px-8"
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}

const CLOUDFORMATION_CREATE_URL = 'https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/create';
const SUPPORT_CASE_URL = 'https://support.console.aws.amazon.com/support/home#/case/create';
const COST_MANAGEMENT_PREFERENCES_URL = 'https://console.aws.amazon.com/costmanagement/home#/settings';

/** The FOCUS exports a backfill covers, as chosen on the step. */
export function backfillTiers(hourly: boolean): BackfillTier[] {
  return hourly ? ['daily', 'hourly'] : ['daily'];
}

/** Step 4 of the create step: a new export has no history, and AWS backfills
 *  on request. The case text is always shown, to paste into the Support
 *  Center form on any plan. Filing it through the API is an extra the main
 *  process confirms in a native dialog (confirmAndFileBackfillCase). */
function BackfillRequestItem({ profile, hourly, backfill, onFile }: Readonly<{
  profile: string;
  hourly: boolean;
  backfill: BackfillFilingState;
  onFile: () => void;
}>) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const caseText = backfillCaseText(backfillCase(backfillTiers(hourly)));
  return (
    <li>
      Once the stack exists, ask AWS for past months: a new export starts with no history, and AWS backfills about a year on request.
      <pre className="mt-2 whitespace-pre-wrap rounded-md border border-border bg-bg-tertiary/20 px-3 py-2 font-mono text-xs text-text-secondary">{caseText}</pre>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            navigator.clipboard.writeText(caseText).then(() => { setCopy('copied'); }, () => { setCopy('failed'); });
          }}
        >
          Copy the request
        </Button>
        {copy === 'copied' && <span className="text-xs text-text-muted">Copied</span>}
        {copy === 'failed' && <span className="text-xs text-warning">Couldn&apos;t copy: select the text above instead.</span>}
        <a href={SUPPORT_CASE_URL} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-accent-hover">
          Open the Support Center form
        </a>
        <Button
          variant="outline"
          size="sm"
          onClick={onFile}
          disabled={backfill.status === 'filing' || backfill.status === 'filed'}
        >
          File it for me…
        </Button>
      </div>
      {backfill.status === 'filed' && (
        <p className="mt-1 text-xs text-text-muted">Case filed: {backfill.caseId}. AWS answers in the Support Center.</p>
      )}
      {backfill.status === 'subscription-required' && (
        <p className="mt-1 text-xs text-warning">
          This account&apos;s support plan doesn&apos;t include API access. Paste the request into the Support Center form instead.
        </p>
      )}
      {backfill.status === 'error' && <p className="mt-1 text-xs text-negative">Couldn&apos;t file it: {backfill.message}</p>}
      {backfill.status === 'idle' && (
        <p className="mt-1 text-xs text-text-muted">
          Filing it for you uses the {profile} profile and a Business, Enterprise On-Ramp or Enterprise support plan; you confirm before it&apos;s sent.
        </p>
      )}
    </li>
  );
}

/** `costgoblin-billing-` and six random letters and digits: bucket names are
 *  global, so a fixed default would collide with someone else's. */
export function proposedBucketName(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => alphabet.charAt(b % alphabet.length)).join('');
  return `costgoblin-billing-${suffix}`;
}

export type CreateExportsAnswers = Pick<Extract<WizardStep, { step: 'aws-create' }>, 'bucketName' | 'hourly' | 'costOptimization' | 'serviceRoleExists'>;

const CHECKBOX_LABEL = 'grid grid-cols-[auto_1fr] items-start gap-x-2 rounded-lg border border-border bg-bg-tertiary/20 px-3 py-2 cursor-pointer';

/** The one-click AWS setup (docs/aws-one-click-setup-design.md): the wizard
 *  saves a CloudFormation template with these answers baked in, someone with
 *  admin rights creates the stack, and the config gets the stack's paths. */
export function CreateExportsStep({ state, onChange, onSave, onQuickCreateOpened, onFileBackfill, onDone, onBack }: Readonly<{
  state: Extract<WizardStep, { step: 'aws-create' }>;
  onChange: (answers: Partial<CreateExportsAnswers>) => void;
  onSave: () => void;
  onQuickCreateOpened: () => void;
  onFileBackfill: () => void;
  onDone: () => void;
  onBack: () => void;
}>) {
  const nameValid = isValidS3BucketName(state.bucketName);
  const { save } = state;
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">Create your AWS exports</h2>
        <p className="text-sm text-text-secondary mt-1">
          One CloudFormation stack creates the bucket and its lifecycle rules, the FOCUS 1.2 exports CostGoblin reads,
          and a read-only policy for CostGoblin.
        </p>
        <p className="text-xs text-text-muted mt-0.5">
          It is created in us-east-1 by someone with admin rights in the account that owns the billing data, usually the management account.
        </p>
        <p className="text-xs text-text-muted mt-0.5">
          AWS allows two FOCUS 1.2 exports per account, and the stack adds one (two with hourly): if the account already has some, go back and pick their bucket instead.
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="cg-create-bucket" className="text-xs text-text-muted">Bucket name</label>
        <input
          id="cg-create-bucket"
          type="text"
          value={state.bucketName}
          onChange={(e) => { onChange({ bucketName: e.target.value }); }}
          spellCheck={false}
          className="h-9 rounded-md border border-border bg-bg-primary px-3 font-mono text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent"
        />
        {!nameValid && (
          <p className="text-xs text-negative">Use 3 to 63 lowercase letters, digits, dots or hyphens, starting and ending with a letter or digit.</p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor="cg-create-hourly" className={CHECKBOX_LABEL}>
          <input id="cg-create-hourly" type="checkbox" checked={state.hourly} onChange={() => { onChange({ hourly: !state.hourly }); }} className="mt-0.5 accent-accent" />
          <span className="text-sm text-text-primary">Also export hourly data</span>
          <span className="col-start-2 block text-xs text-text-muted">For intraday drill-down. It is the large export.</span>
        </label>
        <label htmlFor="cg-create-coh" className={CHECKBOX_LABEL}>
          <input id="cg-create-coh" type="checkbox" checked={state.costOptimization} onChange={() => { onChange({ costOptimization: !state.costOptimization }); }} className="mt-0.5 accent-accent" />
          <span className="text-sm text-text-primary">Also export Cost Optimization Hub recommendations</span>
          <span className="col-start-2 block text-xs text-text-muted">
            Enable it first, or the stack fails:{' '}
            <a href={COST_MANAGEMENT_PREFERENCES_URL} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-accent-hover">
              Cost Management preferences
            </a>{' '}
            → Cost Optimization Hub tab (in a management account, include all member accounts).
          </span>
        </label>
        {state.costOptimization && (
          <label htmlFor="cg-create-role" className={`${CHECKBOX_LABEL} ml-6`}>
            <input id="cg-create-role" type="checkbox" checked={state.serviceRoleExists} onChange={() => { onChange({ serviceRoleExists: !state.serviceRoleExists }); }} className="mt-0.5 accent-accent" />
            <span className="text-sm text-text-primary">This account already has the Data Exports service role</span>
            <span className="col-start-2 block text-xs text-text-muted">It does if a Cost Optimization Hub export was ever created in it.</span>
          </label>
        )}
      </div>

      <ol className="flex flex-col gap-2 text-sm text-text-secondary list-decimal pl-5">
        {state.hostedTemplateUrl !== null && (
          <li>
            {nameValid ? (
              <a
                href={exportsStackQuickCreateUrl(state.hostedTemplateUrl, {
                  bucketName: state.bucketName, hourly: state.hourly,
                  costOptimization: state.costOptimization, serviceRole: !state.serviceRoleExists,
                })}
                target="_blank"
                rel="noopener noreferrer"
                onClick={onQuickCreateOpened}
                className="text-accent underline underline-offset-2 hover:text-accent-hover"
              >
                Open the prefilled stack in CloudFormation
              </a>
            ) : (
              <span className="text-text-muted">Open the prefilled stack in CloudFormation</span>
            )}, check the answers, acknowledge the IAM resources and create the stack. Without access to that link, save
            the template and upload it instead:
          </li>
        )}
        <li>
          <Button onClick={onSave} disabled={!nameValid || save.status === 'saving'} variant="outline" size="sm">Save the template…</Button>
          {save.status === 'saved' && <span className="ml-2 text-xs text-text-muted break-all">Saved to {save.path}</span>}
          {save.status === 'error' && <span className="ml-2 text-xs text-negative">Couldn&apos;t save it: {save.message}</span>}
        </li>
        <li>
          <a href={CLOUDFORMATION_CREATE_URL} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-accent-hover">
            Open CloudFormation in us-east-1
          </a>, choose <span className="text-text-primary">Create stack → With new resources → Upload a template file</span>,
          pick the saved file, acknowledge the IAM resources and create the stack.
        </li>
        <li>
          Attach the stack&apos;s <span className="font-mono text-xs text-text-primary">ReadAccessPolicyArn</span> output to the role or user
          the <span className="text-text-primary">{state.profile}</span> profile reads with.
        </li>
        <BackfillRequestItem profile={state.profile} hourly={state.hourly} backfill={state.backfill} onFile={onFileBackfill} />
      </ol>
      <p className="text-xs text-text-muted">
        AWS delivers the first data within about a day, sometimes up to 72 hours. Until then there is nothing to sync.
      </p>

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        {/* Only once these answers reached CloudFormation, saved or through the
            prefilled link: the config gets their paths, so they must be the
            stack's too. */}
        <Button onClick={onDone} disabled={!nameValid || (save.status !== 'saved' && !state.quickCreateOpened)} className="bg-accent hover:bg-accent-hover text-white px-8">
          I’ve created the stack
        </Button>
      </div>
    </div>
  );
}

/** An export whose File versioning is "Create new": sync reads Parquet only
 *  directly in a partition folder, and this layout puts none there. */
function createsNewFiles(state: Extract<WizardStep, { step: 'browse' }>): boolean {
  return state.isBillingExport && state.fileVersioning === 'create-new';
}

/** Why the browse step can't use this folder even though it is an export,
 *  shown as the confirm button's label; undefined when it can. */
function unusableExportReason(state: Extract<WizardStep, { step: 'browse' }>): string | undefined {
  if (state.detectedType === 'cur-legacy') return 'CUR 2.0 not supported';
  if (createsNewFiles(state)) return 'Export must overwrite its files';
  return undefined;
}

export function BrowseStep({ state, onNavigate, onConfirm, onSkip, onBack, onRetry }: Readonly<{
  state: Extract<WizardStep, { step: 'browse' }>;
  onNavigate: (prefix: string) => void;
  onConfirm: () => void;
  onSkip?: (() => void) | undefined;
  onBack: () => void;
  /** Re-lists the current folder. The browse step can fail on an expired token
   *  or an s3:ListBucket denial that struck between the bucket step and here;
   *  without this the only way on was ← Back. */
  onRetry: () => void;
}>) {
  const sourceLabel = SOURCE_LABELS[state.source];
  const selectableLabel = state.isBillingExport ? 'Use this location' : 'Select an export folder';
  const unusableReason = unusableExportReason(state);
  const newFilePerRefresh = createsNewFiles(state);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">{sourceLabel.title}</h2>
        <p className="text-sm text-text-secondary mt-1">Navigate to the folder containing <code className="text-text-primary">data/</code> and <code className="text-text-primary">metadata/</code></p>
        <p className="text-xs text-text-muted mt-0.5">{sourceLabel.description}</p>
      </div>

      <AwsCredentialErrorPanel error={state.error} profile={state.profile} onRetry={onRetry} />

      {/* Breadcrumb */}
      <div className="flex items-center gap-1 text-xs font-mono text-text-muted flex-wrap">
        <button
          type="button"
          onClick={() => { onNavigate(''); }}
          className="hover:text-accent transition-colors"
        >
          {state.bucket}
        </button>
        {state.path.map((seg, i) => (
          // Keyed by the full path, not the segment: folder names repeat
          // (focus/focus/daily), and duplicate keys let React swap the two
          // crumbs' click handlers on re-render.
          <span key={state.path.slice(0, i + 1).join('/')} className="flex items-center gap-1">
            <span>/</span>
            <button
              type="button"
              onClick={() => { onNavigate(state.path.slice(0, i + 1).join('/') + '/'); }}
              className="hover:text-accent transition-colors"
            >
              {seg}
            </button>
          </span>
        ))}
      </div>

      {state.isBillingExport && state.detectedType === 'cost-optimization' && state.source !== 'costOptimization' && (
        <div className="rounded-lg border border-warning/50 bg-warning-muted px-4 py-3">
          <p className="text-sm font-medium text-warning">Data type mismatch</p>
          <p className="text-xs text-warning mt-0.5">
            This looks like a Cost Optimization report, not a billing export. Continue anyway?
          </p>
        </div>
      )}
      {state.isBillingExport && state.detectedType !== 'cost-optimization' && state.detectedType !== 'unknown' && state.detectedType !== 'cur-legacy' && state.source === 'costOptimization' && (
        <div className="rounded-lg border border-warning/50 bg-warning-muted px-4 py-3">
          <p className="text-sm font-medium text-warning">Data type mismatch</p>
          <p className="text-xs text-warning mt-0.5">
            This looks like a billing export, not a Cost Optimization export. Continue anyway?
          </p>
        </div>
      )}
      {state.detectedType === 'cur-legacy' && (
        <div className="rounded-lg border border-negative/50 bg-negative-muted px-4 py-3">
          <p className="text-sm font-medium text-negative">This is a CUR 2.0 export — CostGoblin reads FOCUS 1.2</p>
          <p className="text-xs text-text-secondary mt-0.5">
            The manifest here lists CUR 2.0 columns (<code className="text-text-primary">line_item_*</code>).
            CostGoblin&apos;s data schema is FOCUS 1.2, so this export can&apos;t be ingested.
          </p>
          <p className="text-xs text-text-muted mt-1">
            In the AWS console, open <span className="text-text-secondary">Billing and Cost Management → Data Exports → Create export</span>,
            pick the <span className="text-text-secondary">FOCUS 1.2</span> table (not CUR 2.0), export as Parquet to a fresh prefix,
            and point CostGoblin at that prefix instead.
          </p>
        </div>
      )}
      {newFilePerRefresh && (
        <div className="rounded-lg border border-negative/50 bg-negative-muted px-4 py-3">
          <p className="text-sm font-medium text-negative">This export creates a new file on every refresh</p>
          <p className="text-xs text-text-secondary mt-0.5">
            Its File versioning is set to <span className="text-text-primary">Create new data export file</span>, so AWS writes each
            refresh into a folder of its own, which CostGoblin doesn&apos;t read. Nothing would sync.
          </p>
          <p className="text-xs text-text-muted mt-1">
            In <span className="text-text-secondary">Billing and Cost Management → Data Exports</span>, open this export, choose
            {' '}<span className="text-text-secondary">Edit</span> and set File versioning to
            {' '}<span className="text-text-secondary">Overwrite existing data export file</span>. Deliveries land in the right place
            from the export&apos;s next refresh (up to a day); data delivered before the switch stays in its own folders and is skipped.
          </p>
        </div>
      )}
      {state.isBillingExport && !newFilePerRefresh && state.detectedType !== 'cur-legacy' && !(state.detectedType === 'cost-optimization' && state.source !== 'costOptimization') && !(state.detectedType !== 'cost-optimization' && state.detectedType !== 'unknown' && state.source === 'costOptimization') && (
        <div className="rounded-lg border border-accent/40 bg-accent/5 px-4 py-3">
          <p className="text-sm font-medium text-accent">
            {state.detectedType === 'cost-optimization' ? 'Cost Optimization report detected' : 'FOCUS billing export detected'}
          </p>
          <p className="text-xs text-text-secondary mt-0.5">
            Found <code className="text-text-primary">data/</code> and <code className="text-text-primary">metadata/</code> folders
          </p>
        </div>
      )}

      {state.isBillingExport && state.missingColumns.length > 0 && (
        <div className="rounded-lg border border-negative/50 bg-negative-muted px-4 py-3">
          <p className="text-sm font-medium text-negative">Missing required columns</p>
          <p className="text-xs text-text-secondary mt-0.5">
            {state.missingColumns.join(', ')}
          </p>
          <p className="text-xs text-text-muted mt-1">
            CostGoblin needs these columns. Check your FOCUS 1.2 Data Export configuration in the AWS Console.
          </p>
        </div>
      )}

      {state.loading ? (
        <div className="flex items-center justify-center py-6">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-border border-t-accent" />
          <span className="ml-2 text-sm text-text-secondary">Loading...</span>
        </div>
      ) : (
        <div className="flex flex-col gap-1 max-h-48 overflow-y-auto">
          {state.prefixes.map(prefix => {
            const isSpecial = prefix === 'data' || prefix === 'metadata';
            return (
              <button
                key={prefix}
                type="button"
                onClick={() => { onNavigate(state.prefix + prefix + '/'); }}
                className={[
                  'flex items-center gap-2 rounded-lg border px-4 py-2 text-left text-sm transition-colors',
                  isSpecial
                    ? 'border-accent/30 bg-accent/5 text-accent'
                    : 'border-border bg-bg-tertiary/20 text-text-primary hover:bg-bg-tertiary/40',
                ].join(' ')}
              >
                <span className="text-text-muted">📁</span>
                <span className="font-mono text-xs">{prefix}/</span>
              </button>
            );
          })}
          {state.prefixes.length === 0 && state.error.length === 0 && (
            <p className="text-sm text-text-muted text-center py-4">No subfolders found</p>
          )}
        </div>
      )}

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        <div className="flex items-center gap-3">
          {onSkip !== undefined && (
            <button type="button" onClick={onSkip} className="text-xs text-text-muted hover:text-text-secondary underline underline-offset-2">Skip</button>
          )}
          <Button
            onClick={onConfirm}
            disabled={!state.isBillingExport || unusableReason !== undefined}
            className="bg-accent hover:bg-accent-hover text-white px-8"
          >
            {unusableReason ?? selectableLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
