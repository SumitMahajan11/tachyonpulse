/**
 * WebSocket live-stream message types, parser, reducer, and profile adapter
 * for TachyonPulse `python -m profiler.server` (protocol v1).
 *
 * Day 18 adds:
 * - Buffered snapshot ingestion with fixed refresh cadence (default 2.0 s,
 *   or hello.interval_s when provided by the server).
 * - Pause / Resume and Refresh-now controls.
 * - Stale detection (> 2.5x interval without a snapshot).
 * - Exponential backoff reconnect state (1s, 2s, 4s, max 15s, max 8 attempts).
 * - Clean state reset on server restart (new hello with changed PID or seq restart).
 * - Last-known-data preservation across failed reconnects so counters never mismatch.
 */

import {
  parseFoldedText,
  type ParsedFoldedProfile,
} from "./folded";

export type StreamConnectionState =
  | "disconnected"
  | "connecting"
  | "live"
  | "stale"
  | "reconnecting"
  | "ended"
  | "error";

export type StreamEndReason = "target_exited" | "server_stopped" | "error";

export interface StreamHelloMessage {
  type: "hello";
  protocol: number;
  pid: number;
  rate_hz: number;
  interval_s: number;
  async_aware: boolean;
}

export interface StreamSnapshotMessage {
  type: "snapshot";
  seq: number;
  ts: string;
  total_samples: number;
  samples_since_last: number;
  stacks: Array<[string, number]>;
  truncated?: boolean;
  dropped_samples?: number;
}

export interface StreamEndedMessage {
  type: "ended";
  reason: StreamEndReason;
  message: string;
}

export interface StreamPingMessage {
  type: "ping";
}

export interface StreamBlockerMessage {
  type: "blocker";
  ts: string;
  duration_ms: number;
  callback: string;
  source_file: string | null;
  source_line: number | null;
  thread_id: number | null;
}

export interface StreamHungDumpMessage {
  type: "hung_dump";
  ts: string;
  pid: number;
  path: string;
  threads: number;
  tasks: number;
  reason: string;
  consecutive_failures: number;
}

export interface StreamHungDumpErrorMessage {
  type: "hung_dump_error";
  message: string;
}

export type StreamMessage =
  | StreamHelloMessage
  | StreamSnapshotMessage
  | StreamEndedMessage
  | StreamPingMessage
  | StreamBlockerMessage
  | StreamHungDumpMessage
  | StreamHungDumpErrorMessage;

export type StreamAlertItem =
  | { id: string; kind: "blocker"; data: StreamBlockerMessage }
  | { id: string; kind: "hung_dump"; data: StreamHungDumpMessage }
  | { id: string; kind: "hung_dump_error"; ts: string; message: string };

export interface StreamSessionState {
  status: StreamConnectionState;
  hello: StreamHelloMessage | null;
  /** Latest snapshot rendered in the UI (updated only on refresh tick / resume / refresh-now). */
  displayedSnapshot: StreamSnapshotMessage | null;
  /** Latest snapshot received from WebSocket waiting to be applied on the next refresh tick. */
  bufferedSnapshot: StreamSnapshotMessage | null;
  /** Highest seq received from the current server session (reset on new hello). */
  lastSeq: number;
  /** Wall-clock ms when the most recent snapshot message arrived (for stale detection). */
  lastReceivedAtMs: number | null;
  /** Wall-clock ms when the displayed snapshot was last applied to the UI. */
  lastDisplayedAtMs: number | null;
  /** ISO timestamp from the displayed snapshot. */
  lastUpdateTs: string | null;
  totalSamples: number;
  samplesSinceLast: number;
  truncated: boolean;
  droppedSamples: number;
  paused: boolean;
  isLastKnownStale: boolean;
  reconnectAttempt: number;
  nextReconnectAtMs: number | null;
  gaveUp: boolean;
  endedReason: StreamEndReason | null;
  endedMessage: string | null;
  errorMessage: string | null;
  /** Incremented each time a displayed snapshot is applied (useful for tests/metrics). */
  renderCount: number;
  /** True when the current connection session received a hello and expects a new seq stream. */
  awaitingFirstSnapshotAfterHello: boolean;
  ignoredMessages: number;
  malformedMessages: number;
  outOfOrderMessages: number;
  alerts: StreamAlertItem[];
  unreadAlerts: number;
  dismissedBannerAlertId: string | null;
  activeHungDump: StreamHungDumpMessage | null;
  activeHungDumpError: string | null;
  nextAlertSeq: number;
}

export const DEFAULT_STREAM_URL = "ws://127.0.0.1:8765/ws";
export const DEFAULT_REFRESH_INTERVAL_S = 2.0;
export const STALE_MULTIPLIER = 2.5;
export const MAX_RECONNECT_ATTEMPTS = 8;
export const MAX_RECONNECT_DELAY_MS = 15_000;
export const MAX_ALERTS_STORED = 200;
export const BLOCKER_RATE_LIMIT_PER_SEC = 20;

export function getReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  return Math.min(MAX_RECONNECT_DELAY_MS, 1000 * 2 ** (safeAttempt - 1));
}

export function getRefreshIntervalMs(state: StreamSessionState): number {
  const sec =
    state.hello &&
    Number.isFinite(state.hello.interval_s) &&
    state.hello.interval_s > 0
      ? state.hello.interval_s
      : DEFAULT_REFRESH_INTERVAL_S;
  return Math.round(sec * 1000);
}

export function getStaleThresholdMs(state: StreamSessionState): number {
  return Math.round(getRefreshIntervalMs(state) * STALE_MULTIPLIER);
}

export function createInitialStreamState(): StreamSessionState {
  return {
    status: "disconnected",
    hello: null,
    displayedSnapshot: null,
    bufferedSnapshot: null,
    lastSeq: 0,
    lastReceivedAtMs: null,
    lastDisplayedAtMs: null,
    lastUpdateTs: null,
    totalSamples: 0,
    samplesSinceLast: 0,
    truncated: false,
    droppedSamples: 0,
    paused: false,
    isLastKnownStale: false,
    reconnectAttempt: 0,
    nextReconnectAtMs: null,
    gaveUp: false,
    endedReason: null,
    endedMessage: null,
    errorMessage: null,
    renderCount: 0,
    awaitingFirstSnapshotAfterHello: false,
    ignoredMessages: 0,
    malformedMessages: 0,
    outOfOrderMessages: 0,
    alerts: [],
    unreadAlerts: 0,
    dismissedBannerAlertId: null,
    activeHungDump: null,
    activeHungDumpError: null,
    nextAlertSeq: 1,
  };
}

export type StreamEvent =
  | { type: "connect_requested"; preserveLastData?: boolean }
  | { type: "disconnect_requested" }
  | { type: "socket_error"; message: string }
  | { type: "socket_closed"; expected: boolean; nowMs?: number }
  | { type: "reconnect_scheduled"; attempt: number; delayMs: number; nowMs: number }
  | { type: "reconnect_attempt_started" }
  | { type: "reconnect_gave_up"; message?: string }
  | { type: "raw_frame"; data: string; nowMs?: number }
  | { type: "apply_buffered_refresh"; nowMs: number; force?: boolean }
  | { type: "set_paused"; paused: boolean; nowMs?: number }
  | { type: "check_stale"; nowMs: number }
  | { type: "mark_alerts_read" }
  | { type: "dismiss_alert_banner"; id: string }
  | { type: "dismiss_hung_banner" }
  | { type: "clear_alerts" };

const VALID_END_REASONS = new Set<string>([
  "target_exited",
  "server_stopped",
  "error",
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function applySnapshotFields(
  state: StreamSessionState,
  snap: StreamSnapshotMessage,
  nowMs: number,
): StreamSessionState {
  return {
    ...state,
    displayedSnapshot: snap,
    bufferedSnapshot: null,
    lastDisplayedAtMs: nowMs,
    lastUpdateTs: snap.ts,
    totalSamples: snap.total_samples,
    samplesSinceLast: snap.samples_since_last,
    truncated: snap.truncated === true,
    droppedSamples: snap.dropped_samples ?? 0,
    isLastKnownStale: false,
    renderCount: state.renderCount + 1,
  };
}

/**
 * Parse and validate a single JSON text frame from the WebSocket stream.
 * Returns `null` for malformed JSON, invalid shapes, or unknown message types.
 */
export function parseStreamMessage(
  raw: string,
): { message: StreamMessage | null; kind: "ok" | "malformed" | "unknown" } {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { message: null, kind: "malformed" };
  }

  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return { message: null, kind: "malformed" };
  }

  const record = obj as Record<string, unknown>;
  const msgType = record.type;
  if (typeof msgType !== "string") {
    return { message: null, kind: "malformed" };
  }

  switch (msgType) {
    case "hello": {
      if (
        !isFiniteNumber(record.protocol) ||
        !isFiniteNumber(record.pid) ||
        !isFiniteNumber(record.rate_hz) ||
        !isFiniteNumber(record.interval_s) ||
        typeof record.async_aware !== "boolean"
      ) {
        return { message: null, kind: "malformed" };
      }
      return {
        kind: "ok",
        message: {
          type: "hello",
          protocol: record.protocol,
          pid: record.pid,
          rate_hz: record.rate_hz,
          interval_s: record.interval_s,
          async_aware: record.async_aware,
        },
      };
    }

    case "snapshot": {
      if (
        !isFiniteNumber(record.seq) ||
        typeof record.ts !== "string" ||
        !isFiniteNumber(record.total_samples) ||
        !isFiniteNumber(record.samples_since_last) ||
        !Array.isArray(record.stacks)
      ) {
        return { message: null, kind: "malformed" };
      }

      const stacks: Array<[string, number]> = [];
      for (const entry of record.stacks) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== "string" ||
          !isFiniteNumber(entry[1]) ||
          entry[1] <= 0
        ) {
          return { message: null, kind: "malformed" };
        }
        stacks.push([entry[0], entry[1]]);
      }

      const msg: StreamSnapshotMessage = {
        type: "snapshot",
        seq: record.seq,
        ts: record.ts,
        total_samples: record.total_samples,
        samples_since_last: record.samples_since_last,
        stacks,
      };
      if (record.truncated === true) {
        msg.truncated = true;
      }
      if (isFiniteNumber(record.dropped_samples)) {
        msg.dropped_samples = record.dropped_samples;
      }
      return { kind: "ok", message: msg };
    }

    case "ended": {
      if (
        typeof record.reason !== "string" ||
        !VALID_END_REASONS.has(record.reason) ||
        typeof record.message !== "string"
      ) {
        return { message: null, kind: "malformed" };
      }
      return {
        kind: "ok",
        message: {
          type: "ended",
          reason: record.reason as StreamEndReason,
          message: record.message,
        },
      };
    }

    case "ping": {
      return { kind: "ok", message: { type: "ping" } };
    }

    case "blocker": {
      if (
        typeof record.ts !== "string" ||
        !isFiniteNumber(record.duration_ms) ||
        typeof record.callback !== "string"
      ) {
        return { message: null, kind: "malformed" };
      }
      return {
        kind: "ok",
        message: {
          type: "blocker",
          ts: record.ts,
          duration_ms: record.duration_ms,
          callback: record.callback,
          source_file:
            typeof record.source_file === "string" ? record.source_file : null,
          source_line: isFiniteNumber(record.source_line)
            ? record.source_line
            : null,
          thread_id: isFiniteNumber(record.thread_id) ? record.thread_id : null,
        },
      };
    }

    case "hung_dump": {
      if (
        typeof record.ts !== "string" ||
        !isFiniteNumber(record.pid) ||
        typeof record.path !== "string" ||
        !isFiniteNumber(record.threads) ||
        !isFiniteNumber(record.tasks) ||
        typeof record.reason !== "string" ||
        !isFiniteNumber(record.consecutive_failures)
      ) {
        return { message: null, kind: "malformed" };
      }
      return {
        kind: "ok",
        message: {
          type: "hung_dump",
          ts: record.ts,
          pid: record.pid,
          path: record.path,
          threads: record.threads,
          tasks: record.tasks,
          reason: record.reason,
          consecutive_failures: record.consecutive_failures,
        },
      };
    }

    case "hung_dump_error": {
      if (typeof record.message !== "string") {
        return { message: null, kind: "malformed" };
      }
      return {
        kind: "ok",
        message: {
          type: "hung_dump_error",
          message: record.message,
        },
      };
    }

    default:
      return { message: null, kind: "unknown" };
  }
}

/**
 * Pure state reducer for a live WebSocket profiling session.
 */
export function streamReducer(
  state: StreamSessionState,
  event: StreamEvent,
): StreamSessionState {
  switch (event.type) {
    case "connect_requested": {
      if (event.preserveLastData && state.displayedSnapshot !== null) {
        return {
          ...state,
          status: "connecting",
          errorMessage: null,
          endedReason: null,
          endedMessage: null,
          reconnectAttempt: 0,
          nextReconnectAtMs: null,
          gaveUp: false,
          isLastKnownStale: true,
        };
      }
      return {
        ...createInitialStreamState(),
        status: "connecting",
      };
    }

    case "disconnect_requested":
      return {
        ...state,
        status: "disconnected",
        errorMessage: null,
        reconnectAttempt: 0,
        nextReconnectAtMs: null,
        gaveUp: false,
        isLastKnownStale: state.displayedSnapshot !== null,
      };

    case "socket_error":
      return {
        ...state,
        status: "error",
        errorMessage: event.message,
        isLastKnownStale: state.displayedSnapshot !== null,
      };

    case "socket_closed":
      if (state.status === "ended" || state.status === "disconnected") {
        return state;
      }
      if (event.expected) {
        return {
          ...state,
          status: "disconnected",
          reconnectAttempt: 0,
          nextReconnectAtMs: null,
        };
      }
      return {
        ...state,
        status: "error",
        errorMessage:
          state.errorMessage ??
          "WebSocket connection closed unexpectedly. Check that profiler.server is running.",
        isLastKnownStale: state.displayedSnapshot !== null,
      };

    case "reconnect_scheduled":
      return {
        ...state,
        status: "reconnecting",
        reconnectAttempt: event.attempt,
        nextReconnectAtMs: event.nowMs + event.delayMs,
        gaveUp: false,
        isLastKnownStale: state.displayedSnapshot !== null,
      };

    case "reconnect_attempt_started":
      return {
        ...state,
        status: "reconnecting",
        nextReconnectAtMs: null,
        isLastKnownStale: state.displayedSnapshot !== null,
      };

    case "reconnect_gave_up":
      return {
        ...state,
        status: "error",
        gaveUp: true,
        nextReconnectAtMs: null,
        errorMessage:
          event.message ??
          `gave up after ${MAX_RECONNECT_ATTEMPTS} reconnect attempts - click Connect`,
        isLastKnownStale: state.displayedSnapshot !== null,
      };

    case "set_paused": {
      if (!event.paused && state.bufferedSnapshot !== null) {
        const applied = applySnapshotFields(
          state,
          state.bufferedSnapshot,
          event.nowMs ?? Date.now(),
        );
        return {
          ...applied,
          paused: false,
        };
      }
      return {
        ...state,
        paused: event.paused,
      };
    }

    case "apply_buffered_refresh": {
      if (state.bufferedSnapshot === null) {
        return state;
      }
      if (state.paused && !event.force) {
        return state;
      }
      return applySnapshotFields(state, state.bufferedSnapshot, event.nowMs);
    }

    case "check_stale": {
      if (state.status !== "live") {
        return state;
      }
      if (state.lastReceivedAtMs === null) {
        return state;
      }
      const threshold = getStaleThresholdMs(state);
      if (event.nowMs - state.lastReceivedAtMs > threshold) {
        return {
          ...state,
          status: "stale",
          isLastKnownStale: true,
        };
      }
      return state;
    }

    case "mark_alerts_read":
      return { ...state, unreadAlerts: 0 };

    case "dismiss_alert_banner":
      return { ...state, dismissedBannerAlertId: event.id };

    case "dismiss_hung_banner":
      return {
        ...state,
        activeHungDump: null,
        activeHungDumpError: null,
      };

    case "clear_alerts":
      return {
        ...state,
        alerts: [],
        unreadAlerts: 0,
        dismissedBannerAlertId: null,
        activeHungDump: null,
        activeHungDumpError: null,
      };

    case "raw_frame": {
      const nowMs = event.nowMs ?? Date.now();
      const parsed = parseStreamMessage(event.data);
      if (parsed.kind === "malformed") {
        return {
          ...state,
          malformedMessages: state.malformedMessages + 1,
        };
      }
      if (parsed.kind === "unknown" || !parsed.message) {
        return {
          ...state,
          ignoredMessages: state.ignoredMessages + 1,
        };
      }

      const msg = parsed.message;
      switch (msg.type) {
        case "hello": {
          // Any new hello (initial connect or server restart) starts a fresh
          // sequence stream so restarted seq=1 snapshots are never dropped.
          return {
            ...state,
            status: "live",
            hello: msg,
            lastSeq: 0,
            bufferedSnapshot: null,
            lastReceivedAtMs: nowMs,
            reconnectAttempt: 0,
            nextReconnectAtMs: null,
            gaveUp: false,
            errorMessage: null,
            endedReason: null,
            endedMessage: null,
            awaitingFirstSnapshotAfterHello: true,
          };
        }

        case "snapshot": {
          const isSeqRestart =
            state.awaitingFirstSnapshotAfterHello ||
            (state.hello !== null && msg.seq <= state.lastSeq && state.lastSeq > 0 && msg.seq === 1);

          if (!isSeqRestart && msg.seq <= state.lastSeq) {
            return {
              ...state,
              outOfOrderMessages: state.outOfOrderMessages + 1,
            };
          }

          const updated: StreamSessionState = {
            ...state,
            status: state.status === "ended" ? "ended" : "live",
            bufferedSnapshot: msg,
            lastSeq: msg.seq,
            lastReceivedAtMs: nowMs,
            awaitingFirstSnapshotAfterHello: false,
            isLastKnownStale: false,
          };

          // Apply the very first snapshot immediately so the user doesn't wait
          // an entire refresh cycle to see initial data.
          if (state.displayedSnapshot === null && !state.paused) {
            return applySnapshotFields(updated, msg, nowMs);
          }

          // Subsequent snapshots stay buffered until the next refresh tick,
          // Refresh now, or Resume.
          return updated;
        }

        case "ended": {
          const base: StreamSessionState = {
            ...state,
            status: "ended",
            endedReason: msg.reason,
            endedMessage: msg.message,
            reconnectAttempt: 0,
            nextReconnectAtMs: null,
            gaveUp: false,
          };
          // If a final buffered snapshot arrived before ended, show it immediately
          // unless paused.
          if (base.bufferedSnapshot !== null && !base.paused) {
            return applySnapshotFields(base, base.bufferedSnapshot, nowMs);
          }
          return base;
        }

        case "ping":
          return {
            ...state,
            // Ping proves socket liveness; snapshot staleness is tracked separately
            // via lastReceivedAtMs so a silent sampler still becomes stale.
          };

        case "blocker": {
          // Alerts always ingest even when the flamegraph view is paused.
          const item: StreamAlertItem = {
            id: `alert-${state.nextAlertSeq}`,
            kind: "blocker",
            data: msg,
          };
          return {
            ...state,
            nextAlertSeq: state.nextAlertSeq + 1,
            alerts: [item, ...state.alerts].slice(0, MAX_ALERTS_STORED),
            unreadAlerts: state.unreadAlerts + 1,
          };
        }

        case "hung_dump": {
          const item: StreamAlertItem = {
            id: `alert-${state.nextAlertSeq}`,
            kind: "hung_dump",
            data: msg,
          };
          return {
            ...state,
            nextAlertSeq: state.nextAlertSeq + 1,
            alerts: [item, ...state.alerts].slice(0, MAX_ALERTS_STORED),
            unreadAlerts: state.unreadAlerts + 1,
            activeHungDump: msg,
            activeHungDumpError: null,
          };
        }

        case "hung_dump_error": {
          const item: StreamAlertItem = {
            id: `alert-${state.nextAlertSeq}`,
            kind: "hung_dump_error",
            ts: new Date(nowMs).toISOString(),
            message: msg.message,
          };
          return {
            ...state,
            nextAlertSeq: state.nextAlertSeq + 1,
            alerts: [item, ...state.alerts].slice(0, MAX_ALERTS_STORED),
            unreadAlerts: state.unreadAlerts + 1,
            activeHungDumpError: msg.message,
          };
        }
      }
    }
  }
}

/**
 * Convert a live snapshot message into the exact same `ParsedFoldedProfile`
 * structure produced by `parseFoldedText()`, so it feeds the existing
 * Flamegraph, Top functions, and summary cards unchanged.
 */
export function snapshotToFoldedText(snapshot: StreamSnapshotMessage): string {
  return snapshot.stacks.map(([stack, count]) => `${stack} ${count}`).join("\n");
}

export function snapshotToProfile(
  snapshot: StreamSnapshotMessage,
): ParsedFoldedProfile {
  return parseFoldedText(snapshotToFoldedText(snapshot));
}

export function formatStreamTimestamp(isoTs: string | null): string {
  if (!isoTs) {
    return "—";
  }
  const date = new Date(isoTs);
  if (Number.isNaN(date.getTime())) {
    return isoTs;
  }
  return date.toLocaleTimeString(undefined, {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatSecondsAgo(fromMs: number | null, nowMs: number): string {
  if (fromMs === null) {
    return "—";
  }
  const sec = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
  return `${sec}s ago`;
}
