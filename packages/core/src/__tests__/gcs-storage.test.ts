import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGcpCredentialError, isGcpKeyFileError } from '../sync/gcp-credential-errors.js';
import { GCS_READ_ONLY_SCOPE, createGcsStorage } from '../sync/gcs-storage.js';

/** Both SDKs are replaced wholesale. `Storage` records the options it was
 *  built with. `GoogleAuth` records its options and stands in for Application
 *  Default Credentials: `getClient` hands back `state.adcClient` and
 *  `jsonContent` is the parsed ADC file. `Impersonated` records its options.
 *  `JWT` and `BaseExternalAccountClient` stand in for a key and for
 *  federation, so a source that already IS the reader can be recognised.
 *  `JWT` and `UserRefreshClient` record the credential body their `fromJSON`
 *  loads, the way a legacy file's source is unwrapped. */
const { storageOptions, googleAuthOptions, impersonatedOptions, fromJsonInputs, state, FakeJwt, FakeExternal, FakeImpersonated, FakeUserRefresh } = vi.hoisted(() => {
  const storage: Record<string, unknown>[] = [];
  const googleAuth: Record<string, unknown>[] = [];
  const impersonated: Record<string, unknown>[] = [];
  const fromJson: unknown[] = [];
  const adc: { adcClient: unknown; adcError: Error | undefined; adcFile: unknown } = {
    adcClient: undefined,
    adcError: undefined,
    adcFile: null,
  };
  class Impersonated {
    readonly options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      impersonated.push(options);
    }
    getTargetPrincipal(): string {
      const target = this.options['targetPrincipal'];
      return typeof target === 'string' ? target : '';
    }
  }
  /** Built with an email in these tests, or with `{ scopes }` (the SDK's
   *  options) and then loaded with `fromJSON`. */
  class Jwt {
    email: string | undefined;
    readonly scopes: readonly string[];
    constructor(emailOrOptions: string | { readonly scopes?: readonly string[] } | undefined, scopes: readonly string[] = []) {
      this.email = typeof emailOrOptions === 'string' ? emailOrOptions : undefined;
      this.scopes = typeof emailOrOptions === 'object' ? emailOrOptions.scopes ?? [] : scopes;
    }
    fromJSON(input: Record<string, unknown>): void {
      fromJson.push(input);
      const email = input['client_email'];
      this.email = typeof email === 'string' ? email : undefined;
    }
    createScoped(scopes: readonly string[]): Jwt {
      return new Jwt(this.email, scopes);
    }
  }
  class UserRefresh {
    input: unknown = undefined;
    fromJSON(input: Record<string, unknown>): void {
      fromJson.push(input);
      this.input = input;
    }
  }
  class External {
    scopes: readonly string[] = [];
    readonly serviceAccount: string | null;
    constructor(serviceAccount: string | null) {
      this.serviceAccount = serviceAccount;
    }
    getServiceAccountEmail(): string | null {
      return this.serviceAccount;
    }
  }
  return {
    storageOptions: storage,
    googleAuthOptions: googleAuth,
    impersonatedOptions: impersonated,
    fromJsonInputs: fromJson,
    state: adc,
    FakeJwt: Jwt,
    FakeExternal: External,
    FakeImpersonated: Impersonated,
    FakeUserRefresh: UserRefresh,
  };
});

vi.mock('@google-cloud/storage', () => ({
  Storage: class {
    readonly options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      storageOptions.push(options);
    }
  },
}));

vi.mock('google-auth-library', () => {
  class GoogleAuth {
    readonly options: Record<string, unknown>;
    readonly jsonContent: unknown = state.adcFile;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      googleAuthOptions.push(options);
    }
    getClient(): Promise<unknown> {
      if (state.adcError !== undefined) return Promise.reject(state.adcError);
      return Promise.resolve(state.adcClient);
    }
  }
  return {
    GoogleAuth,
    Impersonated: FakeImpersonated,
    JWT: FakeJwt,
    BaseExternalAccountClient: FakeExternal,
    UserRefreshClient: FakeUserRefresh,
  };
});

const READER_A = 'reader-a@personal-proj.iam.gserviceaccount.com';
const READER_B = 'reader-b@company-proj.iam.gserviceaccount.com';
const IAM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

/** The user's own ADC login — what `gcloud auth application-default login`
 *  (no impersonation flag) produces. */
const userAdc = { kind: 'authorized_user' };

/** An ADC file from the legacy `--impersonate-service-account` recipe. */
function legacyAdcFile(target: string): Record<string, unknown> {
  return {
    type: 'impersonated_service_account',
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${target}:generateAccessToken`,
    source_credentials: { type: 'authorized_user', client_id: 'cid', client_secret: 'secret', refresh_token: 'rt', ignored: 42 },
  };
}

function onlyStorageOptions(): Record<string, unknown> {
  expect(storageOptions).toHaveLength(1);
  const [options] = storageOptions;
  if (options === undefined) throw new Error('Storage was never constructed');
  return options;
}

function authClientOf(options: Record<string, unknown>): Record<string, unknown> {
  const client: unknown = options['authClient'];
  if (typeof client !== 'object' || client === null || !('options' in client)) throw new Error('no recorded authClient');
  const recorded: unknown = client.options;
  if (typeof recorded !== 'object' || recorded === null) throw new Error('authClient options missing');
  return Object.fromEntries(Object.entries(recorded));
}

beforeEach(() => {
  storageOptions.length = 0;
  googleAuthOptions.length = 0;
  impersonatedOptions.length = 0;
  fromJsonInputs.length = 0;
  state.adcClient = userAdc;
  state.adcError = undefined;
  state.adcFile = null;
});

describe('createGcsStorage without impersonation', () => {
  it('puts the read-only scope on the credential, since Storage ignores its own scopes option', async () => {
    await createGcsStorage({});
    expect(authClientOf(onlyStorageOptions())).toEqual({ scopes: [GCS_READ_ONLY_SCOPE] });
    expect(impersonatedOptions).toEqual([]);
  });
});

describe('createGcsStorage with a keyFile', () => {
  let keyDir = '';
  const serviceAccountKey = {
    type: 'service_account',
    project_id: 'key-proj',
    private_key_id: 'kid',
    private_key: '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n',
    client_email: READER_A,
  };

  beforeAll(async () => {
    keyDir = await mkdtemp(join(tmpdir(), 'gcs-key-'));
  });
  afterAll(async () => {
    await rm(keyDir, { recursive: true, force: true });
  });

  async function keyFile(name: string, content: unknown): Promise<string> {
    const path = join(keyDir, name);
    await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content));
    return path;
  }

  function onlyKeyClient(): unknown {
    const client: unknown = onlyStorageOptions()['authClient'];
    expect(client).toBeInstanceOf(FakeJwt);
    return client;
  }

  it('loads the service-account key into a read-only JWT, without ADC, and keeps the configured project', async () => {
    const path = await keyFile('reader.json', serviceAccountKey);
    await createGcsStorage({ keyFile: path, projectId: 'billing-proj' });

    expect(onlyStorageOptions()['projectId']).toBe('billing-proj');
    expect(onlyKeyClient()).toMatchObject({ email: READER_A, scopes: [GCS_READ_ONLY_SCOPE] });
    expect(fromJsonInputs).toEqual([serviceAccountKey]);
    expect(googleAuthOptions).toEqual([]);
  });

  it("takes the key's own project when the config names none", async () => {
    const path = await keyFile('no-project.json', serviceAccountKey);
    await createGcsStorage({ keyFile: path });
    expect(onlyStorageOptions()['projectId']).toBe('key-proj');
  });

  it('leaves GOOGLE_CLOUD_QUOTA_PROJECT off the key, as keyFilename and the gcloud download do', async () => {
    // GoogleAuth applies the override only to ADC it loads itself; on a
    // service account it would bill a project the account may not use.
    vi.stubEnv('GOOGLE_CLOUD_QUOTA_PROJECT', 'billing-quota');
    try {
      const path = await keyFile('quota.json', serviceAccountKey);
      await createGcsStorage({ keyFile: path });
      expect(onlyKeyClient()).not.toHaveProperty('quotaProjectId');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a credential file that is not a service-account key, such as an external_account that runs a command', async () => {
    const path = await keyFile('external.json', {
      type: 'external_account',
      audience: '//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/x',
      credential_source: { executable: { command: '/tmp/anything' } },
    });
    const refusal: unknown = await createGcsStorage({ keyFile: path }).then(() => null, (err: unknown) => err);
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal instanceof Error ? refusal.message : '').toMatch(/is not a service-account JSON key \(its type is external_account\)/);
    // Surfaced as a broken provider, never offered a sign-in that cannot help.
    expect(isGcpKeyFileError(refusal)).toBe(true);
    expect(isGcpCredentialError(refusal)).toBe(false);
    expect(storageOptions).toEqual([]);
    expect(fromJsonInputs).toEqual([]);
  });

  it('refuses a service-account key without its private key', async () => {
    const path = await keyFile('no-key.json', { type: 'service_account', client_email: READER_A });
    await expect(createGcsStorage({ keyFile: path })).rejects.toThrow(/is not a service-account JSON key/);
  });

  it('refuses a key without a type, though the SDK would have loaded it as a JWT', async () => {
    const path = await keyFile('untyped.json', { client_email: READER_A, private_key: serviceAccountKey.private_key });
    await expect(createGcsStorage({ keyFile: path })).rejects.toThrow(/is not a service-account JSON key\. /);
  });

  it('names the file when it cannot be read or parsed', async () => {
    const missing = join(keyDir, 'missing.json');
    const missingError: unknown = await createGcsStorage({ keyFile: missing }).then(() => null, (err: unknown) => err);
    expect(missingError instanceof Error ? missingError.message : '').toContain(`Could not read the GCP key file ${missing}`);
    expect(isGcpKeyFileError(missingError)).toBe(true);
    expect(storageOptions).toEqual([]);
  });

  it('reports a key that is not JSON without quoting any of it', async () => {
    // V8's parse message quotes the text around the fault, here a private key.
    const garbled = await keyFile('garbled.json', '{"private_key": MIIEvQIBADANBgkqhkiG9w0}');
    await expect(createGcsStorage({ keyFile: garbled })).rejects.toThrow(
      new Error(`Could not read the GCP key file ${garbled}: it is not valid JSON`),
    );
  });

  it('never reads a key file that is not a regular file, or larger than a key', async () => {
    await expect(createGcsStorage({ keyFile: keyDir })).rejects.toThrow(`Could not read the GCP key file ${keyDir}: it is not a regular file`);
    const huge = await keyFile('huge.json', ' '.repeat(1024 * 1024 + 1));
    await expect(createGcsStorage({ keyFile: huge })).rejects.toThrow(/it is larger than a service-account key/);
    expect(storageOptions).toEqual([]);
  });

  it('quotes a long type from the file cut short', async () => {
    const path = await keyFile('long-type.json', { type: 'x'.repeat(500) });
    await expect(createGcsStorage({ keyFile: path })).rejects.toThrow(`(its type is ${'x'.repeat(64)}…)`);
  });
});

describe('createGcsStorage with impersonateServiceAccount', () => {
  it('impersonates the service account from the user ADC, asking only for read-only storage', async () => {
    await createGcsStorage({ impersonateServiceAccount: READER_A });

    // The source credential needs cloud-platform to call the IAM Credentials
    // API; its project comes from the reader's address, which spares
    // google-auth-library a gcloud exec + metadata probe per client.
    expect(googleAuthOptions).toEqual([{ scopes: [IAM_SCOPE], projectId: 'personal-proj' }]);
    expect(impersonatedOptions).toEqual([{ sourceClient: userAdc, targetPrincipal: READER_A, targetScopes: [GCS_READ_ONLY_SCOPE] }]);
    const options = onlyStorageOptions();
    expect(options).not.toHaveProperty('projectId');
    expect(authClientOf(options)['targetPrincipal']).toBe(READER_A);
  });

  it('prefers the caller project id over the one in the reader address', async () => {
    await createGcsStorage({ impersonateServiceAccount: READER_A, projectId: 'billing-proj' });
    expect(googleAuthOptions).toEqual([{ scopes: [IAM_SCOPE], projectId: 'billing-proj' }]);
    expect(onlyStorageOptions()['projectId']).toBe('billing-proj');
  });

  it('gives two providers sharing one ADC login their own service account each', async () => {
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    await createGcsStorage({ impersonateServiceAccount: READER_B });

    expect(impersonatedOptions.map(o => o['targetPrincipal'])).toEqual([READER_A, READER_B]);
    expect(impersonatedOptions.map(o => o['sourceClient'])).toEqual([userAdc, userAdc]);
    expect(storageOptions.map(o => authClientOf(o)['targetPrincipal'])).toEqual([READER_A, READER_B]);
  });

  it.each([
    ['the same account', READER_A],
    ['a different account', READER_B],
  ])('mints from the user login underneath a legacy ADC that impersonates %s', async (_label, legacyTarget) => {
    // `application-default login --impersonate-service-account=<x>` makes ADC
    // itself an impersonation. Minting from that wrapper would ask <x> for the
    // right to impersonate the reader; the user's login holds that grant.
    state.adcFile = legacyAdcFile(legacyTarget);
    state.adcClient = { kind: 'legacy-impersonated' };

    await createGcsStorage({ impersonateServiceAccount: READER_A });

    expect(fromJsonInputs).toEqual([{ type: 'authorized_user', client_id: 'cid', client_secret: 'secret', refresh_token: 'rt' }]);
    expect(impersonatedOptions).toHaveLength(1);
    const sourceClient: unknown = impersonatedOptions[0]?.['sourceClient'];
    expect(sourceClient).toBeInstanceOf(FakeUserRefresh);
    expect(sourceClient).toMatchObject({ input: fromJsonInputs[0] });
    expect(impersonatedOptions[0]?.['targetPrincipal']).toBe(READER_A);
  });

  it('applies GOOGLE_CLOUD_QUOTA_PROJECT to the unwrapped login, as GoogleAuth does for ADC it loads itself', async () => {
    state.adcFile = legacyAdcFile(READER_A);
    vi.stubEnv('GOOGLE_CLOUD_QUOTA_PROJECT', 'billing-quota');
    try {
      await createGcsStorage({ impersonateServiceAccount: READER_A });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(impersonatedOptions[0]?.['sourceClient']).toMatchObject({ quotaProjectId: 'billing-quota' });
  });

  it('uses a key for the reader itself as it is, read-only, instead of asking it to impersonate itself', async () => {
    state.adcClient = new FakeJwt(READER_A.toUpperCase(), [IAM_SCOPE]);
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    expect(impersonatedOptions).toEqual([]);
    const client: unknown = onlyStorageOptions()['authClient'];
    expect(client).toBeInstanceOf(FakeJwt);
    expect(client).toMatchObject({ email: READER_A.toUpperCase(), scopes: [GCS_READ_ONLY_SCOPE] });
  });

  it('uses federation that already impersonates the reader as it is, narrowed to read-only', async () => {
    const federated = new FakeExternal(READER_A);
    state.adcClient = federated;
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    expect(impersonatedOptions).toEqual([]);
    expect(onlyStorageOptions()['authClient']).toBe(federated);
    expect(federated.scopes).toEqual([GCS_READ_ONLY_SCOPE]);
  });

  it('still mints the reader from a key or federation that is someone else', async () => {
    state.adcClient = new FakeJwt('ci@personal-proj.iam.gserviceaccount.com');
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    state.adcClient = new FakeExternal(READER_B);
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    state.adcClient = new FakeExternal(null);
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    expect(impersonatedOptions.map(o => o['targetPrincipal'])).toEqual([READER_A, READER_A, READER_A]);
  });

  it('passes through a source that is already an impersonation of the reader', async () => {
    const already = new FakeImpersonated({ targetPrincipal: READER_A });
    impersonatedOptions.length = 0;
    state.adcClient = already;
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    expect(impersonatedOptions).toEqual([]);
    expect(onlyStorageOptions()['authClient']).toBe(already);
  });

  it('unwraps a legacy file whose key source is the reader to that key, and uses it as it is', async () => {
    state.adcFile = {
      ...legacyAdcFile(READER_B),
      source_credentials: { type: 'service_account', client_email: READER_A, private_key: 'FAKE-KEY' },
    };
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    // The key is loaded into a JWT, which is already the reader.
    expect(fromJsonInputs).toEqual([{ type: 'service_account', client_email: READER_A, private_key: 'FAKE-KEY' }]);
    expect(impersonatedOptions).toEqual([]);
    expect(onlyStorageOptions()['authClient']).toMatchObject({ email: READER_A, scopes: [GCS_READ_ONLY_SCOPE] });
  });

  it('mints the reader from a legacy file whose key source is someone else, scoped for the IAM Credentials call', async () => {
    state.adcFile = {
      ...legacyAdcFile(READER_B),
      source_credentials: { type: 'service_account', client_email: READER_B, private_key: 'FAKE-KEY' },
    };
    await createGcsStorage({ impersonateServiceAccount: READER_A });
    const sourceClient: unknown = impersonatedOptions[0]?.['sourceClient'];
    expect(sourceClient).toBeInstanceOf(FakeJwt);
    expect(sourceClient).toMatchObject({ email: READER_B, scopes: [IAM_SCOPE] });
    expect(impersonatedOptions[0]?.['targetPrincipal']).toBe(READER_A);
  });

  it('refuses to mint a reader from a legacy file it cannot unwrap, rather than chaining through it', async () => {
    state.adcFile = { ...legacyAdcFile(READER_B), source_credentials: { type: 'external_account', audience: 'x' } };
    await expect(createGcsStorage({ impersonateServiceAccount: READER_A })).rejects.toThrow(/external_account credential/);
    state.adcFile = { ...legacyAdcFile(READER_B), source_credentials: { type: 'authorized_user', client_id: 'cid' } };
    await expect(createGcsStorage({ impersonateServiceAccount: READER_A })).rejects.toThrow(/cannot use/);
    expect(storageOptions).toEqual([]);
  });

  it('surfaces a missing ADC login as the SDK error, unchanged', async () => {
    state.adcError = new Error('Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication');
    await expect(createGcsStorage({ impersonateServiceAccount: READER_A }))
      .rejects.toThrow(/Could not load the default credentials/);
    expect(storageOptions).toEqual([]);
  });

  it('refuses a key file combined with impersonation instead of half-applying either', async () => {
    await expect(createGcsStorage({ keyFile: '/keys/reader.json', impersonateServiceAccount: READER_A }))
      .rejects.toThrow(/keyFile and impersonateServiceAccount/);
    expect(storageOptions).toEqual([]);
    expect(googleAuthOptions).toEqual([]);
  });
});
