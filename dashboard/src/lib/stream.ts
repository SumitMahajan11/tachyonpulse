/**
 * WebSocket live-stream message types, parser, reducer, and profile adapter
 * for TachyonPulse `python -m profiler.server` (protocol v1).
 */

import {
  parseFoldedText,
  type ParsedFoldedProfile,
} from "./folded";

export type StreamConnectionState =
  | "disconnected"
  | "connecting"
  | "live"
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

export type StreamMessage =
  | StreamHelloMessage
  | StreamSnapshotMessage
  | StreamEndedMessage
  | StreamPingMessage;

export interface StreamSessionState {
  status: StreamConnectionState;
  hello: StreamHelloMessage | null;
  lastSnapshot: StreamSnapshotMessage | null;
  lastSeq: number;
  lastUpdateTs: string | null;
  totalSamples: number;
  samplesSinceLast: number;
  truncated: boolean;
  droppedSamples: number;
  endedReason: StreamEndReason | null;
  endedMessage: string | null;
  errorMessage: string | null;
  ignoredMessages: number;
  malformedMessages: number;
  outOfOrderMessages: number;
}

export const DEFAULT_STREAM_URL = "ws://127.0.0.1:8765/ws";

export function createInitialStreamState(): StreamSessionState {
  return {
    status: "disconnected",
    hello: null,
    lastSnapshot: null,
    lastSeq: 0,
    lastUpdateTs: null,
    totalSamples: 0,
    samplesSinceLast: 0,
    truncated: false,
    droppedSamples: 0,
    endedReason: null,
    endedMessage: null,
    errorMessage: null,
    ignoredMessages: 0,
    malformedMessages: 0,
    outOfOrderMessages: 0,
  };
}

export type StreamEvent =
  | { type: "connect_requested" }
  | { type: "disconnect_requested" }
  | { type: "socket_error"; message: string }
  | { type: "socket_closed"; expected: boolean }
  | { type: "raw_frame"; data: string };

const VALID_END_REASONS = new Set<string>([
  "target_exited",
  "server_stopped",
  "error",
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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
    case "connect_requested":
      return {
        ...createInitialStreamState(),
        status: "connecting",
      };

    case "disconnect_requested":
      return {
        ...state,
        status: "disconnected",
        errorMessage: null,
      };

    case "socket_error":
      return {
        ...state,
        status: "error",
        errorMessage: event.message,
      };

    case "socket_closed":
      if (state.status === "ended" || state.status === "error") {
        return state;
      }
      if (event.expected) {
        return {
          ...state,
          status: "disconnected",
        };
      }
      return {
        ...state,
        status: "error",
        errorMessage:
          state.errorMessage ??
          "WebSocket connection closed unexpectedly. Check that profiler.server is running.",
      };

    case "raw_frame": {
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
        case "hello":
          return {
            ...state,
            status: "live",
            hello: msg,
            errorMessage: null,
            endedReason: null,
            endedMessage: null,
          };

        case "snapshot": {
          // Ignore out-of-order or duplicate sequence numbers.
          if (msg.seq <= state.lastSeq) {
            return {
              ...state,
              outOfOrderMessages: state.outOfOrderMessages + 1,
            };
          }
          return {
            ...state,
            status: state.status === "ended" ? "ended" : "live",
            lastSnapshot: msg,
            lastSeq: msg.seq,
            lastUpdateTs: msg.ts,
            totalSamples: msg.total_samples,
            samplesSinceLast: msg.samples_since_last,
            truncated: msg.truncated === true,
            droppedSamples: msg.dropped_samples ?? 0,
          };
        }

        case "ended":
          return {
            ...state,
            status: "ended",
            endedReason: msg.reason,
            endedMessage: msg.message,
          };

        case "ping":
          return state;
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
