import type { FocusFolderCheck } from '@costgoblin/core/browser';
import { DEFAULT_RETENTION_DAYS, FOCUS_FOLDER_PATH_RULE, isFocusFolderPath } from '@costgoblin/core/browser';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button.js';
import { useCostApi } from '../hooks/use-cost-api.js';
import { firstFreeProviderName, providerNameError } from './setup-provider-name.js';

/** Which tile opened the step. Azure gets the steps to download its export;
 *  both write the same `focus` provider. */
export type FocusVendor = 'azure' | 'other';

const AZURE_EXPORT_DOCS = 'https://learn.microsoft.com/azure/cost-management-billing/costs/tutorial-improved-exports';

const DEFAULT_NAME: Readonly<Record<FocusVendor, string>> = { azure: 'azure-main', other: 'focus-main' };

/** Issues listed in full before the rest are counted. */
const MAX_ISSUES_SHOWN = 4;

type CheckState =
  | { readonly status: 'idle' }
  | { readonly status: 'checking'; readonly folder: string }
  | { readonly status: 'done'; readonly folder: string; readonly result: FocusFolderCheck };

export interface FocusFolderStepProps {
  readonly vendor: FocusVendor;
  /** The folder a configured provider reads, when the step reopens on it. */
  readonly initialFolder?: string | undefined;
  /** The provider being reconfigured: its name is not editable. */
  readonly fixedName?: string | undefined;
  /** Whether a taken name is refused (adding a provider) or reused. */
  readonly checkTaken: boolean;
  readonly takenNames: readonly string[];
  /** The window the provider being replaced keeps, if any. */
  readonly existingRetentionDays?: number | undefined;
  readonly retentionOptions: readonly { readonly days: number; readonly label: string }[];
  readonly onDone: () => void;
  readonly onBack?: (() => void) | undefined;
}

function periodSpan(periods: readonly { readonly period: string }[]): string {
  const newest = periods[0]?.period ?? '';
  const oldest = periods.at(-1)?.period ?? '';
  return newest === oldest ? newest : `${oldest} to ${newest}`;
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

/** What to expect of a folder that is not billed in US dollars alone, said
 *  before the first sync. The app shows a workspace in the currency its files
 *  bill in, and converts one that mixes currencies only where each export
 *  carries its exchange rate, which a folder of FOCUS files does not. */
function currencyNote(currencies: readonly string[]): string | null {
  const [only] = currencies;
  if (only === undefined || (currencies.length === 1 && only === 'USD')) return null;
  if (currencies.length === 1) {
    return `These files are billed in ${only}, and are shown in it. CostGoblin cannot convert them: `
      + 'beside a source billed in another currency, totals add the amounts as they are, under a notice that says so.';
  }
  return `These files are billed in ${currencies.join(', ')}. CostGoblin cannot convert them: `
    + 'totals add the amounts as they are, under a notice that says so.';
}

function IssueList({ issues }: Readonly<{ issues: readonly string[] }>) {
  if (issues.length === 0) return null;
  const hidden = issues.length - MAX_ISSUES_SHOWN;
  return (
    <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
      {issues.slice(0, MAX_ISSUES_SHOWN).map(issue => (
        <li key={issue} className="break-words text-xs text-text-muted">{issue}</li>
      ))}
      {hidden > 0 && <li className="text-xs text-text-muted">And {plural(hidden, 'more file')} left out.</li>}
    </ul>
  );
}

function CheckResult({ check }: Readonly<{ check: CheckState }>) {
  if (check.status === 'idle') return null;
  if (check.status === 'checking') {
    return (
      <output className="flex items-center gap-2 rounded-lg border border-border bg-bg-tertiary/20 px-4 py-3">
        <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-border border-t-accent motion-reduce:animate-none" />
        <span className="text-sm text-text-secondary">Reading the folder…</span>
      </output>
    );
  }
  const { result } = check;
  if (!result.ok) {
    return (
      <div className="rounded-lg border border-negative bg-negative-muted px-4 py-3" role="alert">
        <p className="break-words text-sm font-medium text-negative">{result.error}</p>
        <IssueList issues={result.issues} />
      </div>
    );
  }
  const rows = result.periods.reduce((sum, p) => sum + p.rows, 0);
  const note = currencyNote(result.currencies);
  return (
    <output className="block rounded-lg border border-border bg-bg-tertiary/20 px-4 py-3">
      <p className="text-sm font-medium text-text-primary">FOCUS data found</p>
      <p className="mt-0.5 text-sm text-text-secondary">
        {plural(result.periods.length, 'billing period')} ({periodSpan(result.periods)}), {plural(rows, 'row')} in {plural(result.fileCount, 'file')}
      </p>
      {note !== null && <p className="mt-1.5 text-xs text-warning">{note}</p>}
      <IssueList issues={result.issues} />
    </output>
  );
}

/** The one step of a `focus` provider's setup: pick the folder, see what it
 *  holds, name the source, save. */
export function FocusFolderStep({ vendor, initialFolder, fixedName, checkTaken, takenNames, existingRetentionDays, retentionOptions, onDone, onBack }: Readonly<FocusFolderStepProps>) {
  const api = useCostApi();
  const [folder, setFolder] = useState(initialFolder ?? '');
  const [check, setCheck] = useState<CheckState>({ status: 'idle' });
  // Null until the user types one: the default is derived, so it follows the
  // taken names when they arrive after mount.
  const [typedName, setTypedName] = useState<string | null>(null);
  const [pickedRetention, setPickedRetention] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  // A slow answer for a folder the user has since replaced must not land.
  const checkToken = useRef(0);

  const name = fixedName ?? typedName ?? firstFreeProviderName(DEFAULT_NAME[vendor], takenNames);
  const nameError = fixedName === undefined ? providerNameError(name, checkTaken, takenNames) : null;
  const retentionDays = pickedRetention ?? existingRetentionDays ?? DEFAULT_RETENTION_DAYS.daily;
  // A hand-tuned window that isn't one of the presets still shows, pressed.
  const options = retentionOptions.some(opt => opt.days === retentionDays)
    ? retentionOptions
    : [...retentionOptions, { days: retentionDays, label: `${String(retentionDays)} days` }].sort((x, y) => x.days - y.days);

  const trimmed = folder.trim();
  const pathValid = isFocusFolderPath(trimmed);
  const checked = check.status === 'done' && check.folder === trimmed && check.result.ok;

  function runCheck(target: string): void {
    const token = ++checkToken.current;
    setCheck({ status: 'checking', folder: target });
    api.checkFocusFolder(target)
      .catch((err: unknown): FocusFolderCheck => ({ ok: false, error: err instanceof Error ? err.message : String(err), issues: [] }))
      .then((result) => {
        if (checkToken.current === token) setCheck({ status: 'done', folder: target, result });
      })
      .catch(() => undefined);
  }

  // Reopened on a configured provider: say at once what its folder holds now.
  const runCheckRef = useRef(runCheck);
  runCheckRef.current = runCheck;
  useEffect(() => {
    if (initialFolder !== undefined && isFocusFolderPath(initialFolder)) runCheckRef.current(initialFolder);
    const tokens = checkToken;
    return () => { tokens.current += 1; };
  }, [initialFolder]);

  function handleChoose(): void {
    setPickError(null);
    api.pickFocusFolder().then((picked) => {
      if (picked === null) return;
      setFolder(picked);
      runCheck(picked);
    }).catch((err: unknown) => {
      setPickError(err instanceof Error ? err.message : String(err));
    });
  }

  function handleFolderChange(value: string): void {
    setFolder(value);
    // The answer on screen was for another folder.
    checkToken.current += 1;
    setCheck({ status: 'idle' });
  }

  function handleSave(): void {
    if (!checked || nameError !== null || saving) return;
    setSaving(true);
    setSaveError(null);
    api.writeConfig({ providerName: name, type: 'focus', profile: '', dailyBucket: trimmed, retentionDays })
      .then(onDone)
      .catch((err: unknown) => {
        setSaving(false);
        setSaveError(err instanceof Error ? err.message : String(err));
      });
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-semibold text-text-primary">{vendor === 'azure' ? 'Azure cost export' : 'FOCUS files'}</h2>
        {vendor === 'azure' ? (
          <p className="mt-1 text-sm text-text-secondary">
            CostGoblin reads a Cost Management export you have downloaded to this computer. In the Azure portal, create a
            {' '}<span className="text-text-primary">Cost and usage details (FOCUS)</span> export, as Parquet or CSV, then download its folder from the storage
            account, with Azure Storage Explorer or <code className="text-text-primary">azcopy</code>.
            {' '}<a href={AZURE_EXPORT_DOCS} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-accent-hover">How to create the export</a>
          </p>
        ) : (
          <p className="mt-1 text-sm text-text-secondary">
            Point CostGoblin at a folder of FOCUS 1.2 cost and usage files from any vendor:
            {' '}<code className="text-text-primary">.parquet</code>, <code className="text-text-primary">.csv</code> or <code className="text-text-primary">.csv.gz</code>, in any folder layout.
          </p>
        )}
        <p className="mt-1 text-xs text-text-muted">
          The files stay where they are. Each sync reads the folder again, so new months you add to it are picked up.
          {vendor === 'azure' && ' Syncing straight from Blob Storage is not available yet.'}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="focus-folder" className="text-sm text-text-secondary">Folder</label>
        <div className="flex gap-2">
          <input
            id="focus-folder"
            value={folder}
            onChange={(e) => { handleFolderChange(e.target.value); }}
            // `isComposing`: the Enter that commits an IME composition is not a submit.
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && pathValid) runCheck(trimmed); }}
            placeholder="/Users/me/exports/azure"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={trimmed.length > 0 && !pathValid}
            aria-describedby={trimmed.length > 0 && !pathValid ? 'focus-folder-error' : undefined}
            className="h-9 min-w-0 flex-1 rounded-md border border-border bg-bg-primary px-3 font-mono text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent aria-invalid:border-negative"
          />
          <Button variant="outline" onClick={handleChoose}>Choose…</Button>
          <Button variant="outline" disabled={!pathValid || check.status === 'checking'} onClick={() => { runCheck(trimmed); }}>Check</Button>
        </div>
        {trimmed.length > 0 && !pathValid && (
          <p id="focus-folder-error" className="text-xs text-negative">Enter {FOCUS_FOLDER_PATH_RULE}.</p>
        )}
        {pickError !== null && <p className="text-xs text-negative" role="alert">{pickError}</p>}
      </div>

      <CheckResult check={check.status !== 'idle' && check.folder === trimmed ? check : { status: 'idle' }} />

      {checked && (
        <div className="rounded-lg border border-border bg-bg-tertiary/20 px-4 py-3">
          <label htmlFor="focus-provider-name" className="text-xs uppercase tracking-wider text-text-muted">Provider name</label>
          {fixedName === undefined ? (
            <>
              <input
                id="focus-provider-name"
                value={name}
                onChange={(e) => { setTypedName(e.target.value); }}
                placeholder={`e.g. ${DEFAULT_NAME[vendor]}`}
                spellCheck={false}
                className="mt-1 w-full rounded-md border border-border bg-bg-primary px-2.5 py-1 font-mono text-sm text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
              {nameError !== null && name.length > 0
                ? <p className="mt-1 text-xs text-negative">{nameError}</p>
                : <p className="mt-1 text-xs text-text-muted">Names this billing source — it becomes the data folder and the Provider dimension value.</p>}
            </>
          ) : (
            <p id="focus-provider-name" className="mt-0.5 break-all font-mono text-sm text-text-primary">{fixedName}</p>
          )}
          <fieldset aria-label="Retention" className="m-0 mt-2.5 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0">
            <span aria-hidden="true" className="mr-1 text-xs text-text-muted">Keep</span>
            {options.map(opt => (
              <button
                key={opt.days}
                type="button"
                aria-pressed={retentionDays === opt.days}
                onClick={() => { setPickedRetention(opt.days); }}
                className={[
                  'rounded-md px-2 py-0.5 text-xs font-medium transition-colors',
                  retentionDays === opt.days
                    ? 'bg-accent text-bg-primary'
                    : 'bg-bg-tertiary/50 text-text-secondary hover:text-text-primary',
                ].join(' ')}
              >
                {opt.label}
              </button>
            ))}
          </fieldset>
        </div>
      )}

      {saveError !== null && (
        <div className="rounded-lg border border-negative bg-negative-muted px-4 py-3" role="alert">
          <p className="text-sm font-medium text-negative">Couldn&apos;t save your configuration</p>
          <p className="mt-0.5 break-words text-xs text-text-secondary">{saveError}</p>
        </div>
      )}

      <div className="flex items-center justify-between pt-2">
        {onBack === undefined
          ? <span />
          : <button type="button" onClick={onBack} className="text-sm text-text-muted hover:text-text-secondary">← Back</button>}
        <Button
          onClick={handleSave}
          disabled={!checked || saving || nameError !== null}
          className="bg-accent px-8 text-white hover:bg-accent-hover"
        >
          {saving ? 'Saving...' : 'Complete Setup'}
        </Button>
      </div>
    </div>
  );
}

/** Azure's mark, as published: see `AwsMark` (`setup-aws.tsx`) for where the
 *  three marks come from and why the icon form. */
export function AzureMark(): React.JSX.Element {
  return (
    <svg viewBox="0 0 96 96" className="h-8 w-8" aria-hidden="true">
      <defs>
        {/* Ids are namespaced: this component can render beside other inlined
            SVGs, and a bare "a"/"b"/"c" would collide across documents. */}
        <linearGradient id="cg-azure-body" x1="-1032.172" x2="-1059.213" y1="145.312" y2="65.426" gradientTransform="matrix(1 0 0 -1 1075 158)" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#114a8b" />
          <stop offset="1" stopColor="#0669bc" />
        </linearGradient>
        <linearGradient id="cg-azure-shade" x1="-1023.725" x2="-1029.98" y1="108.083" y2="105.968" gradientTransform="matrix(1 0 0 -1 1075 158)" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopOpacity=".3" />
          <stop offset=".071" stopOpacity=".2" />
          <stop offset=".321" stopOpacity=".1" />
          <stop offset=".623" stopOpacity=".05" />
          <stop offset="1" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="cg-azure-fold" x1="-1027.165" x2="-997.482" y1="147.642" y2="68.561" gradientTransform="matrix(1 0 0 -1 1075 158)" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3ccbf4" />
          <stop offset="1" stopColor="#2892df" />
        </linearGradient>
      </defs>
      <path fill="url(#cg-azure-body)" d="M33.338 6.544h26.038l-27.03 80.087a4.152 4.152 0 0 1-3.933 2.824H8.149a4.145 4.145 0 0 1-3.928-5.47L29.404 9.368a4.152 4.152 0 0 1 3.934-2.825z" />
      <path fill="#0078d4" d="M71.175 60.261h-41.29a1.911 1.911 0 0 0-1.305 3.309l26.532 24.764a4.171 4.171 0 0 0 2.846 1.121h23.38z" />
      <path fill="url(#cg-azure-shade)" d="M33.338 6.544a4.118 4.118 0 0 0-3.943 2.879L4.252 83.917a4.14 4.14 0 0 0 3.908 5.538h20.787a4.443 4.443 0 0 0 3.41-2.9l5.014-14.777 17.91 16.705a4.237 4.237 0 0 0 2.666.972H81.24L71.024 60.261l-29.781.007L59.47 6.544z" />
      <path fill="url(#cg-azure-fold)" d="M66.595 9.364a4.145 4.145 0 0 0-3.928-2.82H33.648a4.146 4.146 0 0 1 3.928 2.82l25.184 74.62a4.146 4.146 0 0 1-3.928 5.472h29.02a4.146 4.146 0 0 0 3.927-5.472z" />
    </svg>
  );
}
