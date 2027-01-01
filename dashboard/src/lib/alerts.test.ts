import { describe, expect, it } from "vitest";
import day19AlertsText from "../../public/samples/day19-alerts-sample.jsonl?raw";
import {
  BLOCKER_RATE_LIMIT_PER_SEC,
  createInitialStreamState,
  parseStreamMessage,
  streamReducer,
} from "./stream";

function loadRealLines(): string[] {
  return day19AlertsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

describe("Day 19 alerts and hung_dump messages (real captured fixture)", () => {
  it("parses and reduces the real day19-alerts-sample.jsonl sequence", () => {
    const lines = loadRealLines();
    expect(lines.length).toBeGreaterThanOrEqual(4);

    let state = streamReducer(createInitialStreamState(), {
      type: "connect_requested",
    });

    for (let i = 0; i < lines.length; i += 1) {
      state = streamReducer(state, {
        type: "raw_frame",
        data: lines[i],
        nowMs: 1000 + i * 200,
      });
    }

    expect(state.malformedMessages).toBe(0);
    expect(state.ignoredMessages).toBe(0);

    const blockerAlerts = state.alerts.filter((a) => a.kind === "blocker");
    const hungAlerts = state.alerts.filter((a) => a.kind === "hung_dump");
    expect(blockerAlerts.length).toBeGreaterThanOrEqual(1);
    expect(hungAlerts.length).toBe(1);
    expect(state.unreadAlerts).toBe(state.alerts.length);
    expect(state.activeHungDump).not.toBeNull();
    expect(state.activeHungDump?.threads).toBeGreaterThanOrEqual(1);
    expect(state.activeHungDump?.tasks).toBeGreaterThanOrEqual(1);
    expect(state.activeHungDump?.reason).toBe("health_timeout");
  });
});

describe("Day 19 alerts edge cases (SYNTHETIC)", () => {
  it("ingests blocker alerts even when the flamegraph view is paused", () => {
    let state = streamReducer(createInitialStreamState(), {
      type: "connect_requested",
    });
    state = streamReducer(state, {
      type: "set_paused",
      paused: true,
      nowMs: 100,
    });
    state = streamReducer(state, {
      type: "raw_frame",
      data: JSON.stringify({
        type: "blocker",
        ts: "2027-01-01T00:00:01Z",
        duration_ms: 85.4,
        callback: "slow_fn",
        source_file: "app.py",
        source_line: 42,
        thread_id: 1234,
      }),
      nowMs: 200,
    });

    expect(state.paused).toBe(true);
    expect(state.alerts.length).toBe(1);
    expect(state.unreadAlerts).toBe(1);
    expect(state.alerts[0].kind).toBe("blocker");
  });

  it("handles hung_dump_error, read/dismiss/clear actions, and rate-limit constant", () => {
    expect(BLOCKER_RATE_LIMIT_PER_SEC).toBe(20);

    let state = streamReducer(createInitialStreamState(), {
      type: "raw_frame",
      data: JSON.stringify({
        type: "hung_dump_error",
        message: "Permission denied",
      }),
      nowMs: 500,
    });
    expect(state.activeHungDumpError).toBe("Permission denied");
    expect(state.unreadAlerts).toBe(1);

    state = streamReducer(state, { type: "mark_alerts_read" });
    expect(state.unreadAlerts).toBe(0);

    state = streamReducer(state, { type: "dismiss_hung_banner" });
    expect(state.activeHungDumpError).toBeNull();
    // Entry persists in the alerts history list.
    expect(state.alerts.length).toBe(1);

    state = streamReducer(state, { type: "clear_alerts" });
    expect(state.alerts.length).toBe(0);
  });

  it("rejects malformed blocker and hung_dump frames", () => {
    expect(
      parseStreamMessage(JSON.stringify({ type: "blocker", duration_ms: "bad" })).kind,
    ).toBe("malformed");
    expect(
      parseStreamMessage(JSON.stringify({ type: "hung_dump", pid: 1 })).kind,
    ).toBe("malformed");
    expect(
      parseStreamMessage(JSON.stringify({ type: "hung_dump_error" })).kind,
    ).toBe("malformed");
  });
});
