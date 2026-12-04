import type { Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { Storage } from '@google-cloud/storage';
import type { AuthClient, GoogleAuth, JWT, JWTInput } from 'google-auth-library';
import { classifyImpersonatedAdc, classifyServiceAccountKeyFile } from './gcp-adc-classify.js';
import { GCP_KEY_FILE_ERROR_MARKER } from './gcp-credential-errors.js';

/** Listing and reading billing exports never needs write access, so every
 *  client is minted for the narrowest Cloud Storage scope. It has to go on the
 *  credential itself: `@google-cloud/storage` ignores a `scopes` option and
 *  asks for its own hard-coded full_control + cloud-platform. (A user's ADC
 *  refresh token carries the scopes it was consented with whatever is asked,
 *  so for plain ADC this narrows nothing; for key files and impersonation it
 *  does.) */
export const GCS_READ_ONLY_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_only';

/** What the SOURCE credential of an impersonation must carry: minting a token
 *  for another principal is an IAM Credentials API call, which accepts
 *  cloud-platform only. */
const IAM_CREDENTIALS_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

export interface GcsStorageOptions {
  /** The project the wizard's `getBuckets` lists. Bucket-addressed calls
   *  ignore it; it also spares google-auth-library its project-id discovery
   *  (a PATH-resolved `gcloud` exec, then a GCE metadata probe). */
  readonly projectId?: string | undefined;
  /** A service-account JSON key file, which replaces ADC for this client. A
   *  file holding any other kind of credential is refused. */
  readonly keyFile?: string | undefined;
  /** A service account to read AS, minted from the user's own Application
   *  Default Credentials. Per client, so two providers can read with two
   *  different accounts while sharing one machine-wide ADC login. */
  readonly impersonateServiceAccount?: string | undefined;
}

/** `name@<project>.iam.gserviceaccount.com` → `<project>`. Handed to
 *  GoogleAuth only to skip its project-id discovery; the address grammar is
 *  enforced at config load. */
function serviceAccountProject(serviceAccount: string): string | undefined {
  const match = /@([^.@]+)\.iam\.gserviceaccount\.com$/.exec(serviceAccount);
  return match?.[1];
}

const JWT_INPUT_KEYS: readonly (keyof JWTInput)[] = [
  'type', 'client_email', 'private_key', 'private_key_id', 'project_id',
  'client_id', 'client_secret', 'refresh_token', 'quota_project_id', 'universe_domain',
];

function jwtInput(record: Readonly<Record<string, unknown>>): JWTInput {
  const input: JWTInput = {};
  for (const key of JWT_INPUT_KEYS) {
    const value = record[key];
    if (typeof value === 'string') input[key] = value;
  }
  return input;
}

/** The credential every reader is minted from: ADC, unwrapped when it is
 *  itself an impersonation (machines set up with the old
 *  `--impersonate-service-account` ADC recipe). Minting from that wrapper
 *  would ask ITS service account for the right to impersonate this provider's
 *  reader — which nobody grants, and which the resulting denial would blame on
 *  the user. The user's own login underneath is what holds the grant.
 *
 *  The file is read with `classifyImpersonatedAdc`, the same classification
 *  the "Signed in as" panel describes it with. */
async function userSourceClient(adc: GoogleAuth, lib: AuthLibrary): Promise<AuthClient> {
  const client = await adc.getClient();
  const legacy = classifyImpersonatedAdc(adc.jsonContent);
  switch (legacy.kind) {
    case 'not-impersonated':
      return client;
    case 'unusable':
      // `getClient` rejects these itself; kept so a file the panel calls
      // unusable can never be used here.
      throw new Error('Application Default Credentials are an impersonated_service_account file the Cloud Storage SDK cannot use — sign in again with `gcloud auth application-default login`');
    case 'impersonated':
      break;
  }
  if (legacy.source.kind === 'other') {
    throw new Error(`Application Default Credentials impersonate ${legacy.target} from a ${legacy.source.type} credential, which a provider's read-only service account cannot be minted from — sign in with \`gcloud auth application-default login\``);
  }
  // The client GoogleAuth.fromJSON (deprecated in google-auth-library 11) built
  // for these two types, constructed directly: the classification above already
  // decided which one the record is.
  const record = jwtInput(legacy.source.record);
  const source = legacy.source.kind === 'user'
    ? new lib.UserRefreshClient()
    : new lib.JWT({ scopes: [IAM_CREDENTIALS_SCOPE] });
  source.fromJSON(record);
  // Loading the record skips the override `getClient` applies to ADC it loads
  // itself; the mint is billed to this project, so honour it the same way.
  applyQuotaProjectOverride(source);
  return source;
}

/** The `GOOGLE_CLOUD_QUOTA_PROJECT` override `GoogleAuth.getClient` applies to
 *  a credential it loads itself, for one this module loads by hand. */
function applyQuotaProjectOverride(client: AuthClient): void {
  const quotaOverride = process.env['GOOGLE_CLOUD_QUOTA_PROJECT'];
  if (quotaOverride !== undefined && quotaOverride !== '') client.quotaProjectId = quotaOverride;
}

/** A service-account key is a couple of kilobytes. The cap keeps a `keyFile`
 *  naming something else (a device, a log) from being read whole. */
const MAX_KEY_FILE_BYTES = 1024 * 1024;

/** Longest `type` the refusal quotes back: it comes from the file. */
const MAX_QUOTED_TYPE_LENGTH = 64;

/** The key file's text: a regular file of a key's size, or an error naming it.
 *  Checked before it is opened, since opening a FIFO blocks until a writer
 *  comes. A file that is not JSON is reported without V8's parse message,
 *  which quotes the text around the fault: part of a private key, here. */
async function readKeyFile(keyFile: string): Promise<unknown> {
  const failure = (reason: string, cause?: unknown): Error =>
    new Error(`Could not read the ${GCP_KEY_FILE_ERROR_MARKER} ${keyFile}: ${reason}`, { cause });
  const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  let info: Stats;
  try {
    info = await stat(keyFile);
  } catch (err) {
    throw failure(reasonOf(err), err);
  }
  if (!info.isFile()) throw failure('it is not a regular file');
  if (info.size > MAX_KEY_FILE_BYTES) throw failure(`it is larger than a service-account key (${String(info.size)} bytes)`);
  let text: string;
  try {
    text = await readFile(keyFile, 'utf8');
  } catch (err) {
    throw failure(reasonOf(err), err);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    throw failure('it is not valid JSON');
  }
}

/** The client for a provider's `keyFile`, loaded as a service-account key and
 *  nothing else, plus the project the key belongs to.
 *
 *  `GoogleAuth`'s `keyFilename` (deprecated in google-auth-library 11) loads
 *  whatever credential the file describes, `external_account` included, which
 *  can run a command or fetch a URL of the file's choosing. The key file comes
 *  from a config that may have been shared through git, so it is read here and
 *  refused unless it is the service-account key the config field documents.
 *
 *  `GOOGLE_CLOUD_QUOTA_PROJECT` is not applied: `keyFilename` never applied it
 *  (only ADC that GoogleAuth loads itself gets it), nor does the gcloud
 *  download that uses the same key, and on a service account it would bill a
 *  project the account may hold no `serviceusage` permission on. */
async function keyFileClient(keyFile: string, lib: AuthLibrary): Promise<{ readonly client: JWT; readonly projectId: string | undefined }> {
  const key = classifyServiceAccountKeyFile(await readKeyFile(keyFile));
  if (key.kind === 'refused') {
    const quoted = key.type !== null && key.type.length > MAX_QUOTED_TYPE_LENGTH ? `${key.type.slice(0, MAX_QUOTED_TYPE_LENGTH)}…` : key.type;
    const type = quoted === null ? '' : ` (its type is ${quoted})`;
    throw new Error(`The ${GCP_KEY_FILE_ERROR_MARKER} ${keyFile} is not a service-account JSON key${type}. Point keyFile at a key created with \`gcloud iam service-accounts keys create\`, or remove it to use Application Default Credentials.`);
  }
  const client = new lib.JWT({ scopes: [GCS_READ_ONLY_SCOPE] });
  client.fromJSON(jwtInput(key.record));
  return { client, projectId: key.projectId ?? undefined };
}

type AuthLibrary = Pick<typeof import('google-auth-library'), 'Impersonated' | 'JWT' | 'BaseExternalAccountClient' | 'UserRefreshClient'>;

function sameAccount(a: string | null | undefined, b: string): boolean {
  return typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
}

/** `source` itself when it already authenticates AS `target` — a key for that
 *  service account, federation that impersonates it, or (defensively) an
 *  impersonation of it — narrowed to the read-only scope where the client
 *  allows. Null when it is someone else, and `target` must be minted from it.
 *  Asking an account for a token for itself needs Token Creator on itself,
 *  which nobody grants; and it would be a pointless round trip anyway. */
function alreadyActingAs(source: AuthClient, target: string, lib: AuthLibrary): AuthClient | null {
  if (source instanceof lib.Impersonated) {
    return sameAccount(source.getTargetPrincipal(), target) ? source : null;
  }
  if (source instanceof lib.JWT) {
    return sameAccount(source.email, target) ? source.createScoped([GCS_READ_ONLY_SCOPE]) : null;
  }
  if (source instanceof lib.BaseExternalAccountClient) {
    if (!sameAccount(source.getServiceAccountEmail(), target)) return null;
    // Federation asks for these scopes on the impersonation it performs.
    source.scopes = [GCS_READ_ONLY_SCOPE];
    return source;
  }
  return null;
}

/** Build a read-only Cloud Storage client for one provider's identity.
 *
 *  The single place a GCS `Storage` is constructed — the sync's listing half
 *  and the setup wizard's bucket browser both come through here, so the
 *  identity the wizard browses with is the one the sync will list with.
 *
 *  With `impersonateServiceAccount` the client authenticates as that service
 *  account, minted from the user's ADC login — the same model as the download
 *  half's `gcloud storage rsync --impersonate-service-account`. ADC is ONE
 *  file per machine, so carrying the reader per client is what lets two
 *  providers read as two accounts. The user needs
 *  `roles/iam.serviceAccountTokenCreator` on each reader. When ADC already IS
 *  the reader (its key, or federation impersonating it), it is used as it
 *  is rather than asked to mint a token for itself.
 *
 *  Both SDKs are imported lazily so a workspace with no GCP provider never
 *  loads them. */
export async function createGcsStorage(options: GcsStorageOptions): Promise<Storage> {
  const { keyFile, impersonateServiceAccount, projectId } = options;
  if (keyFile !== undefined && impersonateServiceAccount !== undefined) {
    // The validator rejects this pair at config load; re-checked here because
    // the auth crosses a worker-thread boundary as loose data, and a key file
    // silently winning would list as a different identity than the download.
    throw new Error('keyFile and impersonateServiceAccount are mutually exclusive — pick one');
  }

  const [{ Storage }, authLibrary] = await Promise.all([
    import('@google-cloud/storage'),
    import('google-auth-library'),
  ]);
  const { GoogleAuth, Impersonated } = authLibrary;
  const base = projectId === undefined ? {} : { projectId };

  if (keyFile !== undefined) {
    const key = await keyFileClient(keyFile, authLibrary);
    // The key's own project, as `keyFilename` used to supply it, spares the
    // project-id discovery when the config names none.
    const keyProject = projectId ?? key.projectId;
    return new Storage({ ...(keyProject === undefined ? {} : { projectId: keyProject }), authClient: key.client });
  }

  if (impersonateServiceAccount === undefined) {
    const authClient = new GoogleAuth({ ...base, scopes: [GCS_READ_ONLY_SCOPE] });
    return new Storage({ ...base, authClient });
  }

  const sourceProject = projectId ?? serviceAccountProject(impersonateServiceAccount);
  const adc = new GoogleAuth({
    scopes: [IAM_CREDENTIALS_SCOPE],
    ...(sourceProject === undefined ? {} : { projectId: sourceProject }),
  });
  const sourceClient = await userSourceClient(adc, authLibrary);
  const authClient = alreadyActingAs(sourceClient, impersonateServiceAccount, authLibrary) ?? new Impersonated({
    sourceClient,
    targetPrincipal: impersonateServiceAccount,
    targetScopes: [GCS_READ_ONLY_SCOPE],
  });
  return new Storage({ ...base, authClient });
}
