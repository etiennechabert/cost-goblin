import type { ProviderConfig } from '@costgoblin/core/browser';
import { DEFAULT_READER_ACCOUNT_ID, GCP_PROJECT_ID_RULES, gcsTiersOverlap, isGcpBucketListDeniedMessage, isGcpCredentialError, isGcpImpersonationError, isGcpNetworkError, isValidGcpProjectId, resolveReaderInput, SERVICE_ACCOUNT_EMAIL_RULE } from '@costgoblin/core/browser';
import { Check, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button.js';
import { GcloudLoginButton, RetryButton } from '../components/sso-login-button.js';
import { SOURCE_LABELS, ManualEntry, CHECKED_TIER_LABELS, GRID_LABEL } from './setup-wizard-shared.js';
import type { DataSource, GcpReaderCheck, WizardStep } from './setup-wizard-shared.js';

/** The setup wizard's Google Cloud steps: the reader to impersonate, the
 *  project, the bucket and folder the exporter writes, and the access card
 *  the Confirm step shows. The shell (`setup-wizard.tsx`) holds the state and
 *  moves between them. */

/** Google Cloud's mark, as published: see `AwsMark` (`setup-aws.tsx`) for
 *  where the three marks come from and why the icon form. */
export function GcpMark(): React.JSX.Element {
  return (
    <svg viewBox="0 0 34 30" className="h-8 w-8" aria-hidden="true">
      <path fill="#EA4335" d="M21.85,7.41l1,0,2.85-2.85.14-1.21A12.81,12.81,0,0,0,5,9.6a1.55,1.55,0,0,1,1-.06l5.7-.94s.29-.48.44-.45a7.11,7.11,0,0,1,9.73-.74Z" />
      <path fill="#4285F4" d="M29.76,9.6a12.84,12.84,0,0,0-3.87-6.24l-4,4A7.11,7.11,0,0,1,24.5,13v.71a3.56,3.56,0,1,1,0,7.12H17.38l-.71.72v4.27l.71.71H24.5A9.26,9.26,0,0,0,29.76,9.6Z" />
      <path fill="#34A853" d="M10.25,26.49h7.12v-5.7H10.25a3.54,3.54,0,0,1-1.47-.32l-1,.31L4.91,23.63l-.25,1A9.21,9.21,0,0,0,10.25,26.49Z" />
      <path fill="#FBBC05" d="M10.25,8A9.26,9.26,0,0,0,4.66,24.6l4.13-4.13a3.56,3.56,0,1,1,4.71-4.71l4.13-4.13A9.25,9.25,0,0,0,10.25,8Z" />
    </svg>
  );
}

const GCP_EXPORTER_DOCS = 'https://github.com/etiennechabert/cost-goblin/tree/main/scripts/gcp-focus-exporter';

/** The website's Google Cloud onboarding guide; the hash opens its modal. */
const GCP_SETUP_GUIDE = 'https://costgoblin.com/#get-started-gcp';

/** The reader field's help line for what was typed. */
function readerHelp(input: ReturnType<typeof resolveReaderInput>): string {
  switch (input.kind) {
    case 'invalid':
      return `Use an account name like ${DEFAULT_READER_ACCOUNT_ID}, or ${SERVICE_ACCOUNT_EMAIL_RULE}.`;
    case 'needs-project':
      return 'Completed with @<the project you pick>.iam.gserviceaccount.com — the account the setup guide creates. Your Google account needs the Service Account Token Creator role on it. Clear it to read as yourself.';
    case 'address':
    case 'none':
      return 'Your Google account needs the Service Account Token Creator role on it. Leave blank to read as yourself.';
  }
}

/** The collapsed reader line: who the browse and the sync will read as, for
 *  what is typed so far. Undefined for an invalid reader, whose field is open
 *  with its error instead. */
function readerSummary(input: ReturnType<typeof resolveReaderInput>): string | undefined {
  switch (input.kind) {
    case 'invalid':
      return undefined;
    case 'none':
      return 'your own Google account';
    case 'needs-project':
      return `${input.accountId} in the project you pick`;
    case 'address':
      return input.address;
  }
}

/**
 * Step 2b — GCP: which project holds the export, then into browse-and-pick.
 *
 * Project first, because everything after it is scoped to one: GCS has no
 * account-wide bucket list, and a bare reader name is completed with the
 * project (`<name>@<project>.iam.gserviceaccount.com`). Typing the ID is the
 * primary path — the documented least-privilege account can't list its own
 * project, and an organisation's thousands of projects make the list slow and
 * useless — with the `gcloud projects list` picker one click away for anyone
 * who would rather choose.
 *
 * The read-only service account almost always stays the default the setup
 * guide creates, so it is one line showing who CostGoblin will read as,
 * resolved live against the typed project, with the field behind "Change".
 * The field starts open when it holds anything but that default (a
 * reconfigured provider's own reader, a cleared one, or an invalid value), and
 * never closes on its own once open — collapsing would hide what is being
 * edited. Hand-editing survives as the escape hatch for setups the wizard
 * can't browse at all.
 */
export function GcpIntroStep({ state, reader, listingAccount, onReaderChange, onBrowse, onProjectId, onScaffold, onDone, onBack }: Readonly<{
  state: Extract<WizardStep, { step: 'gcp' }>;
  /** The read-only service account to browse and sync as: a full address,
   *  or a bare account name completed with the project; '' for none. */
  reader: string;
  /** See `GcpReaderDenied`. */
  listingAccount: string | undefined;
  onReaderChange: (reader: string) => void;
  /** Opens the `gcloud projects list` picker. */
  onBrowse: () => void;
  /** Continue with the typed project ID: checks the reader, then its buckets. */
  onProjectId: (projectId: string) => void;
  onScaffold: () => void;
  onDone: () => void;
  onBack: () => void;
}>) {
  const [projectId, setProjectId] = useState('');
  // The rule is shown after a submit attempt or on blur, not while a valid
  // ID is still being typed through invalid prefixes (see `ManualEntry`).
  const [attempted, setAttempted] = useState(false);
  const trimmedProject = projectId.trim();
  const projectValid = isValidGcpProjectId(trimmedProject);
  const projectInvalid = attempted && trimmedProject.length > 0 && !projectValid;

  // Resolved against the project as soon as one is valid, so the line shows
  // the exact address the browse will impersonate.
  const readerInput = resolveReaderInput(reader, projectValid ? trimmedProject : undefined);
  const readerInvalid = readerInput.kind === 'invalid';
  // The picker path resolves later, against the project picked there.
  const readerNameInvalid = resolveReaderInput(reader, undefined).kind === 'invalid';
  const checking = state.check?.status === 'checking';
  const canContinue = projectValid && !readerInvalid && !checking;
  const denial = readerDenialFor(state.check, readerInput, trimmedProject);

  // A latch, adjusted during render: opens for a non-default or invalid value
  // (including one prefilled after mount), and is never cleared here — typing
  // the default back must not collapse the field out from under the cursor.
  const needsReaderField = reader.trim() !== DEFAULT_READER_ACCOUNT_ID || readerInvalid;
  const [readerOpen, setReaderOpen] = useState(needsReaderField);
  if (needsReaderField && !readerOpen) setReaderOpen(true);
  // "Change" disappears once the field opens, so focus moves into the field
  // rather than falling back to the document.
  const [focusReader, setFocusReader] = useState(false);
  const readerFieldRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusReader) return;
    readerFieldRef.current?.focus();
    setFocusReader(false);
  }, [focusReader]);

  const submit = (): void => {
    if (canContinue) onProjectId(trimmedProject);
    else setAttempted(true);
  };
  const summary = readerSummary(readerInput);

  return (
    <div className="flex flex-col items-center gap-5 text-center">
      <span className="text-2xl font-bold text-accent tracking-wider">Set up from Google Cloud</span>
      {/* The prerequisites (exporter deploy, sign-in, what the credential can
          reach) live in the website guide, which approvers read anyway — the
          wizard stays a picker, short enough for its panels to fit. */}
      <p className="text-text-secondary text-sm max-w-md">
        CostGoblin reads the billing export your exporter writes to Cloud Storage. First time?
        Follow the{' '}
        <a
          href={GCP_SETUP_GUIDE}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent underline underline-offset-2 hover:text-accent-hover"
        >
          Google Cloud setup guide
        </a>, then enter the project that holds your export.
      </p>
      <div className="flex w-full max-w-md flex-col gap-1.5 text-left">
        <label htmlFor="gcp-project-id" className="text-sm text-text-secondary">
          Google Cloud project
        </label>
        <input
          id="gcp-project-id"
          value={projectId}
          onChange={(e) => { setProjectId(e.target.value); }}
          onBlur={() => { setAttempted(true); }}
          // `isComposing`: the Enter that commits an IME composition is not a submit.
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit(); }}
          placeholder="my-billing-project"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={projectInvalid}
          aria-describedby={projectInvalid ? 'gcp-project-id-error' : undefined}
          className="h-9 rounded-md border border-border bg-bg-primary px-3 font-mono text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent aria-invalid:border-negative"
        />
        {projectInvalid && (
          <p id="gcp-project-id-error" className="text-xs text-negative">
            {`${GCP_PROJECT_ID_RULES} — the ID, not the project's display name.`}
          </p>
        )}
        <button
          type="button"
          onClick={onBrowse}
          disabled={readerNameInvalid}
          className="self-start text-xs text-accent underline underline-offset-2 hover:text-accent-hover disabled:cursor-not-allowed disabled:text-text-muted disabled:no-underline"
        >
          Choose from my projects
        </button>

        <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {summary !== undefined && (
            <p className="text-xs text-text-muted break-all">
              Reads as <span className="font-mono text-text-secondary">{summary}</span>
            </p>
          )}
          {!readerOpen && (
            <button
              type="button"
              aria-expanded={false}
              aria-controls="gcp-reader-field"
              onClick={() => { setReaderOpen(true); setFocusReader(true); }}
              className="text-xs text-accent underline underline-offset-2 hover:text-accent-hover"
            >
              Change
            </button>
          )}
        </div>
        {denial !== undefined && (
          <GcpReaderDenied reader={denial.reader} project={denial.project} listingAccount={listingAccount} message={denial.message} />
        )}
        <div id="gcp-reader-field" hidden={!readerOpen} className="flex flex-col gap-1.5">
          <label htmlFor="gcp-reader" className="text-xs text-text-muted">
            Read-only service account
          </label>
          <input
            id="gcp-reader"
            ref={readerFieldRef}
            type="text"
            value={reader}
            onChange={(e) => { onReaderChange(e.target.value); }}
            placeholder="costgoblin-reader or name@project.iam.gserviceaccount.com"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={readerInvalid}
            aria-describedby="gcp-reader-help"
            className="h-9 rounded-md border border-border bg-bg-primary px-3 font-mono text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <p id="gcp-reader-help" className={readerInvalid ? 'text-xs text-negative' : 'text-xs text-text-muted'}>
            {readerHelp(readerInput)}
          </p>
        </div>
      </div>
      <div className="flex w-full max-w-xs flex-col gap-3">
        <Button onClick={submit} disabled={!canContinue} className="bg-accent hover:bg-accent-hover text-white">
          {checking ? 'Checking access…' : 'Continue'}
        </Button>
        <button
          type="button"
          onClick={onScaffold}
          className="text-xs text-text-muted hover:text-text-secondary underline underline-offset-2"
        >
          {state.scaffolded ? 'Open the config folder again' : 'Write the config by hand instead'}
        </button>
        {state.error !== '' && <p className="text-xs text-negative break-words">{state.error}</p>}
        {state.scaffolded && (
          <>
            <p className="text-text-muted text-xs">
              Edit <span className="text-text-primary">costgoblin.yaml</span> — set{' '}
              <span className="text-text-primary">sync.daily.bucket</span> to the folder your
              exporter writes to. The config is read at startup, so CostGoblin restarts when you
              continue.
            </p>
            <Button variant="outline" onClick={onDone}>
              I&apos;ve saved it — restart
            </Button>
          </>
        )}
      </div>
      <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">
        ← Back
      </button>
    </div>
  );
}

/** `name@project.iam.gserviceaccount.com` → `name`: the project is on screen
 *  beside it, and the full address wraps the one-line messages. */
export function accountName(address: string): string {
  return address.split('@')[0] ?? address;
}

/** The intro's reader refusal, while the field and project still say what it
 *  was checked against — an edit to either makes it stale. */
function readerDenialFor(
  check: GcpReaderCheck | undefined,
  input: ReturnType<typeof resolveReaderInput>,
  project: string,
): Extract<GcpReaderCheck, { status: 'denied' }> | undefined {
  if (check?.status !== 'denied' || input.kind !== 'address') return undefined;
  return check.reader === input.address && check.project === project ? check : undefined;
}

/** The impersonation refusal in one line. IAM answers a missing account and a
 *  missing Token Creator grant identically, so the line names both; the
 *  rewritten message — the grant command and the raw denial — is one click
 *  away. */
function GcpReaderDenied({ reader, project, listingAccount, message, onRetry }: Readonly<{
  reader: string;
  project: string | undefined;
  /** The account the reader is minted from — bucket access (ADC) — when the
   *  "Signed in as" panel knows it isn't gcloud's, the account it shows:
   *  "your Google account" would point at the shown one, which may well hold
   *  the grant. Undefined otherwise, where those words can't mislead. */
  listingAccount: string | undefined;
  message: string;
  /** The bucket step's re-list; the intro's Continue already re-checks. */
  onRetry?: (() => void) | undefined;
}>) {
  return (
    <div role="alert" className="text-left">
      <p className="text-xs text-negative break-words">
        Can&apos;t read as <code>{accountName(reader)}</code> — it doesn&apos;t exist
        {project === undefined ? '' : <> in <code>{project}</code></>}, or{' '}
        {listingAccount === undefined ? 'your Google account' : <code>{listingAccount}</code>} lacks
        the Token Creator role on it.
      </p>
      <details className="mt-1">
        <summary className="text-xs text-text-muted cursor-pointer hover:text-text-secondary">Details</summary>
        <p className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[11px] text-text-muted">{message}</p>
      </details>
      {onRetry !== undefined && <div className="mt-2"><RetryButton onRetry={onRetry} /></div>}
    </div>
  );
}

/** Whether a sign-in would fix this error.
 *
 *  Delegates to core's `isGcpCredentialError` — the same predicate the sync
 *  uses — rather than keeping a second message list here. The local copy had
 *  already drifted, missing `invalid_rapt`, "Your credentials are invalid" and
 *  "does not have any valid credentials", so a Workspace user hitting reauth
 *  saw a raw OAuth string and no sign-in button on the one screen that exists
 *  to offer it.
 *
 *  `GCLOUD_CLI_NOT_FOUND` is excluded: the login button cannot run a CLI that
 *  is not installed. So is `GCLOUD_PROJECTS_TIMEOUT`: across thousands of
 *  projects the listing is simply slow, and a sign-in cannot make it faster. */
function isGcpAuthError(message: string): boolean {
  if (message.length === 0 || message.includes('GCLOUD_CLI_NOT_FOUND') || message.includes(GCLOUD_PROJECTS_TIMEOUT)) return false;
  // gcloud tells an offline user to `gcloud auth login`; a sign-in can't fix it.
  if (isGcpNetworkError(new Error(message))) return false;
  return isGcpCredentialError(new Error(message))
    || message.includes('do not currently have an active account');
}

/** Sentinel the project-listing handler returns when `gcloud projects list`
 *  outlives its ceiling. Mirrors the desktop handler's literal. */
export const GCLOUD_PROJECTS_TIMEOUT = 'GCLOUD_PROJECTS_TIMEOUT';

/** Error panel shared by the three GCP steps. `GCLOUD_CLI_NOT_FOUND` is a
 *  sentinel the handlers return rather than a message worth showing. */
export function GcpError({ message, mode, onRetry }: Readonly<{
  message: string;
  mode: 'adc' | 'cli';
  /** Re-runs the step's own listing/browse call — each GCP step passes its
   *  loader, since a sign-in that succeeds in the browser leaves this panel
   *  showing a stale error the renderer never learns to drop. */
  onRetry: () => void;
}>) {
  if (message.length === 0) return null;
  const missingCli = message.includes('GCLOUD_CLI_NOT_FOUND');
  const timedOut = message.includes(GCLOUD_PROJECTS_TIMEOUT);
  const retryAction = isGcpAuthError(message) ? (
    <GcloudLoginButton mode={mode} onRetry={onRetry} />
  ) : (
    <div className="mt-2"><RetryButton onRetry={onRetry} /></div>
  );
  return (
    <div className="rounded-lg border border-negative bg-negative-muted px-4 py-3" role="alert">
      {/* `break-words` is load-bearing: GCP appends an IAM Troubleshooter URL
          with no break opportunity in it, and `whitespace-pre-wrap` alone let
          that one token run straight out of the panel and across the window. */}
      <p className="text-sm text-negative whitespace-pre-wrap break-words">
        {missingCli && 'The Google Cloud CLI (gcloud) is not installed — CostGoblin needs it to list your projects and download the export.'}
        {timedOut && (
          <>
            Listing your projects timed out. In an organisation with many projects that is expected —
            enter the project ID instead. If gcloud is waiting to re-authenticate, run{' '}
            <code>gcloud auth login</code> in a terminal, then Retry.
          </>
        )}
        {!missingCli && !timedOut && message}
      </p>
      {/* Every branch gets a way to re-run the step. Gating the retry on the
          sign-in branch alone left the failures a sign-in CANNOT fix — a
          project-level IAM denial, a dropped connection — with no way forward
          but ← Back, which is the dead end this panel exists to remove. */}
      {missingCli ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <a
            href="https://cloud.google.com/sdk/docs/install"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-accent underline underline-offset-2 hover:text-accent-hover"
          >
            Install the gcloud CLI
          </a>
          <RetryButton onRetry={onRetry} />
        </div>
      ) : retryAction}
    </div>
  );
}

/** The `storage.buckets.list` denial, explained instead of dumped.
 *
 *  Usually this is the expected outcome of the exporter README's
 *  least-privilege recipe — `objectViewer` on the BUCKET, while enumerating a
 *  project's buckets is a project-level permission. GCP's raw sentence made
 *  that working setup look broken: 400 characters ending in an IAM
 *  Troubleshooter URL, above an empty list, with the remedy one field lower
 *  down, which is exactly where the eye does not go.
 *
 *  What this must NOT do is state that as a diagnosis. The same denial is
 *  returned when the principal has no access to the project at all — live here,
 *  because projects are listed with gcloud's active account and buckets with
 *  ADC, which are routinely different identities. So the copy stays
 *  conditional, and the raw message stays one click away: it names the denied
 *  principal, the only evidence of which identity actually ran.
 *
 *  Retry is kept for the reason `GcpError` states — a project-level IAM denial
 *  is precisely the failure a sign-in cannot fix, and the grant below is
 *  applied in a terminal, so the user needs a way to re-list without losing
 *  the wizard's place. `role="alert"` for the same reason it uses one: this
 *  panel is inserted already-populated, and a polite region added that way is
 *  inconsistently announced. */
export function GcpBucketListDenied({ reader, listingAccount, project, message, detailsOpen, onToggleDetails, onRetry }: Readonly<{
  /** The service account that was refused; undefined for the user's own login. */
  reader: string | undefined;
  /** That login, when it isn't gcloud's account — see `GcpReaderDenied`. */
  listingAccount: string | undefined;
  project: string;
  message: string;
  detailsOpen: boolean;
  onToggleDetails: (open: boolean) => void;
  onRetry: () => void;
}>) {
  const refused = reader === undefined ? listingAccount : accountName(reader);
  return (
    // A status, not an alert: with the recommended read-only service account
    // this denial is the normal path, so it reads as one line pointing at the
    // field below. The raw denial — the only evidence of which principal was
    // refused, since GCP returns the same sentence for "no access at all" —
    // and the grant that fills the dropdown stay one click away. Only the line
    // is the live region (`<output>`, whose role is status), so opening Details
    // announces nothing over it.
    <div>
      <output className="block text-xs text-text-secondary break-words">
        {refused === undefined ? 'Your account' : <code className="text-text-secondary">{refused}</code>}{' '}
        can&apos;t list the buckets in <code className="text-text-secondary">{project}</code> — enter the bucket name below.
      </output>
      <details
        className="mt-1"
        open={detailsOpen}
        onToggle={(e) => { onToggleDetails(e.currentTarget.open); }}
      >
        <summary className="text-xs text-text-muted cursor-pointer hover:text-text-secondary">Details</summary>
        <p className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[11px] text-text-muted">{message}</p>
        <p className="text-xs text-text-muted mt-2">
          To pick from a list instead, grant <code className="text-text-secondary">roles/storage.bucketViewer</code>{' '}
          on <code className="text-text-secondary">{project}</code> to that principal (it then sees every bucket name in
          the project) —{' '}
          <a
            href={GCP_EXPORTER_DOCS}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-2 hover:text-accent-hover"
          >
            command in the exporter README
          </a>{' '}
          — then retry.
        </p>
        <div className="mt-2"><RetryButton onRetry={onRetry} /></div>
      </details>
    </div>
  );
}

/** Typed project ID. Two accounts need it: the documented least-privilege
 *  one, which holds only Token Creator on the read-only reader and so is never
 *  shown its project by `gcloud projects list`; and one in an organisation
 *  with thousands of projects, where that listing is slow or times out. */
function GcpProjectIdEntry({ id, label, prominent, onSubmit }: Readonly<{
  id: string;
  label: string;
  prominent?: boolean | undefined;
  onSubmit: (projectId: string) => void;
}>) {
  return (
    <ManualEntry
      id={id}
      label={label}
      placeholder="my-billing-project"
      actionLabel="Continue"
      isValid={isValidGcpProjectId}
      rules={`${GCP_PROJECT_ID_RULES} — the ID, not the project's display name.`}
      prominent={prominent}
      onSubmit={onSubmit}
    />
  );
}

/** Step 2b-i — which project's buckets to list.
 *
 *  Has no AWS counterpart: S3's ListBuckets is account-wide and takes no
 *  arguments, while `storage.getBuckets()` is project-scoped. */
export function GcpProjectStep({ state, onSelect, onTyped, onManual, onBack, onRetry }: Readonly<{
  state: Extract<WizardStep, { step: 'gcp-project' }>;
  /** A project picked from the listing. */
  onSelect: (projectId: string) => void;
  /** A project ID typed into the entry. */
  onTyped: (projectId: string) => void;
  onManual: () => void;
  onBack: () => void;
  onRetry: () => void;
}>) {
  const [filter, setFilter] = useState('');
  const filtered = state.projects.filter(
    p => filter.length === 0
      || p.name.toLowerCase().includes(filter.toLowerCase())
      || p.projectId.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">Google Cloud project</h2>
        <p className="text-sm text-text-secondary mt-1">Which project holds the bucket your exporter writes to?</p>
        <p className="text-xs text-text-muted mt-1">
          Read from <code className="text-text-secondary">gcloud projects list</code>
        </p>
      </div>

      <GcpError message={state.error} mode="cli" onRetry={onRetry} />

      {/* Above the list, and rendered WHILE the listing runs: across thousands
          of projects it is slow, typing the ID abandons it (the step token
          drops its late result), and a list landing above the field would
          shift Continue out from under a pending click. Not prominent after a
          failed listing — the sync downloads with that same gcloud CLI, so the
          panel's own fix stays the primary action. */}
      <GcpProjectIdEntry
        id="gcp-project-manual"
        label="Project not listed? Enter its ID"
        prominent={state.projects.length === 0 && state.error === ''}
        onSubmit={onTyped}
      />

      {state.loading && (
        <div className="flex items-center justify-center py-8">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-border border-t-accent" />
          <span className="ml-2 text-sm text-text-secondary">Loading projects...</span>
        </div>
      )}
      {!state.loading && state.projects.length === 0 && state.error === '' && (
        <div className="rounded-lg border border-border bg-bg-tertiary/30 px-4 py-4">
          <p className="text-sm text-text-secondary">No Google Cloud projects found</p>
          <p className="text-xs text-text-muted mt-1">
            Expected for a least-privilege account — one whose only grant is Token Creator on the
            read-only reader can&apos;t list the project — so type the project ID above. Otherwise,
            check which account gcloud has active (<code className="text-text-secondary">gcloud auth list</code>).
            Granting your account <code className="text-text-secondary">roles/browser</code> on the
            project would list it here instead.
          </p>
        </div>
      )}
      {!state.loading && state.projects.length > 0 && (
        <>
          {state.projects.length > 5 && (
            <input
              type="text"
              value={filter}
              onChange={(e) => { setFilter(e.target.value); }}
              placeholder="Filter projects..."
              className="h-9 rounded-md border border-border bg-bg-primary px-3 text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
            />
          )}
          <div className="flex flex-col gap-1 max-h-64 overflow-y-auto">
            {filtered.map(project => (
              <button
                key={project.projectId}
                type="button"
                onClick={() => { onSelect(project.projectId); }}
                className={[
                  'flex flex-col rounded-lg border px-4 py-2.5 text-left transition-colors',
                  state.selected === project.projectId
                    ? 'border-accent bg-accent-muted text-accent'
                    : 'border-border bg-bg-tertiary/20 text-text-primary hover:bg-bg-tertiary/40',
                ].join(' ')}
              >
                <span className="text-sm">{project.name}</span>
                <span className="font-mono text-xs text-text-muted">{project.projectId}</span>
              </button>
            ))}
            {filtered.length === 0 && (
              <p className="text-sm text-text-muted text-center py-4">No projects match that filter</p>
            )}
          </div>
        </>
      )}

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        <button
          type="button"
          onClick={onManual}
          className="text-xs text-text-muted hover:text-text-secondary underline underline-offset-2"
        >
          Write the config by hand instead
        </button>
      </div>
    </div>
  );
}

/** Step 2b-ii — pick the bucket. Sister of `BucketStep`, against GCS. */
export function GcpBucketStep({ state, reader, listingAccount, onSelect, onSkip, onBack, onRetry }: Readonly<{
  state: Extract<WizardStep, { step: 'gcp-bucket' }>;
  /** Who the listing ran as — the full address, or undefined for the ADC login. */
  reader: string | undefined;
  /** See `GcpReaderDenied`. */
  listingAccount: string | undefined;
  onSelect: (bucket: string) => void;
  onSkip?: (() => void) | undefined;
  onBack: () => void;
  onRetry: () => void;
}>) {
  const [filter, setFilter] = useState('');
  // Survives a re-list along with the rest of this component's state: Retry and
  // the hourly→daily Back both keep `step` at 'gcp-bucket', so React reuses the
  // element. Lifted out of the panel for exactly that reason — the panel itself
  // unmounts whenever `error` clears mid-request, which collapsed the
  // disclosure on every attempt of the retry loop it tells the user to run.
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Applied only while its input is on screen. `filter` outlives the input,
  // which renders above 5 buckets — so a filter typed against a long list kept
  // hiding a short one after a re-list, with no box left to clear it.
  const filterVisible = state.buckets.length > 5;
  const filtering = filterVisible && filter.length > 0;
  const filtered = filtering
    ? state.buckets.filter(b => b.name.toLowerCase().includes(filter.toLowerCase()))
    : state.buckets;
  const sourceLabel = SOURCE_LABELS[state.source];
  // Only a listing can be denied, and only a project can be listed.
  const deniedProject = state.project !== null && isGcpBucketListDeniedMessage(state.error) ? state.project.id : null;
  let errorPanel: React.JSX.Element;
  if (deniedProject !== null) {
    errorPanel = (
      <GcpBucketListDenied
        reader={reader}
        listingAccount={listingAccount}
        project={deniedProject}
        message={state.error}
        detailsOpen={detailsOpen}
        onToggleDetails={setDetailsOpen}
        onRetry={onRetry}
      />
    );
  } else if (reader !== undefined && isGcpImpersonationError(new Error(state.error))) {
    // The project picker reaches here without the intro's reader check.
    errorPanel = (
      <GcpReaderDenied reader={reader} project={state.project?.id} listingAccount={listingAccount} message={state.error} onRetry={onRetry} />
    );
  } else {
    errorPanel = <GcpError message={state.error} mode="adc" onRetry={onRetry} />;
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">{sourceLabel.title}</h2>
        <p className="text-sm text-text-secondary mt-1">{sourceLabel.description}</p>
        <p className="text-xs text-text-muted mt-0.5">
          {state.project === null
            ? 'Enter the Cloud Storage bucket name'
            : <>Select the Cloud Storage bucket in <code className="text-text-secondary">{state.project.id}</code></>}
        </p>
      </div>

      {errorPanel}

      {state.loading ? (
        <div className="flex items-center justify-center py-8">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-border border-t-accent" />
          <span className="ml-2 text-sm text-text-secondary">Loading buckets...</span>
        </div>
      ) : (
        <>
          {filterVisible && (
            <input
              type="text"
              value={filter}
              onChange={(e) => { setFilter(e.target.value); }}
              placeholder="Filter buckets..."
              className="h-9 rounded-md border border-border bg-bg-primary px-3 text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
            />
          )}
          {/* Hidden wholesale when the listing was forbidden. "No buckets
              found" reads as "your export is missing" when the listing was
              merely refused, and guarding only that line left this container
              rendered with no children — still a flex item, so it doubled the
              gap between the panel above and the manual-entry field below. */}
          {deniedProject === null && (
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
              {filtered.length === 0 && (
                <p className="text-sm text-text-muted text-center py-4">
                  {filtering ? 'No buckets match that filter' : 'No buckets found'}
                </p>
              )}
            </div>
          )}
        </>
      )}

      {/* Typing the name skips the enumeration entirely — the escape hatch for
          a reader that can browse objects but not enumerate buckets.
          `GcpBucketListDenied` explains that above whenever it applies, so this
          label stays neutral: the alternative wording diagnosed a permissions
          problem, and it rendered for a dropped connection and for a project
          that genuinely has no buckets just as readily as for a real denial. */}
      <ManualEntry
        id="gcs-bucket-manual"
        label="Or enter a bucket name directly"
        placeholder="my-focus-export"
        actionLabel="Browse"
        isValid={(name) => name.length > 0}
        onSubmit={onSelect}
      />

      <div className="flex items-center justify-between pt-2">
        <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>
        {onSkip !== undefined && (
          <button type="button" onClick={onSkip} className="text-xs text-text-muted hover:text-text-secondary underline underline-offset-2">Skip</button>
        )}
      </div>
    </div>
  );
}

/** Step 2b-iii — walk the bucket to the tier folder.
 *
 *  The `tier-parent` verdict is the point of this screen. Pointing a provider
 *  at the exporter's PREFIX rather than a tier folder under it makes the daily
 *  tier list the hourly shards too — the sync has a bespoke error for it, and
 *  this refuses the selection before the user can make it. */
export function GcpBrowseStep({ state, conflictsWith, onNavigate, onRetry, onConfirm, onSkip, onBack }: Readonly<{
  state: Extract<WizardStep, { step: 'gcp-browse' }>;
  /** A tier location already collected in this run that this one must not
   *  overlap — the daily path, while browsing for hourly. */
  conflictsWith?: string | undefined;
  onNavigate: (prefix: string) => void;
  /** Re-browse the current folder after a failure. Separate from
   *  `onNavigate` because a retry — usually right after a sign-in — must
   *  also re-read the "Signed in as" panel, and plain navigation must not. */
  onRetry: () => void;
  onConfirm: () => void;
  onSkip?: (() => void) | undefined;
  onBack: () => void;
}>) {
  const sourceLabel = SOURCE_LABELS[state.source];
  const isExport = state.folder.kind === 'export';
  // `validateGcpSync` rejects overlapping tiers at load time, so allowing the
  // selection here would write a config the app then refuses to start on.
  // Gated on `isExport`, because `gcsTiersOverlap` is symmetric containment:
  // every ANCESTOR of the other tier's path matches it too. Ungated, the
  // browse opened on a red "already used" banner at the bucket root and kept
  // it up — beside the contradictory "go one level deeper" banner — all the
  // way down to the folder the user was being sent to.
  const overlaps = isExport
    && conflictsWith !== undefined
    && conflictsWith.length > 0
    && gcsTiersOverlap(`gs://${state.bucket}/${state.prefix}`, conflictsWith);
  const selectable = isExport && state.hasParquet && !overlaps;
  // The tier whose folder this one would overlap: `conflictsWith` is the
  // hourly path while browsing for daily.
  const otherTier = state.source === 'hourly' ? 'daily' : 'hourly';

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">{sourceLabel.title}</h2>
        <p className="text-sm text-text-secondary mt-1">
          Navigate to the <code className="text-text-primary">{state.source}</code> folder your exporter writes to
        </p>
        <p className="text-xs text-text-muted mt-0.5">{sourceLabel.description}</p>
      </div>

      {/* Breadcrumb */}
      <div className="flex items-center gap-1 text-xs font-mono text-text-muted flex-wrap">
        <button type="button" onClick={() => { onNavigate(''); }} className="hover:text-accent transition-colors">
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

      <GcpError message={state.error} mode="adc" onRetry={onRetry} />

      {state.folder.kind === 'tier-parent' && (
        <div className="rounded-lg border border-warning/50 bg-warning-muted px-4 py-3">
          <p className="text-sm font-medium text-warning">This is the parent folder — go one level deeper</p>
          <p className="text-xs text-warning mt-0.5">
            It holds {state.folder.tiers.map(t => `${t}/`).join(' and ')}. Pointing a provider here would make
            the {state.source} tier read every tier&apos;s files.{' '}
            {state.folder.tiers.includes(state.source)
              ? <>Open <code className="text-text-primary">{state.source}/</code> to select it.</>
              : <>This exporter publishes no {state.source} tier — deploy it with{' '}
                <code className="text-text-primary">TIERS=daily,hourly</code> if you want one, or skip this tier.</>}
          </p>
        </div>
      )}

      {state.truncated && (
        <div className="rounded-lg border border-warning/50 bg-warning-muted px-4 py-3">
          <p className="text-sm font-medium text-warning">Showing the first folders only</p>
          <p className="text-xs text-warning mt-0.5">
            This location has more subfolders than CostGoblin lists at once. If the export folder
            isn&apos;t here, write the config by hand instead.
          </p>
        </div>
      )}

      {overlaps && (
        <div className="rounded-lg border border-negative/50 bg-negative-muted px-4 py-3">
          <p className="text-sm font-medium text-negative">Already used by the {otherTier} tier</p>
          <p className="text-xs text-text-secondary mt-0.5">
            Each tier needs its own folder — reading one folder as both would sync the same rows
            twice and make the intraday views show daily grain. Pick the exporter&apos;s{' '}
            <code className="text-text-primary">{state.source}/</code> folder{onSkip === undefined ? '.' : ', or skip this tier.'}
          </p>
        </div>
      )}

      {isExport && !overlaps && !state.hasParquet && (
        <div className="rounded-lg border border-negative/50 bg-negative-muted px-4 py-3">
          <p className="text-sm font-medium text-negative">No Parquet files in this export yet</p>
          <p className="text-xs text-text-secondary mt-0.5">
            The period folders exist but hold no shards — the exporter has been deployed but hasn&apos;t
            finished a run. Wait for it to complete, then come back.
          </p>
        </div>
      )}

      {selectable && state.folder.kind === 'export' && (
        <div className="rounded-lg border border-accent/40 bg-accent/5 px-4 py-3">
          <p className="text-sm font-medium text-accent">FOCUS export detected</p>
          <p className="text-xs text-text-secondary mt-0.5">
            Found {state.folder.periods.length} billing{' '}
            {state.folder.periods.length === 1 ? 'period' : 'periods'} ({state.folder.periods[0]}
            {state.folder.periods.length > 1 ? ` – ${String(state.folder.periods[state.folder.periods.length - 1])}` : ''})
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
            const isTier = prefix === 'daily' || prefix === 'hourly';
            return (
              <button
                key={prefix}
                type="button"
                onClick={() => { onNavigate(state.prefix + prefix + '/'); }}
                // Explicit name: the folder emoji would otherwise land in the
                // accessible name, and the tier hint above renders the same
                // `daily/` string, so a name of its own is what makes this
                // button unambiguous to a screen reader.
                aria-label={`Open folder ${prefix}`}
                className={[
                  'flex items-center gap-2 rounded-lg border px-4 py-2 text-left text-sm transition-colors',
                  isTier
                    ? 'border-accent/30 bg-accent/5 text-accent'
                    : 'border-border bg-bg-tertiary/20 text-text-primary hover:bg-bg-tertiary/40',
                ].join(' ')}
              >
                <span className="text-text-muted" aria-hidden="true">📁</span>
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
        {/* Shown only once a folder is an export: a disabled placeholder read
            as a step the user was missing, while the fix is to navigate. */}
        <div className="flex items-center gap-3">
          {onSkip !== undefined && (
            <button type="button" onClick={onSkip} className="text-xs text-text-muted hover:text-text-secondary underline underline-offset-2">Skip</button>
          )}
          {selectable && (
            <Button onClick={onConfirm} className="bg-accent hover:bg-accent-hover text-white px-8">
              Use this location
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The identity the saved GCP provider's DOWNLOADS will run as, mirroring the
 *  config upsert: the reader this run sends; else — unless the user cleared
 *  it — the reader the replaced entry already has; and that entry's key file
 *  only when no reader is left (the validator refuses both at once). */
export function gcpDownloadIdentity(
  state: Extract<WizardStep, { step: 'confirm'; cloud: 'gcp' }>,
  existing: ProviderConfig | undefined,
): { readonly reader: string | undefined; readonly keyFileProvider: string | undefined } {
  if (state.reader !== '') return { reader: state.reader, keyFileProvider: undefined };
  const replaced = existing?.type === 'gcp' ? existing : undefined;
  const carried = state.clearsReader ? undefined : replaced?.impersonateServiceAccount;
  if (carried !== undefined) return { reader: carried, keyFileProvider: undefined };
  return { reader: undefined, keyFileProvider: replaced?.keyFile === undefined ? undefined : String(replaced.name) };
}

/** Whether the collected GCP folders can be DOWNLOADED, not just browsed:
 *  browsing runs through the Cloud Storage SDK, downloading through `gcloud
 *  storage rsync` as gcloud's own active account — two identities that
 *  routinely differ, so a folder the wizard listed can still 403 on
 *  `storage.objects.get` once the sync runs. Not run for AWS. */
export type DownloadCheck =
  | { readonly status: 'not-needed' }
  | { readonly status: 'checking' }
  | { readonly status: 'ok' }
  | { readonly status: 'failed'; readonly tier: DataSource; readonly error: string };

/** The Confirm step's Google Cloud card: the project, the reader and the
 *  download check as rows of one card, so the three facts about one identity
 *  read together. The check's failure renders through `GcpError` in gcloud-CLI
 *  mode — the download's own credential — so a signed-out gcloud gets its
 *  sign-in button and anything else a Retry. */
export function GcpAccessCard({ project, reader, check, readsAs, onRecheck }: Readonly<{
  project: string | undefined;
  /** '' when the download runs as the gcloud account or a key file. */
  reader: string;
  check: DownloadCheck;
  /** Who the check ran as; named in its row only when no Reads as row does. */
  readsAs: string;
  onRecheck: () => void;
}>) {
  const asWhom = reader === '' ? ` as ${readsAs}` : '';
  return (
    <div className="rounded-lg border border-border bg-bg-tertiary/20 px-4 py-3">
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5">
        {project !== undefined && (
          <>
            <dt className={GRID_LABEL}>Google Cloud project</dt>
            <dd className="m-0 text-sm font-mono text-text-primary break-all">{project}</dd>
          </>
        )}
        {reader !== '' && (
          <>
            <dt className={GRID_LABEL}>Reads as</dt>
            <dd className="m-0 text-sm font-mono text-text-primary break-all">{reader}</dd>
          </>
        )}
        {check.status !== 'not-needed' && (
          <>
            <dt className={GRID_LABEL}>Download check</dt>
            <dd className="m-0 flex items-center gap-1.5 text-sm" aria-live="polite">
              {check.status === 'checking' && (
                <>
                  <Loader2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none text-text-muted" />
                  <span className="text-text-secondary break-words">Checking that gcloud can download the export{asWhom}…</span>
                </>
              )}
              {check.status === 'ok' && (
                <>
                  <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />
                  <span className="text-text-primary break-words">gcloud can download the export{asWhom}</span>
                  <button
                    type="button"
                    onClick={onRecheck}
                    className="ml-auto shrink-0 text-xs text-text-muted underline underline-offset-2 hover:text-text-secondary"
                  >
                    Check again
                  </button>
                </>
              )}
              {check.status === 'failed' && (
                <>
                  <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-negative" />
                  <span className="text-text-secondary break-words">
                    gcloud can&apos;t download the {CHECKED_TIER_LABELS[check.tier]}{asWhom}, so syncing it would fail
                  </span>
                </>
              )}
            </dd>
          </>
        )}
      </dl>
      {check.status === 'failed' && (
        <div className="mt-2"><GcpError message={check.error} mode="cli" onRetry={onRecheck} /></div>
      )}
    </div>
  );
}
