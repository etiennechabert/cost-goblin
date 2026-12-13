import {
  describeGcpImpersonationFailure,
  GCLOUD_ADC_LOGIN_COMMAND,
  GCLOUD_CLI_LOGIN_COMMAND,
  isGcloudCliAccountError,
  isGcloudDownloadFailure,
  isGcpCredentialError,
  isGcpImpersonationError,
  isGcpNetworkError,
  isStringRecord,
  syncGcpSelectedFiles,
} from '@costgoblin/core';
import type { ProviderAuth } from '@costgoblin/core';
import type { WizardProviderConfig } from '../config-upsert.js';
import { asError } from './definition.js';
import type { DesktopSourceDefinition } from './definition.js';
import { bucketTiersSync } from './wizard-sync.js';

/** The credential fields of a gcp entry. The payload's own credential wins.
 *  `impersonateServiceAccount` is authoritative whenever present — '' is the
 *  wizard saying it browsed as the ADC login — so the entry reads as the
 *  identity the wizard browsed with. Absent (a caller that knows nothing of
 *  it), the replaced entry's credentials are carried: rebuilding from the
 *  payload alone silently deleted a hand-written one, and the sync fell back
 *  to plain ADC, 403ing on a bucket granted only to the service account.
 *  Never both: the validator rejects `keyFile` + `impersonateServiceAccount`. */
function credentialFields(wizard: WizardProviderConfig, target: unknown): Record<string, unknown> {
  const carried = (key: string): Record<string, unknown> =>
    isStringRecord(target) && typeof target[key] === 'string' ? { [key]: target[key] } : {};
  if (wizard.keyFile !== undefined && wizard.keyFile.length > 0) return { keyFile: wizard.keyFile };
  const reader = wizard.impersonateServiceAccount;
  if (reader === undefined) return { ...carried('keyFile'), ...carried('impersonateServiceAccount') };
  return reader.length > 0 ? { impersonateServiceAccount: reader } : carried('keyFile');
}

/** A failure as the remedy for it. Each sign-in message ends in a
 *  `Run: <command>` clause (`error-boundary.tsx` splits on it) and names
 *  `GCP credentials` where the toolbar should offer its sign-in button. */
function friendlyError(err: unknown, auth: Extract<ProviderAuth, { kind: 'gcp' }>): Error {
  // First: gcloud wraps an unreachable token endpoint in "Please run:
  // gcloud auth login", and a dropped connection is no sign-in problem.
  if (isGcpNetworkError(err)) {
    return new Error('Couldn\'t reach Google Cloud — this machine has no network route to googleapis.com. Check your connection or VPN, then retry.');
  }
  // BEFORE the ADC check, whose markers this shares. A GCP sync spans two
  // credential stores — the listing SDK reads ADC, `gcloud storage rsync`
  // runs as gcloud's active account — and only re-running the matching one
  // helps. Observed live: with a work account active in gcloud but personal
  // ADC, listing succeeded and the download failed, and the ADC advice would
  // have looped forever.
  if (isGcloudCliAccountError(err)) {
    return new Error(`The gcloud CLI is signed in as a different account than CostGoblin's credentials, or its session expired. Run: ${GCLOUD_CLI_LOGIN_COMMAND}`);
  }
  // An impersonation the IAM side refuses is a missing grant or a wrong
  // reader; the text carries no sign-in marker, since signing in would loop.
  if (isGcpImpersonationError(err) && err instanceof Error) {
    return new Error(describeGcpImpersonationFailure(auth.impersonateServiceAccount, err.message));
  }
  if (isGcpCredentialError(err)) {
    return new Error(`GCP credentials are missing or expired. Run: ${GCLOUD_ADC_LOGIN_COMMAND}`);
  }
  if (isGcloudDownloadFailure(err)) {
    return new Error(`Download from Cloud Storage failed — your GCP session may have expired. Run: ${GCLOUD_ADC_LOGIN_COMMAND} and retry. If it persists, check your network/VPN connection.`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export const gcpDesktopSource = {
  type: 'gcp',
  // A GCP sub-account is a project, as in the scaffolded template.
  accountLabel: 'Project',
  localFolder: false,
  wizardEntry: input => ({
    name: input.wizard.providerName,
    type: 'gcp',
    // Omitted rather than null when blank: absent means Application
    // Default Credentials, which is the documented default.
    ...credentialFields(input.wizard, input.target),
    // `costOptimization` is the one key never carried: the validator rejects
    // it on a gcp entry.
    sync: bucketTiersSync(input, ['costOptimization']),
  }),
  friendlyError: (err, auth) => (auth.kind === 'gcp' ? friendlyError(err, auth) : asError(err)),
  // `createObjectStoreHandle` opens Cloud Storage from the auth.
  inventoryStore: () => undefined,
  accountNames: () => Promise.resolve(new Map()),
  sync: async job => {
    if (job.auth.kind !== 'gcp') throw new Error('A GCP sync needs GCP credentials');
    // `resolveBucketPath` already refuses a cost-optimization bucket for a
    // GCP provider, so this is unreachable — but the tier crosses a thread
    // boundary as loose data, and a wrong tier here would install the rows
    // into the wrong `raw/` directory rather than fail.
    if (job.tier === 'cost-optimization') {
      throw new Error('GCP providers have no Cost Optimization Hub analogue');
    }
    return syncGcpSelectedFiles({
      bucketPath: job.bucketPath,
      expectedDataType: job.tier,
      ...(job.auth.keyFile === undefined ? {} : { keyFile: job.auth.keyFile }),
      ...(job.auth.impersonateServiceAccount === undefined ? {} : { impersonateServiceAccount: job.auth.impersonateServiceAccount }),
      providerName: job.providerName,
      dataDir: job.dataDir,
      files: job.files,
      signal: job.signal,
      onProgress: job.onProgress,
    });
  },
} satisfies DesktopSourceDefinition<'gcp'>;
