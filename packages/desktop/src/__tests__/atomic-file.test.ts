import { chmodSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@costgoblin/core';
import { quarantineFile, replaceFile } from '../main/atomic-file.js';
import { errno } from './helpers/errno.js';

// Every test runs against a real temp dir. The fs calls a replace goes through
// are pass-through wrappers, so a test can fail one write or rename, or look at
// the directory at the moment of the rename. Seeding and inspecting go through
// the sync API, which the mock leaves alone.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    rm: vi.fn(actual.rm),
    writeFile: vi.fn(actual.writeFile),
  };
});
// The retry delays resolve at once; tests assert the delays that were asked for.
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(() => Promise.resolve()) }));

const fsActual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const FILE_NAME = 'state.json';
const OLD_TEXT = '{"old":true}';
const NEW_TEXT = '{"new":true}';
const RETRY_DELAYS_MS = [25, 50, 100];
const ATOMIC = { inPlaceFallback: false };
const FALLBACK = { inPlaceFallback: true };

let dir: string;
let file: string;

const sleptMs = (): unknown[] => vi.mocked(sleep).mock.calls.map(([ms]) => ms);
/** Every path `writeFile` was asked to write, in order. */
const writtenPaths = (): unknown[] => vi.mocked(writeFile).mock.calls.map(([path]) => path);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cg-atomic-file-'));
  file = join(dir, FILE_NAME);
});

afterEach(() => {
  vi.mocked(rename).mockReset();
  vi.mocked(rm).mockReset();
  vi.mocked(writeFile).mockReset();
  vi.mocked(sleep).mockReset();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('replaceFile — atomic replace', () => {
  it('keeps the complete old file in place until a finished temp file is renamed over it', async () => {
    writeFileSync(file, OLD_TEXT);
    const atRename: unknown[] = [];
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      atRename.push({ to, tempDir: dirname(String(from)), target: readFileSync(file, 'utf-8'), temp: readFileSync(String(from), 'utf-8') });
      await fsActual.rename(from, to);
    });

    await replaceFile(file, NEW_TEXT, ATOMIC);

    // A reader at any moment finds either file whole: the old one right up to
    // the rename, the new one after it. The temp file is in the same directory,
    // so the rename never crosses a filesystem.
    expect(atRename).toStrictEqual([{ to: file, tempDir: dir, target: OLD_TEXT, temp: NEW_TEXT }]);
    expect(readFileSync(file, 'utf-8')).toBe(NEW_TEXT);
    // Nothing ever wrote to the target itself, and the renamed temp file
    // needs no removal.
    expect(writtenPaths()).not.toContain(file);
    expect(rm).not.toHaveBeenCalled();
  });

  it('leaves no temp file behind, whether it replaces the file or creates it', async () => {
    await replaceFile(file, OLD_TEXT, ATOMIC);
    expect(readdirSync(dir)).toStrictEqual([FILE_NAME]);

    await replaceFile(file, NEW_TEXT, ATOMIC);
    expect(readdirSync(dir)).toStrictEqual([FILE_NAME]);
    expect(readFileSync(file, 'utf-8')).toBe(NEW_TEXT);
  });

  it('keeps the old file and removes the temp file when the write fails', async () => {
    writeFileSync(file, OLD_TEXT);
    // A disk that fills up part-way: some bytes land, then the write fails.
    vi.mocked(writeFile).mockImplementationOnce(async (path, data) => {
      await fsActual.writeFile(path, typeof data === 'string' ? data.slice(0, 4) : '');
      throw errno('ENOSPC');
    });

    await expect(replaceFile(file, NEW_TEXT, FALLBACK)).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(readFileSync(file, 'utf-8')).toBe(OLD_TEXT);
    expect(readdirSync(dir)).toStrictEqual([FILE_NAME]);
    expect(rename).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('keeps a symbolic link and replaces the file it points to, even one not there yet', async () => {
    const realDir = mkdtempSync(join(tmpdir(), 'cg-atomic-file-real-'));
    try {
      const real = join(realDir, 'shared.yaml');
      writeFileSync(real, OLD_TEXT);
      symlinkSync(real, file);

      await replaceFile(file, NEW_TEXT, ATOMIC);

      // The link still points at the shared file, which now holds the new text.
      expect(lstatSync(file).isSymbolicLink()).toBe(true);
      expect(readFileSync(real, 'utf-8')).toBe(NEW_TEXT);
      expect(readdirSync(realDir)).toStrictEqual(['shared.yaml']);

      rmSync(real);
      await replaceFile(file, OLD_TEXT, ATOMIC);
      expect(lstatSync(file).isSymbolicLink()).toBe(true);
      expect(readFileSync(real, 'utf-8')).toBe(OLD_TEXT);
    } finally {
      rmSync(realDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('keeps the permission bits of the file it replaces', async () => {
    writeFileSync(file, OLD_TEXT);
    chmodSync(file, 0o600);
    await replaceFile(file, NEW_TEXT, ATOMIC);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // A bit the umask would strip from a new file (group write) is kept too.
    chmodSync(file, 0o664);
    await replaceFile(file, OLD_TEXT, ATOMIC);
    expect(statSync(file).mode & 0o777).toBe(0o664);
  });

  it('rejects, without retrying or writing in place, when the rename fails for any other reason', async () => {
    writeFileSync(file, OLD_TEXT);
    vi.mocked(rename).mockRejectedValueOnce(errno('EIO'));

    await expect(replaceFile(file, NEW_TEXT, FALLBACK)).rejects.toMatchObject({ code: 'EIO' });

    expect(readFileSync(file, 'utf-8')).toBe(OLD_TEXT);
    expect(readdirSync(dir)).toStrictEqual([FILE_NAME]);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(sleptMs()).toStrictEqual([]);
    expect(writtenPaths()).not.toContain(file);
  });
});

// Windows refuses to rename over a file while antivirus, the indexer or a
// reader in this app has the target or the temp file open. No Windows machine
// runs these tests, so the refusals are injected.
describe('replaceFile — a rename the system refuses', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('retries a rename refused with %s until it goes through', async (code) => {
    writeFileSync(file, OLD_TEXT);
    vi.mocked(rename).mockRejectedValueOnce(errno(code)).mockRejectedValueOnce(errno(code));

    await replaceFile(file, NEW_TEXT, ATOMIC);

    expect(rename).toHaveBeenCalledTimes(3);
    expect(sleptMs()).toStrictEqual(RETRY_DELAYS_MS.slice(0, 2));
    expect(writtenPaths()).not.toContain(file);
    expect(readFileSync(file, 'utf-8')).toBe(NEW_TEXT);
    expect(readdirSync(dir)).toStrictEqual([FILE_NAME]);
  });

  it('without the in-place fallback, rejects and leaves the old file whole once the retries run out', async () => {
    writeFileSync(file, OLD_TEXT);
    vi.mocked(rename).mockRejectedValue(errno('EPERM'));

    await expect(replaceFile(file, NEW_TEXT, ATOMIC)).rejects.toMatchObject({ code: 'EPERM' });

    expect(rename).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
    expect(writtenPaths()).not.toContain(file);
    expect(readFileSync(file, 'utf-8')).toBe(OLD_TEXT);
    expect(readdirSync(dir)).toStrictEqual([FILE_NAME]);
  });

  it('rejects with the in-place failure and removes the temp file when the fallback fails too', async () => {
    writeFileSync(file, OLD_TEXT);
    vi.mocked(rename).mockRejectedValue(errno('EBUSY'));
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    // The temp file is written for real; the in-place write is refused before it truncates.
    vi.mocked(writeFile).mockImplementationOnce(fsActual.writeFile).mockRejectedValueOnce(errno('EACCES'));

    await expect(replaceFile(file, NEW_TEXT, FALLBACK)).rejects.toMatchObject({ code: 'EACCES' });

    expect(readFileSync(file, 'utf-8')).toBe(OLD_TEXT);
    expect(readdirSync(dir)).toStrictEqual([FILE_NAME]);
  });
});

describe('quarantineFile', () => {
  it('moves the file aside byte for byte under a name Windows accepts, and logs why with the names only', async () => {
    writeFileSync(file, '{"torn": ');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const movedTo = await quarantineFile(file, 'state: unreadable');

    const names = readdirSync(dir);
    expect(names).toHaveLength(1);
    expect(join(dir, names[0] ?? '')).toBe(movedTo);
    expect(names[0]).toMatch(/^state\.json\.corrupt-\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]{8}$/);
    expect(readFileSync(movedTo, 'utf-8')).toBe('{"torn": ');
    expect(error.mock.calls).toStrictEqual([[`state: unreadable; moved ${FILE_NAME} aside to ${names[0] ?? '?'}`]]);
  });

  it('waits out a refused rename, and rejects leaving the file in place when it fails', async () => {
    writeFileSync(file, OLD_TEXT);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.mocked(rename).mockRejectedValueOnce(errno('EBUSY'));
    await quarantineFile(file, 'state: unreadable');
    expect(sleptMs()).toStrictEqual([25]);

    writeFileSync(file, OLD_TEXT);
    vi.mocked(rename).mockRejectedValueOnce(errno('EIO'));
    await expect(quarantineFile(file, 'state: unreadable')).rejects.toMatchObject({ code: 'EIO' });
    expect(readFileSync(file, 'utf-8')).toBe(OLD_TEXT);
  });
});
