import type { TelemetryOutboxEntry, TelemetryPreferences, TelemetryStatus } from '../telemetry/types.js';
import type { ChannelMap } from './channel-map.js';

/** Telemetry: the opt-in channels and the local audit log. */
export interface TelemetryApi {
  /** Opt-in telemetry channel preferences (all default OFF). */
  getTelemetryPreferences(): Promise<TelemetryPreferences>;
  /** Persist telemetry channel preferences and apply them live — enabling a
   *  channel lazily initialises the Sentry SDK, disabling all of them flushes
   *  and shuts it down. */
  setTelemetryPreferences(prefs: TelemetryPreferences): Promise<void>;
  /** Whether a DSN is configured and whether the SDK is active this session,
   *  so the UI can explain why nothing is (or is) being sent. */
  getTelemetryStatus(): Promise<TelemetryStatus>;
  /** The local telemetry audit log — one entry per event handed to the
   *  transport — so the user can see exactly what left the machine. Most
   *  recent first. */
  getTelemetryOutbox(): Promise<readonly TelemetryOutboxEntry[]>;
}

export const telemetryChannels = {
  getTelemetryPreferences: { channel: 'telemetry:get-preferences', args: 0 },
  setTelemetryPreferences: { channel: 'telemetry:set-preferences', args: 1 },
  getTelemetryStatus: { channel: 'telemetry:get-status', args: 0 },
  getTelemetryOutbox: { channel: 'telemetry:get-outbox', args: 0 },
} satisfies ChannelMap<TelemetryApi>;
