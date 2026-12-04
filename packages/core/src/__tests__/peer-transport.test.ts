import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { Server as HttpsServer, createServer as createHttpsServer } from 'node:https';
import { connect as netConnect, createServer as createNetServer, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { logger } from '../logger/logger.js';
import { generateIdentityKeyPair, type IdentityKeyPair } from '../peer/identity.js';
import {
  parseSignedManifest,
  serializeSignedManifest,
  sha256Hex,
  signManifest,
  verifyManifestSignature,
  type PackManifest,
} from '../peer/pack-manifest.js';
import { ManifestUnavailableError } from '../peer/manifest-unavailable.js';
import {
  createIdleTracker,
  startSharingServer,
  type SharingAccessEvent,
  type SharingServer,
  type SharingServerConfig,
  type SharingServerHandlers,
} from '../peer/secure-server.js';
import { fetchFile, fetchManifest, fetchManifestFromAny, probeEndpoint, type PeerEndpoint } from '../peer/secure-client.js';
import {
  SHARING_PSK_IDENTITY,
  SHARING_TLS_CIPHERS,
  SHARING_TLS_MAX_VERSION,
  SHARING_TLS_MIN_VERSION,
} from '../peer/tls-psk.js';

const files = new Map<string, Buffer>([
  ['aws/raw/daily-2026-06/part-0.parquet', Buffer.from('parquet-A-bytes')],
  ['aws/raw/daily-2026-06/part-1.parquet', Buffer.from('parquet-B-bytes')],
]);

function buildManifest(publisher: string): PackManifest {
  return {
    v: 1,
    createdAt: '2026-06-21T00:00:00.000Z',
    publisher,
    label: 'Test Publisher',
    configBundle: 'kind: costgoblin-config-bundle\n',
    enrichment: { orgAccounts: '{"accounts":[]}', regionNames: null, orgAccountTags: null },
    files: [...files].map(([path, buf]) => ({ path, size: buf.length, sha256: sha256Hex(buf) })),
  };
}

describe('encrypted peer transport (TLS-PSK)', () => {
  it('pulls and verifies a signed snapshot over an encrypted channel', async () => {
    const id = generateIdentityKeyPair();
    const psk = Buffer.from('shared-access-secret-0123456789ab');
    const signed = signManifest(buildManifest(id.publicKey), id.privateKey);
    const accesses: SharingAccessEvent[] = [];

    const server = await startSharingServer(
      { psk, host: '127.0.0.1', onAccess: (e) => accesses.push(e) },
      {
        getManifest: () => serializeSignedManifest(signed),
        readFile: (p) => {
          const buf = files.get(p);
          if (buf === undefined) throw new Error(`unknown file ${p}`);
          return Promise.resolve(buf);
        },
      },
    );

    try {
      const endpoint = { host: '127.0.0.1', port: server.port, psk };
      const parsed = parseSignedManifest(await fetchManifest(endpoint));

      expect(verifyManifestSignature(parsed)).toBe(true);
      expect(parsed.manifest.publisher).toBe(id.publicKey);

      for (const entry of parsed.manifest.files) {
        const buf = await fetchFile(endpoint, entry.path);
        expect(sha256Hex(buf)).toBe(entry.sha256);
      }
    } finally {
      await server.close();
    }

    // Publisher-side feedback fired for the manifest and each file.
    expect(accesses.some(a => a.kind === 'manifest')).toBe(true);
    expect(accesses.filter(a => a.kind === 'file')).toHaveLength(files.size);
  });

  it('reports served byte counts and observes peer connections', async () => {
    const id = generateIdentityKeyPair();
    const psk = Buffer.from('shared-access-secret-0123456789ab');
    const signed = signManifest(buildManifest(id.publicKey), id.privateKey);
    const body = serializeSignedManifest(signed);
    const accesses: SharingAccessEvent[] = [];
    const connectionCounts: number[] = [];

    const server = await startSharingServer(
      {
        psk,
        host: '127.0.0.1',
        onAccess: (e) => accesses.push(e),
        onConnectionsChanged: (n) => connectionCounts.push(n),
      },
      {
        getManifest: () => body,
        readFile: (p) => {
          const buf = files.get(p);
          if (buf === undefined) throw new Error(`unknown file ${p}`);
          return Promise.resolve(buf);
        },
      },
    );

    try {
      const endpoint = { host: '127.0.0.1', port: server.port, psk };
      await fetchManifest(endpoint);
      for (const entry of signed.manifest.files) {
        await fetchFile(endpoint, entry.path);
      }
    } finally {
      await server.close();
    }

    // Manifest byte count matches the serialized body.
    const manifestAccess = accesses.find(a => a.kind === 'manifest');
    expect(manifestAccess?.bytes).toBe(Buffer.byteLength(body));
    // Each file's reported byte count matches its actual size.
    const fileBytes = accesses.filter(a => a.kind === 'file').map(a => a.bytes).sort((x, y) => x - y);
    const expected = [...files.values()].map(b => b.length).sort((x, y) => x - y);
    expect(fileBytes).toEqual(expected);
    // At least one authenticated peer connection was observed.
    expect(Math.max(0, ...connectionCounts)).toBeGreaterThanOrEqual(1);
  });

  it('rejects a client presenting the wrong psk', async () => {
    const id = generateIdentityKeyPair();
    const server = await startSharingServer(
      { psk: Buffer.from('correct-secret-aaaaaaaaaaaaaaaaaa'), host: '127.0.0.1' },
      {
        getManifest: () => serializeSignedManifest(signManifest(buildManifest(id.publicKey), id.privateKey)),
        readFile: () => Promise.resolve(Buffer.alloc(0)),
      },
    );

    try {
      await expect(
        fetchManifest({ host: '127.0.0.1', port: server.port, psk: Buffer.from('WRONG-secret-bbbbbbbbbbbbbbbbbbbb') }),
      ).rejects.toThrow();
    } finally {
      await server.close();
    }
  });

  it('aborts a file transfer that exceeds the requested byte cap', async () => {
    const id = generateIdentityKeyPair();
    const psk = Buffer.from('shared-access-secret-0123456789ab');
    const server = await startSharingServer(
      { psk, host: '127.0.0.1' },
      {
        getManifest: () => serializeSignedManifest(signManifest(buildManifest(id.publicKey), id.privateKey)),
        readFile: (p) => {
          const buf = files.get(p);
          if (buf === undefined) throw new Error(`unknown file ${p}`);
          return Promise.resolve(buf);
        },
      },
    );

    try {
      const endpoint = { host: '127.0.0.1', port: server.port, psk };
      const path = 'aws/raw/daily-2026-06/part-0.parquet';
      const size = files.get(path)?.length ?? 0;
      // A cap below the true size (a publisher under-reporting its file) aborts.
      await expect(fetchFile(endpoint, path, size - 1)).rejects.toThrow();
      // The honest advertised size still transfers fully.
      expect(await fetchFile(endpoint, path, size)).toHaveLength(size);
    } finally {
      await server.close();
    }
  });

  it('rejects a request for a path outside the data tree', async () => {
    const id = generateIdentityKeyPair();
    const psk = Buffer.from('shared-access-secret-0123456789ab');
    const server = await startSharingServer(
      { psk, host: '127.0.0.1' },
      {
        getManifest: () => serializeSignedManifest(signManifest(buildManifest(id.publicKey), id.privateKey)),
        readFile: () => Promise.resolve(Buffer.from('should-not-reach')),
      },
    );

    try {
      await expect(
        fetchFile({ host: '127.0.0.1', port: server.port, psk }, '../../etc/passwd'),
      ).rejects.toThrow();
    } finally {
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Listener lifetime + resource bounds (#605). Real 127.0.0.1 sockets and small
// real timeouts — no fake timers, since the behaviour under test is the
// interplay of Node's socket/TLS timers with our own.
//
// PITFALL: fetchManifest goes through https.globalAgent, which keeps sockets
// alive (Node >= 19). A second request to a port already used can reuse the
// authenticated socket, so a "wrong psk" request there would falsely pass —
// negative handshake checks below use a fresh server and a raw tls.connect.
// ---------------------------------------------------------------------------

const PSK = Buffer.from('shared-access-secret-0123456789ab');

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms); });
}

/** Resolve true once `check` holds, false if `timeoutMs` elapses first. */
async function eventually(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(10);
  }
  return check();
}

function handlersFor(publisher: IdentityKeyPair, readDelayMs: number): SharingServerHandlers {
  const body = serializeSignedManifest(signManifest(buildManifest(publisher.publicKey), publisher.privateKey));
  return {
    getManifest: () => body,
    readFile: async (p) => {
      const buf = files.get(p);
      if (buf === undefined) throw new Error(`unknown file ${p}`);
      if (readDelayMs > 0) await sleep(readDelayMs);
      return buf;
    },
  };
}

function startTestServer(extra: Omit<SharingServerConfig, 'psk' | 'host'>, readDelayMs = 0): Promise<SharingServer> {
  return startSharingServer({ psk: PSK, host: '127.0.0.1', ...extra }, handlersFor(generateIdentityKeyPair(), readDelayMs));
}

interface RawClient {
  readonly socket: Socket;
  readonly closed: () => boolean;
}

/** Open a plain TCP connection that never starts a TLS handshake. */
function openRawSocket(port: number): Promise<RawClient> {
  return new Promise<RawClient>((resolve, reject) => {
    let isClosed = false;
    const socket = netConnect({ host: '127.0.0.1', port });
    socket.on('close', () => { isClosed = true; });
    // A server-side teardown can surface as ECONNRESET on the client — that
    // is the outcome under test, not a failure, so it must not go unhandled.
    socket.on('error', () => undefined);
    socket.once('connect', () => { resolve({ socket, closed: () => isClosed }); });
    socket.once('error', reject);
  });
}

/** Raw TLS-PSK handshake with an explicit identity — bypasses the agent so
 *  no pooled socket can mask the outcome. */
function tryHandshake(port: number, identity: string, psk: Buffer): Promise<'connected' | 'rejected'> {
  return new Promise((resolve) => {
    const socket = tlsConnect({
      host: '127.0.0.1',
      port,
      ciphers: SHARING_TLS_CIPHERS,
      minVersion: SHARING_TLS_MIN_VERSION,
      maxVersion: SHARING_TLS_MAX_VERSION,
      rejectUnauthorized: false,
      pskCallback: () => ({ psk, identity }),
    });
    socket.once('secureConnect', () => { socket.destroy(); resolve('connected'); });
    socket.once('error', () => { socket.destroy(); resolve('rejected'); });
  });
}

describe('sharing listener lifetime and bounds', () => {
  it('(a) auto-stops once after the idle timeout, then refuses new requests', async () => {
    let autoStops = 0;
    const server = await startTestServer({ idleTimeoutMs: 200, onAutoStop: () => { autoStops++; } });
    try {
      expect(server.autoStopAt()).not.toBeNull();
      expect(await eventually(() => autoStops > 0, 600)).toBe(true);
      // Still exactly once, well after it fired.
      await sleep(300);
      expect(autoStops).toBe(1);
      expect(server.autoStopAt()).toBeNull();
      await expect(fetchManifest({ host: '127.0.0.1', port: server.port, psk: PSK })).rejects.toThrow();
    } finally {
      await server.close();
    }
  });

  // setTimeout runs on a clock that stops while the machine sleeps, so one
  // full-length timer let the listener outlive the deadline it advertises
  // (autoStopAt, which the UI shows) by however long the machine slept.
  it('stops soon after the wall-clock deadline passes during a sleep', () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const onIdle = vi.fn<() => void>();
    const tracker = createIdleTracker(30 * 60_000, onIdle);
    tracker.arm();
    const deadline = tracker.deadline();
    expect(deadline).not.toBeNull();
    // Sleep: the wall clock jumps past the deadline, the timer clock does not.
    vi.setSystemTime((deadline ?? 0) + 60_000);
    vi.advanceTimersByTime(30_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  // The wall-clock deadline alone would let a clock set back an hour keep the
  // listener open an hour past its timeout.
  it('still stops after the full timeout when the wall clock is set back', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const onIdle = vi.fn<() => void>();
    const tracker = createIdleTracker(30 * 60_000, onIdle);
    tracker.arm();
    vi.setSystemTime(Date.now() - 60 * 60_000);
    vi.advanceTimersByTime(30 * 60_000 - 1);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('never auto-stops without an idle timeout', async () => {
    const server = await startTestServer({});
    try {
      expect(server.autoStopAt()).toBeNull();
      await sleep(50);
      await expect(fetchManifest({ host: '127.0.0.1', port: server.port, psk: PSK })).resolves.toContain('Test Publisher');
    } finally {
      await server.close();
    }
  });

  it('(b) a served request re-arms the timer, and its idle keep-alive socket does not keep the server up', async () => {
    let autoStops = 0;
    let connected = 0;
    const server = await startTestServer({
      idleTimeoutMs: 600,
      onAutoStop: () => { autoStops++; },
      onConnectionsChanged: (n) => { connected = n; },
    });
    try {
      const firstDeadline = server.autoStopAt() ?? 0;
      await sleep(300);
      await fetchManifest({ host: '127.0.0.1', port: server.port, psk: PSK });
      // The response's close re-arms from "now", pushing the deadline back.
      expect(await eventually(() => (server.autoStopAt() ?? 0) > firstDeadline, 500)).toBe(true);
      // Past the ORIGINAL deadline the server is still up.
      await sleep(Math.max(0, firstDeadline + 100 - Date.now()));
      expect(autoStops).toBe(0);
      // The agent left an authenticated keep-alive socket open…
      expect(connected).toBeGreaterThanOrEqual(1);
      // …yet the server still auto-stops on the re-armed deadline, long before
      // Node's 5 s server keep-alive timeout would have reaped that socket.
      expect(await eventually(() => autoStops === 1, 1500)).toBe(true);
      expect(await eventually(() => connected === 0, 500)).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('(c) never cuts a transfer that outlasts the idle timeout', async () => {
    let autoStops = 0;
    const server = await startTestServer({ idleTimeoutMs: 200, onAutoStop: () => { autoStops++; } }, 500);
    try {
      const path = 'aws/raw/daily-2026-06/part-0.parquet';
      const buf = await fetchFile({ host: '127.0.0.1', port: server.port, psk: PSK }, path);
      expect(buf.equals(files.get(path) ?? Buffer.alloc(0))).toBe(true);
      expect(autoStops).toBe(0);
      // Once the transfer is done it goes idle and stops as normal.
      expect(await eventually(() => autoStops === 1, 1000)).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('(d) close() resolves promptly with 20 raw unauthenticated sockets open', async () => {
    const server = await startTestServer({});
    const clients: RawClient[] = [];
    try {
      for (let i = 0; i < 20; i++) clients.push(await openRawSocket(server.port));
      // Let the server side accept all of them.
      await sleep(50);
      const outcome = await Promise.race([
        server.close().then(() => 'closed'),
        sleep(1000).then(() => 'timed-out'),
      ]);
      expect(outcome).toBe('closed');
      expect(await eventually(() => clients.every(c => c.closed()), 500)).toBe(true);
    } finally {
      for (const c of clients) c.socket.destroy();
      await server.close();
    }
  });

  it('close() is idempotent', async () => {
    const server = await startTestServer({ idleTimeoutMs: 60_000 });
    await Promise.all([server.close(), server.close()]);
    await server.close();
    expect(server.autoStopAt()).toBeNull();
  });

  it('(e) drops a socket that never completes the TLS handshake', async () => {
    const server = await startTestServer({ handshakeTimeoutMs: 200 });
    const clients: RawClient[] = [];
    try {
      const client = await openRawSocket(server.port);
      clients.push(client);
      expect(client.closed()).toBe(false);
      expect(await eventually(() => client.closed(), 1000)).toBe(true);
    } finally {
      for (const c of clients) c.socket.destroy();
      await server.close();
    }
  });

  it('(f) closes connections beyond maxConnections', async () => {
    const server = await startTestServer({ maxConnections: 4 });
    const clients: RawClient[] = [];
    try {
      for (let i = 0; i < 6; i++) clients.push(await openRawSocket(server.port));
      // The two excess sockets are closed on accept; the first four are held
      // (the handshake timeout is the 10 s default, far beyond this wait).
      expect(await eventually(() => clients.filter(c => c.closed()).length === 2, 1000)).toBe(true);
      await sleep(100);
      expect(clients.filter(c => c.closed())).toHaveLength(2);
      expect(clients.slice(0, 4).every(c => !c.closed())).toBe(true);
    } finally {
      for (const c of clients) c.socket.destroy();
      await server.close();
    }
  });

  it('(g) rejects a handshake presenting the wrong psk identity', async () => {
    // Fresh servers + raw tls.connect: no pooled agent socket can mask it.
    const wrongIdentity = await startTestServer({});
    try {
      expect(await tryHandshake(wrongIdentity.port, 'not-costgoblin', PSK)).toBe('rejected');
    } finally {
      await wrongIdentity.close();
    }
    const rightIdentity = await startTestServer({});
    try {
      expect(await tryHandshake(rightIdentity.port, SHARING_PSK_IDENTITY, PSK)).toBe('connected');
    } finally {
      await rightIdentity.close();
    }
  });

  it('(h) logs an error the listening server emits, and keeps serving', async () => {
    // A listening server still emits 'error', e.g. for an accept that fails
    // with EMFILE. The started server is reached through a call-through spy.
    const listen = vi.spyOn(HttpsServer.prototype, 'listen');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => { listen.mockRestore(); warn.mockRestore(); });
    const server = await startTestServer({});
    try {
      const [listening] = listen.mock.contexts.filter((s): s is HttpsServer => s instanceof HttpsServer && s.listening);
      if (listening === undefined) throw new Error('the sharing server never listened');
      listening.emit('error', Object.assign(new Error('accept EMFILE'), { code: 'EMFILE', syscall: 'accept' }));
      expect(warn).toHaveBeenCalledWith('Data sharing listener error', { message: 'accept EMFILE' });
      await expect(fetchManifest({ host: '127.0.0.1', port: server.port, psk: PSK })).resolves.toContain('Test Publisher');
    } finally {
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Reaching a publisher from another network. A key lists every address of the
// publisher (LAN, VPN, Tailscale…); from elsewhere most of them black-hole the
// connection instead of refusing it, so the client must not stall on them.
// ---------------------------------------------------------------------------

interface Blackhole {
  readonly port: number;
  readonly openSockets: () => number;
  readonly close: () => Promise<void>;
}

/** Accepts TCP connections and never answers the TLS ClientHello — what an
 *  address that swallows packets looks like once the SYN gets through. */
function startBlackhole(): Promise<Blackhole> {
  const sockets = new Set<Socket>();
  const server = createNetServer((socket) => {
    sockets.add(socket);
    // Drain (and drop) the ClientHello: a paused socket with unread data
    // never sees the client's FIN, so it would never report closing.
    socket.resume();
    socket.on('error', () => undefined);
    socket.on('close', () => { sockets.delete(socket); });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') { reject(new Error('blackhole has no port')); return; }
      resolve({
        port: addr.port,
        openSockets: () => sockets.size,
        close: () => new Promise<void>((done) => {
          for (const s of sockets) s.destroy();
          server.close(() => { done(); });
        }),
      });
    });
  });
}

describe('reaching a publisher across networks', () => {
  it('gives up on a host that never completes the handshake after the connect timeout', async () => {
    const hole = await startBlackhole();
    try {
      const started = Date.now();
      await expect(fetchManifest({ host: '127.0.0.1', port: hole.port, psk: PSK }, { connectTimeoutMs: 150 }))
        .rejects.toThrow(/did not answer/);
      expect(Date.now() - started).toBeLessThan(1000);
      expect(await eventually(() => hole.openSockets() === 0, 500)).toBe(true);
    } finally {
      await hole.close();
    }
  });

  it('does not cut a slow response once the handshake is done, on a fresh or a reused socket', async () => {
    // Every file read takes 300 ms, three times the connect timeout.
    const server = await startTestServer({}, 300);
    const endpoint: PeerEndpoint = { host: '127.0.0.1', port: server.port, psk: PSK };
    const [path] = [...files.keys()];
    if (path === undefined) throw new Error('no fixture file');
    try {
      expect(await fetchFile(endpoint, path, undefined, { connectTimeoutMs: 100 })).toEqual(files.get(path));
      // The agent's keep-alive socket is reused here: it never emits another
      // secureConnect, so a deadline armed on it would fire mid-response.
      expect(await fetchFile(endpoint, path, undefined, { connectTimeoutMs: 100 })).toEqual(files.get(path));
    } finally {
      await server.close();
    }
  });

  it('probes with a bare handshake: resolves against the publisher, which serves nothing', async () => {
    const accesses: SharingAccessEvent[] = [];
    const server = await startTestServer({ onAccess: (e) => accesses.push(e) });
    try {
      await probeEndpoint({ host: '127.0.0.1', port: server.port, psk: PSK });
      await sleep(50);
      expect(accesses).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('rejects a probe with the wrong psk', async () => {
    const server = await startTestServer({});
    try {
      await expect(probeEndpoint({ host: '127.0.0.1', port: server.port, psk: Buffer.from('WRONG-secret-bbbbbbbbbbbbbbbbbbbb') }))
        .rejects.toThrow();
    } finally {
      await server.close();
    }
  });

  it('hangs up a probe on abort or after the connect timeout', async () => {
    const hole = await startBlackhole();
    const endpoint: PeerEndpoint = { host: '127.0.0.1', port: hole.port, psk: PSK };
    try {
      await expect(probeEndpoint(endpoint, { connectTimeoutMs: 150 })).rejects.toThrow(/did not answer/);
      const controller = new AbortController();
      const probe = probeEndpoint(endpoint, { signal: controller.signal });
      await sleep(50);
      controller.abort();
      await expect(probe).rejects.toThrow(/aborted/);
      expect(await eventually(() => hole.openSockets() === 0, 1000)).toBe(true);
    } finally {
      await hole.close();
    }
  });

  it('fetches through the reachable address without waiting on the dead ones', async () => {
    const hole = await startBlackhole();
    const server = await startTestServer({});
    try {
      const started = Date.now();
      // The dead address is listed first, as a LAN address is on a remote pull.
      const result = await fetchManifestFromAny([
        { host: '127.0.0.1', port: hole.port, psk: PSK },
        { host: '127.0.0.1', port: server.port, psk: PSK },
      ]);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(result.status).toBe('reached');
      if (result.status !== 'reached') return;
      expect(result.endpoint.port).toBe(server.port);
      expect(result.manifest).toContain('Test Publisher');
      // The losing probe is hung up, not left to run out its timeout.
      expect(await eventually(() => hole.openSockets() === 0, 1000)).toBe(true);
    } finally {
      await hole.close();
      await server.close();
    }
  });

  it('asks for the manifest once even when several addresses reach the publisher', async () => {
    const accesses: SharingAccessEvent[] = [];
    const server = await startTestServer({ onAccess: (e) => accesses.push(e) });
    const endpoint: PeerEndpoint = { host: '127.0.0.1', port: server.port, psk: PSK };
    try {
      // LAN and Tailscale addresses of one machine, both routable.
      const result = await fetchManifestFromAny([endpoint, { ...endpoint }, { ...endpoint }]);
      expect(result.status).toBe('reached');
      await sleep(50);
      expect(accesses.filter(e => e.kind === 'manifest')).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it('reports one error per address, in key order, when none answers', async () => {
    const hole = await startBlackhole();
    const server = await startTestServer({});
    const closedPort = server.port;
    await server.close();
    try {
      const result = await fetchManifestFromAny([
        { host: '127.0.0.1', port: hole.port, psk: PSK },
        { host: '127.0.0.1', port: closedPort, psk: PSK },
      ], { connectTimeoutMs: 150 });
      expect(result.status).toBe('unreachable');
      if (result.status !== 'unreachable') return;
      expect(result.errors).toHaveLength(2);
      expect(String(result.errors[0])).toMatch(/did not answer/);
      expect(String(result.errors[1])).toMatch(/ECONNREFUSED/);
    } finally {
      await hole.close();
    }
  });
});

// ---------------------------------------------------------------------------
// A publisher whose manifest fails on a config file that doesn't load (a
// broken cost-scope.yaml) says which file, so the peer isn't told to check
// the network. Only the file's name crosses: the local error can quote a path.
// ---------------------------------------------------------------------------

function startServerWhoseManifestThrows(err: Error): Promise<SharingServer> {
  return startSharingServer({ psk: PSK, host: '127.0.0.1' }, {
    getManifest: () => { throw err; },
    readFile: () => Promise.reject(new Error('no files')),
  });
}

/** A TLS-PSK peer answering every request with `status` and `body`: a
 *  publisher the client can't trust to send only a file name. */
function startRawPeer(status: number, body: string): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createHttpsServer(
    {
      ciphers: SHARING_TLS_CIPHERS,
      minVersion: SHARING_TLS_MIN_VERSION,
      maxVersion: SHARING_TLS_MAX_VERSION,
      pskCallback: (_socket, id) => (id === SHARING_PSK_IDENTITY ? PSK : null),
    },
    (_req, res) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(body);
    },
  );
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') { reject(new Error('raw peer has no port')); return; }
      resolve({
        port: addr.port,
        close: () => new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => { done(); });
        }),
      });
    });
  });
}

describe('a manifest the publisher cannot build', () => {
  it('names the config file that does not load, and nothing else', async () => {
    const server = await startServerWhoseManifestThrows(new ManifestUnavailableError('cost-scope.yaml', {
      cause: new Error("EACCES: permission denied, open '/Users/someone/costgoblin/cost-scope.yaml'"),
    }));
    const endpoint: PeerEndpoint = { host: '127.0.0.1', port: server.port, psk: PSK };
    try {
      await expect(fetchManifest(endpoint)).rejects.toMatchObject({
        name: 'PeerResponseError',
        status: 503,
        body: 'cost-scope.yaml',
        message: 'Peer responded 503 for /manifest',
      });
      await expect(fetchManifestFromAny([endpoint])).resolves.toEqual({ status: 'unavailable', file: 'cost-scope.yaml' });
    } finally {
      await server.close();
    }
  });

  it.each([
    ['a path', '/Users/someone/costgoblin/cost-scope.yaml'],
    ['a parent-relative path', '../cost-scope.yaml'],
    ['more than a file name', 'cost-scope.yaml: rules[0] must be an object'],
  ])('answers a bare 500 for a "file" that is %s', async (_label, file) => {
    const server = await startServerWhoseManifestThrows(new ManifestUnavailableError(file));
    const endpoint: PeerEndpoint = { host: '127.0.0.1', port: server.port, psk: PSK };
    try {
      await expect(fetchManifest(endpoint)).rejects.toMatchObject({ status: 500, body: null });
      const result = await fetchManifestFromAny([endpoint]);
      expect(result.status).toBe('unreachable');
    } finally {
      await server.close();
    }
  });

  it('answers any other failure with a bare 500, as before', async () => {
    const server = await startServerWhoseManifestThrows(new Error("ENOENT: no such file or directory, scandir '/Users/someone/data'"));
    const endpoint: PeerEndpoint = { host: '127.0.0.1', port: server.port, psk: PSK };
    try {
      await expect(fetchManifest(endpoint)).rejects.toThrow(/^Peer responded 500 for \/manifest$/);
      const result = await fetchManifestFromAny([endpoint]);
      expect(result.status).toBe('unreachable');
      if (result.status !== 'unreachable') return;
      expect(String(result.errors[0])).toContain('Peer responded 500 for /manifest');
    } finally {
      await server.close();
    }
  });

  it.each([
    ['a path', '/etc/passwd'],
    ['a message', 'Visit https://example.test to fix your sharing'],
    ['an oversized body', `${'x'.repeat(5000)}.yaml`],
  ])('shows no file for a 503 body that is %s', async (_label, body) => {
    const peer = await startRawPeer(503, body);
    try {
      await expect(fetchManifestFromAny([{ host: '127.0.0.1', port: peer.port, psk: PSK }]))
        .resolves.toEqual({ status: 'unavailable', file: null });
    } finally {
      await peer.close();
    }
  });
});
