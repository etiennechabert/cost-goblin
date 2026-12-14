import { BrowserWindow, ipcMain, Notification } from 'electron';
import { addDays, asDateString, digestNotificationText, isDateString, isDigestGranularity, logger } from '@costgoblin/core';
import type { DigestEvent, DigestParams, DigestResult, DigestStatus, DigestUnusualSpend, WorkspaceCurrency } from '@costgoblin/core';
import { DIGEST_EVENT } from '@costgoblin/core/api';
import type { AppContext } from './context.js';
import { readPluginStatuses } from './plugin-statuses.js';
import { originStore } from '../query-log.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** A `YYYY-MM-DD` string that names a real day: `2026-02-30` has the shape
 *  and would otherwise be read as March 2. */
function isCalendarDay(value: unknown): value is string {
  return typeof value === 'string' && isDateString(value) && addDays(value, 0) === value;
}

/** The renderer's request, checked: a granularity the digest knows and, when
 *  given, a real calendar day. */
export function parseDigestParams(raw: unknown): DigestParams {
  if (!isRecord(raw) || !isDigestGranularity(raw['granularity'])) {
    throw new Error('A digest needs a granularity: weekly or monthly.');
  }
  const day = raw['day'];
  if (day !== undefined && !isCalendarDay(day)) {
    throw new Error('A digest day must be a YYYY-MM-DD date.');
  }
  const origin = raw['origin'];
  return {
    granularity: raw['granularity'],
    day: day === undefined ? undefined : asDateString(day),
    origin: typeof origin === 'string' ? origin : undefined,
  };
}

function broadcast(event: DigestEvent): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(DIGEST_EVENT, event);
}

// Electron drops a notification's click handler once nothing references the
// notification, so the latest one is kept until the next replaces it.
let shown: Notification | null = null;

/** Tell the user about the increases a scan just found. A click brings the
 *  window forward on the week the largest one starts in. */
function notify(fresh: readonly DigestUnusualSpend[], currency: WorkspaceCurrency): void {
  const text = digestNotificationText(fresh, currency);
  const top = fresh[0];
  // An e2e run keeps its window hidden (COSTGOBLIN_HEADLESS): nothing of it
  // may show on the developer's desktop either.
  if (text === null || top === undefined || process.env['COSTGOBLIN_HEADLESS'] === '1' || !Notification.isSupported()) return;
  const notification = new Notification({ title: text.title, body: text.body });
  notification.on('click', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win !== undefined) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    broadcast({ type: 'open', granularity: 'weekly', day: top.start });
  });
  notification.show();
  shown = notification;
  logger.info('digest: notified', { findings: fresh.length });
}

export function registerDigestHandlers(app: AppContext): void {
  const store = app.digestStore;

  store.onStatusChanged((status) => { broadcast({ type: 'status', status }); });
  store.onFound(async (fresh, status, currency) => {
    if (!status.notificationsEnabled) return;
    // A Digest turned off in Settings › Plugins sends no notification. A
    // plugins.yaml or config that doesn't load holds nothing back, as in the
    // shell.
    const on = await readPluginStatuses(app).then(plugins => plugins.digest.status === 'on', () => true);
    if (on) notify(fresh, currency);
  });

  ipcMain.handle('digest:get', (_event, raw: unknown): Promise<DigestResult> => {
    const params = parseDigestParams(raw);
    return originStore.run(params.origin ?? null, () => store.getDigest(params));
  });
  ipcMain.handle('digest:status', (): Promise<DigestStatus> => store.getStatus());
  ipcMain.handle('digest:set-notifications', (_event, enabled: unknown): Promise<DigestStatus> => store.setNotificationsEnabled(enabled === true));
  ipcMain.handle('digest:mark-seen', (): Promise<DigestStatus> => store.markSeen());
}

/** The notification the last scan showed, for tests. */
export function lastDigestNotification(): Notification | null {
  return shown;
}
