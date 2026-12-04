import {
  activeGcloudConfigPath,
  activeGcloudConfiguration,
  adcCredentialsLocation,
  classifyServiceAccountKeyFile,
  emailFromIdToken,
  isPathPlaceholder,
  grantsEmailScope,
  logger,
  parseAdcJson,
  parseGcloudAccount,
  parseJsonObject,
  resolveListingIdentity,
  splitAccounts,
} from '@costgoblin/core';
import { readFile } from 'node:fs/promises';
import type {
  AccountLookupFn,
  AuthorizedUserSecret,
  CostGoblinConfig,
  GcpAccountLookup,
  GcpCredentialFile,
  GcpDownloadIdentity,
  GcpIdentities,
  GcpIdentityResult,
  GcpListingIdentity,
} from '@costgoblin/core';
import type { GcloudCaptureResult } from './gcloud-capture.js';
import { runGcloudCapture } from './gcloud-capture.js';

/** Main-process half of the "Signed in as" panel: the I/O around core's pure
 *  `gcp-identity.ts`. Read-only throughout — it reads credential files and
 *  gcloud's `active_config`, runs one `gcloud config list`, and makes at most
 *  two round trips to Google (a token refresh, then tokeninfo only when the
 *  refresh did not name the account but could have) to name a user. It never
 *  writes gcloud's config, never prints a token, and never returns one: only
 *  emails, configuration names and paths leave this module. */

/** Ceiling on the `gcloud config list` read. It touches no network, but the
 *  CLI can stall on a first-run prompt and the panel must not spin forever. */
const GCLOUD_CONFIG_TIMEOUT_MS = 15_000;

/** Per-request ceiling on naming an ADC user. Enforced by gaxios itself, so
 *  a stalled request is aborted rather than abandoned still running. */
const ACCOUNT_LOOKUP_REQUEST_TIMEOUT_MS = 8_000;

/** Long gcloud failure text is truncated: it lands in a compact panel. */
const MAX_CLI_ERROR_LENGTH = 300;

/** The provider fields that change which identity runs. Undefined is the
 *  wizard's case: no provider exists yet. */
export interface IdentityProviderOptions {
  readonly keyFile?: string | undefined;
  readonly impersonateServiceAccount?: string | undefined;
}

export interface IdentityDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  /** Rejects with an ErrnoException; `ENOENT` means "no such file". */
  readonly readFile: (path: string) => Promise<string>;
  readonly runGcloud: (args: readonly string[]) => Promise<GcloudCaptureResult>;
  readonly lookupEmail: AccountLookupFn;
}

type GcloudState =
  | { readonly kind: 'ok'; readonly account: string | null; readonly configuration: string }
  | { readonly kind: 'cli-missing' }
  | { readonly kind: 'cli-error'; readonly message: string };

function isEnoent(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}

/** Describe one credential file the way the SDK will read it. A missing
 *  ADC file means "not signed in"; a missing key file is a broken config. */
async function describeCredentialFile(file: GcpCredentialFile, deps: IdentityDeps): Promise<GcpListingIdentity> {
  // A value that was not a path (pasted credential JSON) is shown redacted;
  // there is nothing to read.
  if (isPathPlaceholder(file.path)) return { kind: 'unreadable', file };
  let text: string;
  try {
    text = await deps.readFile(file.path);
  } catch (err: unknown) {
    return isEnoent(err) && file.origin !== 'key-file'
      ? { kind: 'not-signed-in', file }
      : { kind: 'unreadable', file };
  }
  if (file.origin === 'key-file') {
    // The listing loads a key file as a service-account key or refuses it
    // (`createGcsStorage`), so it is described by that same reading: any
    // other credential is as unusable as a missing file, and is never used
    // here to name anyone.
    const key = classifyServiceAccountKeyFile(parseJsonObject(text));
    return key.kind === 'service-account' ? { kind: 'service-account', file, email: key.email } : { kind: 'unreadable', file };
  }
  return resolveListingIdentity(parseAdcJson(parseJsonObject(text)), file, deps.lookupEmail);
}

async function readAdc(deps: IdentityDeps): Promise<GcpListingIdentity> {
  const location = adcCredentialsLocation(deps.env, deps.platform);
  return location === null ? { kind: 'not-signed-in', file: null } : describeCredentialFile(location, deps);
}

function truncate(message: string): string {
  return message.length > MAX_CLI_ERROR_LENGTH ? `${message.slice(0, MAX_CLI_ERROR_LENGTH)}…` : message;
}

async function readActiveConfigFile(deps: IdentityDeps): Promise<string | null> {
  const path = activeGcloudConfigPath(deps.env, deps.platform);
  if (path === null) return null;
  try {
    return await deps.readFile(path);
  } catch {
    // Absent until a second configuration is ever created: gcloud then
    // uses `default`, which `activeGcloudConfiguration` falls back to.
    return null;
  }
}

/** gcloud's active account and configuration from ONE spawn:
 *  `config list --format=json` reports env overrides as well as the
 *  configuration file — what a spawned rsync resolves. The configuration's
 *  name is read from disk instead of a second spawn. */
async function readGcloud(deps: IdentityDeps): Promise<GcloudState> {
  const [result, activeConfigFile] = await Promise.all([
    deps.runGcloud(['config', 'list', '--format=json']),
    readActiveConfigFile(deps),
  ]);
  switch (result.kind) {
    case 'missing': return { kind: 'cli-missing' };
    case 'timeout': return { kind: 'cli-error', message: 'Timed out waiting for gcloud.' };
    case 'failed': return { kind: 'cli-error', message: truncate(result.message) };
    case 'exited': break;
  }
  if (result.code !== 0) {
    const text = result.stderr.trim();
    return { kind: 'cli-error', message: truncate(text.length > 0 ? text : `gcloud exited with code ${String(result.code)}`) };
  }
  const account = parseGcloudAccount(result.stdout);
  if (account === undefined) {
    return { kind: 'cli-error', message: 'gcloud printed something other than its configuration. Run `gcloud config list` in a terminal to see what.' };
  }
  return { kind: 'ok', account, configuration: activeGcloudConfiguration(deps.env, activeConfigFile) };
}

/** Share one in-flight run among concurrent callers, and only while it is in
 *  flight: Data Management mounts one panel per GCP provider at once, all
 *  asking about the same machine-wide credentials, but a later Re-check (the
 *  user may just have signed in) must never be served an earlier answer. */
function coalesce<T>(run: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null;
  return () => {
    if (inFlight !== null) return inFlight;
    const started = run();
    inFlight = started;
    const clear = (): void => { if (inFlight === started) inFlight = null; };
    started.then(clear, clear);
    return started;
  };
}

export interface GcpIdentityResolver {
  resolve(provider: IdentityProviderOptions): Promise<GcpIdentities>;
}

export function createGcpIdentityResolver(deps: IdentityDeps): GcpIdentityResolver {
  const gcloud = coalesce(() => readGcloud(deps));
  const adc = coalesce(() => readAdc(deps));
  return {
    async resolve(provider) {
      // A key file drives listing (loaded as a service-account key) and the download
      // (CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE) alike, so ADC is not read —
      // but the download still needs gcloud, so gcloud is asked regardless.
      const { keyFile } = provider;
      const [gcloudState, listing] = await Promise.all([
        gcloud(),
        keyFile === undefined ? adc() : describeCredentialFile({ path: keyFile, origin: 'key-file' }, deps),
      ]);
      let download: GcpDownloadIdentity;
      if (gcloudState.kind !== 'ok') download = gcloudState;
      else if (keyFile !== undefined) download = { kind: 'key-file', path: keyFile, email: listing.kind === 'service-account' ? listing.email : null };
      else download = { kind: 'gcloud', account: gcloudState.account, configuration: gcloudState.configuration };
      // Both halves impersonate the reader, so what is shown and compared
      // above are the accounts it is minted from.
      return {
        listing,
        download,
        reader: provider.impersonateServiceAccount ?? null,
        splitAccounts: splitAccounts(listing, download),
      };
    },
  };
}

/** Name an ADC user: refresh the credential (the same call the Cloud Storage
 *  SDK makes on its first request) and read the email from the id_token the
 *  refresh returns, falling back to tokeninfo. The access token is used only
 *  to ask tokeninfo who it belongs to; neither token leaves this function.
 *  Both routes need an email scope; when the refresh's granted scopes rule it
 *  out the answer is `not-recorded` with no second round trip. */
export async function lookupAuthorizedUserEmail(secret: AuthorizedUserSecret): Promise<GcpAccountLookup> {
  const { UserRefreshClient } = await import('google-auth-library');
  const client = new UserRefreshClient({
    clientId: secret.clientId,
    clientSecret: secret.clientSecret,
    refreshToken: secret.refreshToken,
    transporterOptions: { timeout: ACCOUNT_LOOKUP_REQUEST_TIMEOUT_MS },
  });
  const { token } = await client.getAccessToken();
  const idToken = client.credentials.id_token;
  if (typeof idToken === 'string') {
    const email = emailFromIdToken(idToken);
    if (email !== null) return { status: 'known', email };
  }
  if (grantsEmailScope(client.credentials.scope) === false) return { status: 'unknown', reason: 'not-recorded' };
  if (typeof token !== 'string' || token.length === 0) return { status: 'unknown', reason: 'expired' };
  const info = await client.getTokenInfo(token);
  return typeof info.email === 'string' && info.email.length > 0
    ? { status: 'known', email: info.email }
    : { status: 'unknown', reason: 'not-recorded' };
}

/** The real I/O, for the IPC handler. Synchronous on purpose: the handler
 *  creates its one resolver on first use, and an `await` there would let the
 *  first burst of panels each create their own — defeating the coalescing. */
export function defaultIdentityDeps(): IdentityDeps {
  return {
    env: process.env,
    platform: process.platform,
    readFile: (path) => readFile(path, 'utf8'),
    runGcloud: (args) => runGcloudCapture(args, GCLOUD_CONFIG_TIMEOUT_MS),
    lookupEmail: lookupAuthorizedUserEmail,
  };
}

/** The `data:gcp-identities` handler's body, kept out of `handlers/setup.ts`
 *  so it can be tested without Electron. `rawProvider` arrives over IPC, so
 *  it is narrowed here: a string names a provider whose `keyFile` /
 *  `impersonateServiceAccount` apply;
 *  anything else is the wizard's "no provider yet". */
export async function gcpIdentitiesFor(
  rawProvider: unknown,
  loadConfig: () => Promise<CostGoblinConfig | null>,
  resolver: () => GcpIdentityResolver,
): Promise<GcpIdentityResult> {
  let provider: IdentityProviderOptions = {};
  if (typeof rawProvider === 'string') {
    // The wizard runs before a config exists, so a load failure is only an
    // error when a provider was actually named.
    const config = await loadConfig();
    const named = config?.providers.find(p => String(p.name) === rawProvider);
    if (named === undefined) return { status: 'unavailable', reason: `No provider named "${rawProvider}" is configured.` };
    if (named.type !== 'gcp') return { status: 'unavailable', reason: `"${rawProvider}" is not a Google Cloud provider.` };
    provider = named;
  }
  try {
    return { status: 'ok', identities: await resolver().resolve(provider) };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.info('data:gcp-identities failed', { error: message });
    return { status: 'unavailable', reason: message };
  }
}
