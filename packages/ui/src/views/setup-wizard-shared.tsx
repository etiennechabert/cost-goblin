import type { ConfigBundleSummary, ExportFileVersioning, GcpProject, GcsFolderKind } from '@costgoblin/core/browser';
import { useState } from 'react';
import { Button } from '../components/ui/button.js';
import type { FocusVendor } from './setup-focus-folder.js';

/** The setup wizard's state, one step at a time (`WizardStep`), and the
 *  pieces the shell (`setup-wizard.tsx`) and every source's steps share. Each
 *  source's steps live in a file of their own: `setup-aws.tsx`,
 *  `setup-gcp.tsx`, `setup-focus-folder.tsx`. */


export type DataSource = 'daily' | 'hourly' | 'costOptimization';

/** The tiers the GCP exporter can publish. `costOptimization` is absent by
 *  design — GCP has no Cost Optimization Hub analogue, and `validateGcpSync`
 *  rejects the key outright. */
export type GcpSource = 'daily' | 'hourly';

export const SOURCE_LABELS: Record<DataSource, { title: string; description: string }> = {
  daily: { title: 'Daily FOCUS export', description: 'Main billing data — required' },
  hourly: { title: 'Hourly FOCUS export', description: 'For short-term drill-down and incident analysis' },
  costOptimization: { title: 'Cost Optimization', description: 'RI/SP recommendations and rightsizing suggestions' },
};

/** The project the GCP chain lists buckets in, and how the user supplied it.
 *  Rides on every GCP step so ← Back from the daily bucket step knows where it
 *  came from: a TYPED ID returns to the intro, which holds the typed entry,
 *  rather than starting the `gcloud projects list` the user just skipped. */
export interface GcpProjectChoice { readonly id: string; readonly typed: boolean }
// The GCP steps carry `GcpProjectChoice | null`: null is per-tier Configure on
// a GCP provider, which knows its bucket but no project (the config records
// none, and browsing a bucket needs none). Listing buckets does need one.

/** Continue on the GCP intro proves the reader can be read as before moving
 *  on: the project's bucket listing runs as it, and an impersonation refusal
 *  (no such account in the project, or no Token Creator on it) stays on the
 *  intro, beside the field that names it. Keyed by the reader and project it
 *  ran for, so editing either drops a stale verdict. */
export type GcpReaderCheck =
  | { readonly status: 'checking' }
  | { readonly status: 'denied'; readonly reader: string; readonly project: string; readonly message: string };

/** Filing the backfill support case through the Support API. */
export type BackfillFilingState =
  | { status: 'idle' }
  | { status: 'filing' }
  | { status: 'filed'; caseId: string }
  | { status: 'subscription-required' }
  | { status: 'error'; message: string };

/** Saving the one-click setup's CloudFormation template. */
export type TemplateSaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved'; path: string }
  | { status: 'error'; message: string };

export type WizardStep =
  | { step: 'welcome' }
  | { step: 'start' }
  | { step: 'focus'; vendor: FocusVendor }
  | { step: 'gcp'; scaffolded: boolean; error: string; check?: GcpReaderCheck }
  | { step: 'gcp-project'; projects: readonly GcpProject[]; loading: boolean; selected: string; error: string }
  | { step: 'gcp-bucket'; project: GcpProjectChoice | null; source: GcpSource; buckets: readonly { name: string }[]; loading: boolean; selected: string; error: string }
  | { step: 'gcp-browse'; project: GcpProjectChoice | null; source: GcpSource; bucket: string; prefix: string; prefixes: readonly string[]; loading: boolean; folder: GcsFolderKind; hasParquet: boolean; truncated: boolean; error: string; path: string[] }
  | { step: 'profile'; profiles: string[]; loading: boolean; selected: string }
  | { step: 'bucket'; profile: string; source: DataSource; buckets: { name: string; region: string }[]; loading: boolean; selected: string; error: string }
  | { step: 'beacon'; profile: string; source: DataSource; bucket: string; content: string; summary: ConfigBundleSummary; applying: boolean; error: string }
  | { step: 'aws-create'; profile: string; bucketName: string; hourly: boolean; costOptimization: boolean; serviceRoleExists: boolean; save: TemplateSaveState; backfill: BackfillFilingState; hostedTemplateUrl: string | null; quickCreateOpened: boolean }
  | { step: 'browse'; profile: string; source: DataSource; bucket: string; prefix: string; prefixes: string[]; loading: boolean; isBillingExport: boolean; detectedType: 'daily' | 'hourly' | 'cost-optimization' | 'cur-legacy' | 'unknown'; missingColumns: string[]; fileVersioning: ExportFileVersioning; path: string[]; error: string }
  | { step: 'confirm'; cloud: 'aws'; profile: string; s3Path: string; hourlyPath: string; costOptPath: string }
  | { step: 'confirm'; cloud: 'gcp'; project: GcpProjectChoice | null; reader: string; clearsReader: boolean; s3Path: string; hourlyPath: string; costOptPath: string };

/** A typed value with an action button — the bucket steps' "enter it
 *  directly" escape hatch and the GCP project-ID entry.
 *
 *  The value is trimmed when validated and submitted, never as it is typed: a
 *  per-keystroke trim deletes each space while it is still trailing, so a
 *  display name typed as `billing export` silently became the valid-looking
 *  `billingexport`. The rule is shown after a submit attempt or on blur, not
 *  while a valid value is still being typed through invalid prefixes.
 *
 *  `prominent` when it is the way forward (nothing listed yet): then it gets
 *  the primary button and no divider. */
export function ManualEntry({ id, label, placeholder, actionLabel, isValid, rules, prominent = false, onSubmit }: Readonly<{
  id: string;
  label: string;
  placeholder: string;
  actionLabel: string;
  isValid: (value: string) => boolean;
  /** Shown, once the user has tried, when `isValid` refuses a non-empty value. */
  rules?: string | undefined;
  prominent?: boolean | undefined;
  onSubmit: (value: string) => void;
}>) {
  const [value, setValue] = useState('');
  const [attempted, setAttempted] = useState(false);
  const trimmed = value.trim();
  const valid = isValid(trimmed);
  const invalid = attempted && trimmed.length > 0 && !valid;
  const submit = (): void => {
    if (valid) onSubmit(trimmed);
    else setAttempted(true);
  };

  return (
    <div className={`flex flex-col gap-1.5${prominent ? '' : ' border-t border-border pt-4'}`}>
      <label htmlFor={id} className={prominent ? 'text-sm text-text-secondary' : 'text-xs text-text-muted'}>
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          value={value}
          onChange={(e) => { setValue(e.target.value); }}
          onBlur={() => { setAttempted(true); }}
          // `isComposing`: the Enter that commits an IME composition is not a submit.
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit(); }}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-error` : undefined}
          className="h-9 flex-1 rounded-md border border-border bg-bg-primary px-3 font-mono text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent aria-invalid:border-negative"
        />
        <Button variant={prominent ? 'default' : 'outline'} disabled={!valid} onClick={submit}>
          {actionLabel}
        </Button>
      </div>
      {invalid && rules !== undefined && (
        <p id={`${id}-error`} className="text-xs text-negative">{rules}</p>
      )}
    </div>
  );
}

export const CHECKED_TIER_LABELS: Readonly<Record<DataSource, string>> = {
  daily: 'daily export',
  hourly: 'hourly export',
  costOptimization: 'Cost Optimization data',
};

/** A field label on Confirm's cards. */
export const CARD_LABEL = 'text-xs text-text-muted uppercase tracking-wider';
/** The label column of Confirm's label/value grids. */
export const GRID_LABEL = `${CARD_LABEL} whitespace-nowrap`;
