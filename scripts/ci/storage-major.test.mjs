// The @google-cloud/storage major the app and the GCP exporter were last
// checked on.
//
// A new major of this client has to be looked at by hand before it is merged,
// because two of the things 9.0.0 got wrong have no automated check here:
//
// - Retries. 9.0.0 ignores `maxRetries` and retries about 1 ms apart
//   (googleapis/google-cloud-node#9871), so a 503 during the sync listing
//   turns into a burst of requests. Checking it for real takes seconds of
//   backoff per run.
// - The exporter's deletes. The job clears a period's folder with
//   `deleteFiles` before each re-export, and 9.0.0 has two open regressions on
//   that path (#9874, #9889). Nothing in this repository runs the exporter
//   against a real bucket.
//
// What a release does to the app's listing, download and wizard calls is
// tested (packages/desktop/src/__tests__/gcs-sdk-contract.test.ts,
// packages/core/src/__tests__/gcs-storage-auth-errors.test.ts), so a green run
// of those is not the whole answer. This test fails on a Dependabot PR that
// moves either lockfile to a major other than the reviewed one. To lift it:
// answer a listing with 503 from a local server and count the attempts, run
// the exporter once against a scratch prefix of a test bucket, then raise
// REVIEWED_MAJOR.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const REVIEWED_MAJOR = 8;

const repoRoot = new URL('../../', import.meta.url);

function installedMajors(lockfile) {
  const { packages } = JSON.parse(readFileSync(new URL(lockfile, repoRoot), 'utf8'));
  return Object.entries(packages)
    .filter(([path]) => path === 'node_modules/@google-cloud/storage' || path.endsWith('/node_modules/@google-cloud/storage'))
    .map(([, entry]) => Number(entry.version.split('.')[0]));
}

describe('@google-cloud/storage major', () => {
  it.each(['package-lock.json', 'scripts/gcp-focus-exporter/package-lock.json'])(
    '%s stays on the major whose retries and deletes were checked by hand',
    (lockfile) => {
      const majors = installedMajors(lockfile);
      expect(majors.length).toBeGreaterThan(0);
      expect(majors.filter((major) => major !== REVIEWED_MAJOR), 'see the header of scripts/ci/storage-major.test.mjs').toEqual([]);
    },
  );
});
