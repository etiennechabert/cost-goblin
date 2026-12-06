import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CRC32C } from '@google-cloud/storage';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createGcsHandle } from '@costgoblin/core';
import { registerSetupHandlers } from '../main/handlers/setup.js';
import { resetElectronFakes } from './helpers/electron-fake.js';
import { createHarness, type Harness } from './helpers/ipc-harness.js';

/** What the app's Cloud Storage calls get back from the REAL
 *  `@google-cloud/storage`, answered by a local stand-in for the JSON API.
 *
 *  Every other test of these paths fakes the SDK (`gcs-client.test.ts`,
 *  `setup-handlers.test.ts`), so they keep passing when a new SDK changes what
 *  it returns. @google-cloud/storage 9.0.0 did: `getFiles` moved the common
 *  prefixes the setup wizard reads off its third result, and every call began
 *  with a project-id lookup the sync never needed. Dependabot's bump was green.
 *  This file is what turns red instead.
 *
 *  `STORAGE_EMULATOR_HOST` points the SDK at the stand-in. 8.x then sends no
 *  credentials, so nothing leaves the machine. 9.0.0 authenticates those
 *  requests like any other: it loads Application Default Credentials, and with
 *  no project it looks one up (`gcloud`, then the metadata server). `beforeAll`
 *  therefore also denies the SDK every ambient credential and project, as
 *  `packages/core/src/e2e-harness/cloud-sandbox.ts` does for an e2e launch.
 *  8.x never reads those pins. An SDK that authenticates here fails every case
 *  on the missing credential file, on a signed-in machine as in CI, and never
 *  runs as the developer. To pass on such an SDK, these cases first need a
 *  credential that asks nothing of the network. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const PROJECT = 'billing-project';
const BUCKET = 'export-bucket';
/** The project's buckets, in the order `buckets.list` returns them. */
const BUCKETS: readonly string[] = [BUCKET, 'export-bucket-archive', 'unrelated-bucket'];
/** Entries the stand-in returns per page, objects and prefixes counted
 *  together as the real API does. Small, so a listing of three entries or more
 *  is paged: the buckets, a tier's shards, and the folders under `focus/`. */
const PAGE_SIZE = 2;

const OBJECTS: ReadonlyMap<string, Buffer> = new Map([
  // A loose object beside the tier folders. It sorts first, so it takes a
  // place on the first page and pushes `hourly/` onto the second.
  ['focus/_README.txt', Buffer.from('written by the exporter')],
  ['focus/daily/billing_period=2026-10/shard-000000000000.parquet', Buffer.from('PAR1 october shard 0')],
  ['focus/daily/billing_period=2026-10/shard-000000000001.parquet', Buffer.from('PAR1 october shard 1, a little longer')],
  ['focus/daily/billing_period=2026-11/_SUCCESS', Buffer.alloc(0)],
  ['focus/daily/billing_period=2026-11/shard-000000000000.parquet', Buffer.from('PAR1 november shard 0')],
  ['focus/hourly/billing_period=2026-11/shard-000000000000.parquet', Buffer.from('PAR1 november hourly')],
  ['notes.txt', Buffer.from('not an export')],
]);

function crc32cOf(bytes: Buffer): string {
  const crc = new CRC32C();
  crc.update(bytes);
  return crc.toString();
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** `objects.list`: the names under `prefix`, folded into common prefixes at
 *  `delimiter`, one page at a time. */
function listObjects(url: URL, res: ServerResponse): void {
  const prefix = url.searchParams.get('prefix') ?? '';
  const delimiter = url.searchParams.get('delimiter');
  const entries = new Map<string, 'object' | 'prefix'>();
  for (const name of OBJECTS.keys()) {
    if (!name.startsWith(prefix)) continue;
    const cut = delimiter === null ? -1 : name.indexOf(delimiter, prefix.length);
    if (cut === -1) entries.set(name, 'object');
    else entries.set(name.slice(0, cut + 1), 'prefix');
  }
  const sorted = [...entries].sort(([a], [b]) => a.localeCompare(b));
  const start = Number(url.searchParams.get('pageToken') ?? '0');
  const page = sorted.slice(start, start + PAGE_SIZE);
  const items = page.filter(([, kind]) => kind === 'object').map(([name]) => {
    const bytes = OBJECTS.get(name) ?? Buffer.alloc(0);
    return { kind: 'storage#object', name, bucket: BUCKET, size: String(bytes.byteLength), crc32c: crc32cOf(bytes) };
  });
  const prefixes = page.filter(([, kind]) => kind === 'prefix').map(([name]) => name);
  sendJson(res, 200, {
    kind: 'storage#objects',
    ...(items.length === 0 ? {} : { items }),
    ...(prefixes.length === 0 ? {} : { prefixes }),
    ...(start + PAGE_SIZE < sorted.length ? { nextPageToken: String(start + PAGE_SIZE) } : {}),
  });
}

/** `objects.get?alt=media`: the object's bytes, with the hash header the SDK
 *  checks a download against. */
function sendObject(name: string, res: ServerResponse): void {
  const bytes = OBJECTS.get(name);
  if (bytes === undefined) {
    sendJson(res, 404, { error: { code: 404, message: `No such object: ${BUCKET}/${name}` } });
    return;
  }
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': String(bytes.byteLength),
    'x-goog-hash': `crc32c=${crc32cOf(bytes)}`,
    'x-goog-stored-content-length': String(bytes.byteLength),
  });
  res.end(bytes);
}

/** `buckets.list`: the project's buckets, one page at a time. Any other
 *  project is refused, as the API refuses one the caller cannot see. */
function listBuckets(url: URL, res: ServerResponse): void {
  const project = url.searchParams.get('project');
  if (project !== PROJECT) {
    sendJson(res, 403, { error: { code: 403, message: `The stand-in has no project ${project ?? '(none sent)'}` } });
    return;
  }
  const start = Number(url.searchParams.get('pageToken') ?? '0');
  sendJson(res, 200, {
    kind: 'storage#buckets',
    items: BUCKETS.slice(start, start + PAGE_SIZE).map(name => ({ kind: 'storage#bucket', id: name, name })),
    ...(start + PAGE_SIZE < BUCKETS.length ? { nextPageToken: String(start + PAGE_SIZE) } : {}),
  });
}

const requests: string[] = [];

const BUCKETS_PATH = '/b';
const LIST_PATH = `/b/${BUCKET}/o`;

function handle(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://gcs.invalid');
  // Against an emulator host the SDK may or may not keep the API's
  // `/storage/v1` base path; the route is what comes after it.
  const route = url.pathname.replace(/^\/(download\/)?storage\/v1(?=\/)/, '');
  requests.push(`${req.method ?? ''} ${route}`);
  if (req.method === 'GET' && route === BUCKETS_PATH) {
    listBuckets(url, res);
    return;
  }
  if (req.method === 'GET' && route === LIST_PATH) {
    listObjects(url, res);
    return;
  }
  if (req.method === 'GET' && route.startsWith(`${LIST_PATH}/`) && url.searchParams.get('alt') === 'media') {
    sendObject(decodeURIComponent(route.slice(LIST_PATH.length + 1)), res);
    return;
  }
  sendJson(res, 404, { error: { code: 404, message: `The stand-in does not serve ${req.method ?? ''} ${url.pathname}${url.search}` } });
}

let server: Server;
let credentialSandbox: string;
const harnesses: Harness[] = [];
const scratch: string[] = [];

/** The variables google-auth-library, gcp-metadata and the gcloud CLI read a
 *  credential, a project or an endpoint from: the GCP prefixes of
 *  `cloud-sandbox.ts`, matched in any case as that module matches them. */
const GOOGLE_DISCOVERY_VAR = /^(GOOGLE_|GCLOUD_|CLOUDSDK_|GCE_METADATA_)/i;

beforeAll(async () => {
  server = createServer(handle);
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the stand-in has no port');

  credentialSandbox = await mkdtemp(join(tmpdir(), 'costgoblin-gcs-contract-credentials-'));
  for (const name of Object.keys(process.env)) {
    if (GOOGLE_DISCOVERY_VAR.test(name)) vi.stubEnv(name, undefined);
  }
  // Set to a file that does not exist, not left unset: unset, the lookup goes
  // on to the well-known file, the gcloud CLI and the metadata server.
  vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', join(credentialSandbox, 'application_default_credentials.json'));
  vi.stubEnv('CLOUDSDK_CONFIG', credentialSandbox);
  vi.stubEnv('METADATA_SERVER_DETECTION', 'none');
  // The project lookup asks the metadata server whatever the line above says
  // (it only stops the availability ping). Asked here, it gets the stand-in's 404.
  const standIn = `127.0.0.1:${String(address.port)}`;
  vi.stubEnv('GCE_METADATA_HOST', standIn);
  // Both HTTP layers the SDK has used (teeny-request, gaxios) send a request
  // through HTTP_PROXY / HTTPS_PROXY unless its host is listed here. A proxy
  // cannot reach this machine's loopback, and must not be sent the request.
  vi.stubEnv('NO_PROXY', '127.0.0.1');
  vi.stubEnv('no_proxy', '127.0.0.1');
  vi.stubEnv('STORAGE_EMULATOR_HOST', `http://${standIn}`);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  // The SDK keeps its connections alive; without this, close() waits for them.
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => { server.close(err => { if (err === undefined) resolve(); else reject(err); }); });
  await rm(credentialSandbox, { recursive: true, force: true });
});

afterEach(async () => {
  requests.length = 0;
  resetElectronFakes();
  for (const h of harnesses.splice(0)) await h.dispose();
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** The setup wizard's handlers over a fresh workspace, disposed after the test. */
async function wizard(): Promise<Harness['ipc']> {
  const h = await createHarness({ config: 'none' });
  harnesses.push(h);
  registerSetupHandlers(h.app);
  return h.ipc;
}

async function browse(prefix: string): Promise<unknown> {
  return (await wizard()).invoke('setup:browse-gcs', { projectId: PROJECT, bucket: BUCKET, prefix });
}

describe('the sync listing, through the real Cloud Storage SDK', () => {
  it('lists every Parquet shard under a tier, across pages, with its hash and size', async () => {
    // No project: a provider's config need not name one, and listing a
    // bucket's objects needs none.
    const handle = await createGcsHandle();

    const files = await handle.listFiles(BUCKET, 'focus/daily/');

    expect(files).toEqual(
      [...OBJECTS]
        .filter(([name]) => name.startsWith('focus/daily/') && name.endsWith('.parquet'))
        .map(([key, bytes]) => ({ key, contentHash: crc32cOf(bytes), size: bytes.byteLength })),
    );
    // Four objects at two a page: the SDK followed the page token itself.
    expect(requests).toEqual([`GET ${LIST_PATH}`, `GET ${LIST_PATH}`]);
  });

  it('downloads a shard byte for byte, reporting progress', async () => {
    const key = 'focus/daily/billing_period=2026-10/shard-000000000001.parquet';
    const dir = await mkdtemp(join(tmpdir(), 'costgoblin-gcs-contract-'));
    scratch.push(dir);
    const target = join(dir, 'nested', 'shard.parquet');
    const seen: number[] = [];
    const handle = await createGcsHandle();

    await handle.downloadFile(BUCKET, key, target, { onBytes: total => { seen.push(total); } });

    const expected = OBJECTS.get(key);
    expect(await readFile(target)).toEqual(expected);
    expect(seen.at(-1)).toBe(expected?.byteLength);
  });
});

describe('the setup wizard\'s bucket list, through the real Cloud Storage SDK', () => {
  it('lists every bucket of the project, across pages', async () => {
    const ipc = await wizard();

    expect(await ipc.invoke('setup:list-gcs-buckets', PROJECT)).toEqual({ buckets: BUCKETS.map(name => ({ name })) });
    // Three buckets at two a page.
    expect(requests).toEqual([`GET ${BUCKETS_PATH}`, `GET ${BUCKETS_PATH}`]);
  });
});

describe('the setup wizard\'s folder browse, through the real Cloud Storage SDK', () => {
  it('finds the tier folders under a prefix on every page, past a loose object', async () => {
    expect(await browse('focus')).toEqual({
      prefixes: ['daily', 'hourly'],
      folder: { kind: 'tier-parent', tiers: ['daily', 'hourly'] },
      hasParquet: false,
      truncated: false,
    });
    // `_README.txt` and `daily/`, then `hourly/`: the second request is the
    // one made with the page token read off the SDK's `nextQuery`.
    expect(requests).toEqual([`GET ${LIST_PATH}`, `GET ${LIST_PATH}`]);
  });

  it('recognises an export folder and finds the shards of its newest period', async () => {
    expect(await browse('focus/daily')).toEqual({
      prefixes: ['billing_period=2026-10', 'billing_period=2026-11'],
      folder: { kind: 'export', periods: ['2026-10', '2026-11'] },
      hasParquet: true,
      truncated: false,
    });
  });

  it('lists a bucket\'s top-level folders beside its loose objects', async () => {
    expect(await browse('')).toMatchObject({ prefixes: ['focus'], truncated: false });
  });
});
