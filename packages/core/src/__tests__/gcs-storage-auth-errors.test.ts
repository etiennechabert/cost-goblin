import type { Storage } from '@google-cloud/storage';
import { UserRefreshClient, gaxios } from 'google-auth-library';
import type { AuthClient } from 'google-auth-library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isGcpCredentialError, isGcpImpersonationError } from '../sync/gcp-credential-errors.js';
import { createGcsStorage } from '../sync/gcs-storage.js';

/** What a failed impersonation looks like once it has gone through BOTH real
 *  SDKs, which is where the app classifies it. `gcs-storage.test.ts` and
 *  `gcs-storage-reader-minting.test.ts` fake `@google-cloud/storage` and
 *  google-auth-library whole, so they cannot see one library rewriting the
 *  other's error: this file runs them for real. @google-cloud/storage 9.0.0
 *  does exactly that. It sets the message of every error that carries an API
 *  response back to the response's own text, the auth library's errors
 *  included, which drops the `unable to impersonate` wrapper and with it the
 *  remedy the user is shown.
 *
 *  Only ADC discovery is faked (`GoogleAuth.getClient` hands back
 *  `state.source`), and the source client's HTTP calls are answered here, so
 *  nothing reaches the network. The client is given its project for the same
 *  reason: 9.0.0 looks one up when it has none (`gcloud`, then the metadata
 *  server), before the impersonation this file is about is even tried. That
 *  lookup is `gcs-sdk-contract.test.ts`'s to catch. */

const state = vi.hoisted((): { source: unknown } => ({ source: undefined }));

vi.mock('google-auth-library', async (importOriginal) => ({
  ...(await importOriginal<typeof import('google-auth-library')>()),
  GoogleAuth: class {
    // A plain login, not a legacy impersonated file: used as it is.
    readonly jsonContent: unknown = null;
    getClient(): Promise<unknown> {
      return Promise.resolve(state.source);
    }
  },
}));

const PROJECT = 'billing-proj';
const READER = `reader@${PROJECT}.iam.gserviceaccount.com`;
const DENIAL = "Permission 'iam.serviceAccounts.getAccessToken' denied on resource (or it may not exist).";

/** A transport that answers every request with `status` and a JSON `body`. */
function answering(status: number, body: unknown): gaxios.Gaxios {
  return new gaxios.Gaxios({
    fetchImplementation: () => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })),
  });
}

/** A signed-in user whose token is still good, so the only call that fails is
 *  the IAM one the impersonation makes with it. */
function signedInSource(iamStatus: number, iamBody: unknown): AuthClient {
  const source = new UserRefreshClient({ transporter: answering(iamStatus, iamBody) });
  source.setCredentials({ access_token: 'source-token', expiry_date: Date.now() + 3_600_000 });
  return source;
}

async function listingFailure(storage: Storage): Promise<unknown> {
  return storage.bucket('billing-export').getFiles({ autoPaginate: false }).then(
    () => { throw new Error('the listing was expected to fail'); },
    (err: unknown) => err,
  );
}

function messageOf(err: unknown): string {
  expect(err).toBeInstanceOf(Error);
  return err instanceof Error ? err.message : '';
}

beforeEach(() => {
  state.source = undefined;
});

describe('a failed impersonation through the real Cloud Storage SDK', () => {
  it('keeps the wrapper a refused mint is classified by', async () => {
    state.source = signedInSource(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: DENIAL } });

    const err = await listingFailure(await createGcsStorage({ projectId: PROJECT, impersonateServiceAccount: READER }));

    // The text `credential-error.test.ts` classifies as TOKEN_CREATOR_MISSING.
    expect(messageOf(err)).toBe(`Could not refresh access token: PERMISSION_DENIED: unable to impersonate: ${DENIAL}`);
    expect(isGcpImpersonationError(err)).toBe(true);
    expect(isGcpCredentialError(err)).toBe(false);
  });

  it('still reads an expired login underneath as a sign-in problem', async () => {
    state.source = new UserRefreshClient({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      refreshToken: 'refresh-token',
      transporter: answering(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }),
    });

    const err = await listingFailure(await createGcsStorage({ projectId: PROJECT, impersonateServiceAccount: READER }));

    expect(messageOf(err)).toContain('unable to impersonate');
    expect(isGcpCredentialError(err)).toBe(true);
    expect(isGcpImpersonationError(err)).toBe(false);
  });
});
