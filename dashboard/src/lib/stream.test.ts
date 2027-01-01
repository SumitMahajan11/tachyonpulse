import { afterEach, describe, expect, it, vi } from "vitest";
import day17StreamText from "../../public/samples/day17-stream-sample.jsonl?raw";
import { filterFlameTree } from "./filters";
import { buildFlameTree } from "./folded";
import {
  createInitialStreamState,
  getReconnectDelayMs,
  getRefreshIntervalMs,
  getStaleThresholdMs,
  MAX_RECONNECT_ATTEMPTS,
  parseStreamMessage,
  snapshotToProfile,
  streamReducer,
} from "./stream";

function loadRealStreamLines(): string[] {
  return day17StreamText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

describe("stream protocol parser and reducer (real captured fixture)", () => {
  it("reduces the real 5-message stream capture in order and builds a flame tree", () => {
    const lines = loadRealStreamLines();
    expect(lines.length).toBe(5);

    let state = streamReducer(createInitialStreamState(), {
      type: "connect_requested",
    });
    expect(state.status).toBe("connecting");

    const seenTotals: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      state = streamReducer(state, {
        type: "raw_frame",
        data: lines[i],
        nowMs: 1000 + i * 2000,
      });
      state = streamReducer(state, {
        type: "apply_buffered_refresh",
        nowMs: 1000 + i * 2000,
      });
      if (state.displayedSnapshot) {
        seenTotals.push(state.displayedSnapshot.total_samples);
      }
    }

    expect(state.status).toBe("live");
    expect(state.hello?.protocol).toBe(1);
    expect(state.hello?.pid).toBeGreaterThan(0);
    expect(state.lastSeq).toBe(4);
    expect(state.malformedMessages).toBe(0);
    expect(state.ignoredMessages).toBe(0);
    expect(state.outOfOrderMessages).toBe(0);

    for (let i = 1; i < seenTotals.length; i += 1) {
      expect(seenTotals[i]).toBeGreaterThanOrEqual(seenTotals[i - 1]);
    }
    expect(state.totalSamples).toBeGreaterThan(0);
    expect(state.displayedSnapshot).not.toBeNull();

    const profile = snapshotToProfile(state.displayedSnapshot!);
    expect(profile.totalSamples).toBe(state.displayedSnapshot!.total_samples);
    const tree = buildFlameTree(profile, { hideThreadRoots: false, rootLabel: "all" });
    expect(tree.value).toBe(profile.totalSamples);
    expect(tree.children.length).toBeGreaterThan(0);
  });

  it("persists min-share and hide-framework filters across refreshed real snapshots", () => {
    const lines = loadRealStreamLines();
    let state = streamReducer(createInitialStreamState(), { type: "connect_requested" });
    for (const line of lines) {
      state = streamReducer(state, { type: "raw_frame", data: line, nowMs: 1000 });
    }
    state = streamReducer(state, { type: "apply_buffered_refresh", nowMs: 3000 });
    const profile = snapshotToProfile(state.displayedSnapshot!);
    const rawTree = buildFlameTree(profile, { hideThreadRoots: false, rootLabel: "all" });
    const filtered = filterFlameTree(rawTree, { minSharePct: 5, hideFramework: true });

    expect(filtered.value).toBe(rawTree.value);
    const countNodes = (n: typeof rawTree): number =>
      1 + n.children.reduce((acc, c) => acc + countNodes(c), 0);
    expect(countNodes(filtered)).toBeLessThan(countNodes(rawTree));
  });
});

describe("Day 18 refresh cycle, pause/resume, stale, reconnect, hello-reset (SYNTHETIC)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const helloFrame = (pid = 100, interval_s = 2.0) =>
    JSON.stringify({
      type: "hello",
      protocol: 1,
      pid,
      rate_hz: 100,
      interval_s,
      async_aware: false,
    });

  const snapFrame = (seq: number, total: number) =>
    JSON.stringify({
      type: "snapshot",
      seq,
      ts: `2027-01-01T00:00:${String(seq).padStart(2, "0")}Z`,
      total_samples: total,
      samples_since_last: 10,
      stacks: [["tid:1;main.py:work:10", total]],
    });

  it("buffers 10 incoming messages and applies only the latest once per 2s cycle (fake timers)", () => {
    vi.useFakeTimers();
    let state = streamReducer(createInitialStreamState(), { type: "connect_requested" });
    state = streamReducer(state, { type: "raw_frame", data: helloFrame(10, 2.0), nowMs: 0 });
    // First snapshot displays immediately so initial view isn't empty.
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(1, 10), nowMs: 100 });
    expect(state.renderCount).toBe(1);
    expect(state.totalSamples).toBe(10);

    const intervalMs = getRefreshIntervalMs(state);
    expect(intervalMs).toBe(2000);

    const timer = setInterval(() => {
      state = streamReducer(state, { type: "apply_buffered_refresh", nowMs: Date.now() });
    }, intervalMs);

    for (let i = 2; i <= 11; i += 1) {
      state = streamReducer(state, { type: "raw_frame", data: snapFrame(i, i * 10), nowMs: 200 + i * 50 });
    }
    // Before the 2s tick fires, view is still on seq 1.
    expect(state.renderCount).toBe(1);
    expect(state.totalSamples).toBe(10);
    expect(state.bufferedSnapshot?.seq).toBe(11);

    vi.advanceTimersByTime(2000);
    expect(state.renderCount).toBe(2);
    expect(state.totalSamples).toBe(110);
    expect(state.bufferedSnapshot).toBeNull();

    // Another tick with no new snapshots does not trigger a redundant render.
    vi.advanceTimersByTime(2000);
    expect(state.renderCount).toBe(2);

    clearInterval(timer);
  });

  it("freezes view when paused, keeps buffering, and applies latest immediately on resume or refresh-now", () => {
    let state = streamReducer(createInitialStreamState(), { type: "connect_requested" });
    state = streamReducer(state, { type: "raw_frame", data: helloFrame(10, 2.0), nowMs: 0 });
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(1, 10), nowMs: 100 });
    state = streamReducer(state, { type: "set_paused", paused: true, nowMs: 200 });

    state = streamReducer(state, { type: "raw_frame", data: snapFrame(2, 20), nowMs: 500 });
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(3, 30), nowMs: 900 });
    // Regular refresh tick must NOT update while paused.
    state = streamReducer(state, { type: "apply_buffered_refresh", nowMs: 2000 });
    expect(state.totalSamples).toBe(10);
    expect(state.bufferedSnapshot?.seq).toBe(3);

    // Refresh now forces immediate apply even while paused.
    state = streamReducer(state, { type: "apply_buffered_refresh", nowMs: 2100, force: true });
    expect(state.totalSamples).toBe(30);
    expect(state.paused).toBe(true);

    // Buffer another frame and Resume -> applies immediately.
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(4, 40), nowMs: 2500 });
    state = streamReducer(state, { type: "set_paused", paused: false, nowMs: 2600 });
    expect(state.paused).toBe(false);
    expect(state.totalSamples).toBe(40);
  });

  it("detects stale state only after > 2.5x the interval without a snapshot", () => {
    let state = streamReducer(createInitialStreamState(), { type: "connect_requested" });
    state = streamReducer(state, { type: "raw_frame", data: helloFrame(10, 2.0), nowMs: 0 });
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(1, 10), nowMs: 1000 });

    expect(getStaleThresholdMs(state)).toBe(5000);

    // Exactly at threshold -> still live.
    state = streamReducer(state, { type: "check_stale", nowMs: 6000 });
    expect(state.status).toBe("live");

    // Past threshold -> stale.
    state = streamReducer(state, { type: "check_stale", nowMs: 6001 });
    expect(state.status).toBe("stale");
    expect(state.isLastKnownStale).toBe(true);

    // New snapshot recovers to live.
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(2, 20), nowMs: 7000 });
    expect(state.status).toBe("live");
    expect(state.isLastKnownStale).toBe(false);
  });

  it("computes exponential backoff (1s, 2s, 4s, max 15s) and handles give-up and manual disconnect", () => {
    const delays = Array.from({ length: MAX_RECONNECT_ATTEMPTS }, (_, idx) =>
      getReconnectDelayMs(idx + 1),
    );
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000, 15000]);

    let state = streamReducer(createInitialStreamState(), { type: "connect_requested" });
    state = streamReducer(state, { type: "raw_frame", data: helloFrame(10, 2.0), nowMs: 0 });
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(1, 42), nowMs: 100 });

    state = streamReducer(state, {
      type: "reconnect_scheduled",
      attempt: 2,
      delayMs: getReconnectDelayMs(2),
      nowMs: 1000,
    });
    expect(state.status).toBe("reconnecting");
    expect(state.reconnectAttempt).toBe(2);
    expect(state.nextReconnectAtMs).toBe(3000);
    // Last-known data is preserved consistently.
    expect(state.totalSamples).toBe(42);
    expect(state.isLastKnownStale).toBe(true);

    // Manual disconnect cancels reconnect state cleanly.
    const disconnected = streamReducer(state, { type: "disconnect_requested" });
    expect(disconnected.status).toBe("disconnected");
    expect(disconnected.nextReconnectAtMs).toBeNull();
    expect(disconnected.reconnectAttempt).toBe(0);

    // Give-up state keeps last known data and displays message.
    const gaveUp = streamReducer(state, { type: "reconnect_gave_up" });
    expect(gaveUp.status).toBe("error");
    expect(gaveUp.gaveUp).toBe(true);
    expect(gaveUp.errorMessage).toContain("click Connect");
    expect(gaveUp.totalSamples).toBe(42);
    expect(gaveUp.isLastKnownStale).toBe(true);
  });

  it("resets sequence tracking cleanly when a restarted server sends a new hello", () => {
    let state = streamReducer(createInitialStreamState(), { type: "connect_requested" });
    state = streamReducer(state, { type: "raw_frame", data: helloFrame(100, 2.0), nowMs: 0 });
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(5, 50), nowMs: 100 });
    expect(state.lastSeq).toBe(5);

    // Server restarts with new PID and sends seq=1.
    state = streamReducer(state, { type: "raw_frame", data: helloFrame(200, 2.0), nowMs: 5000 });
    expect(state.lastSeq).toBe(0);
    expect(state.hello?.pid).toBe(200);

    state = streamReducer(state, { type: "raw_frame", data: snapFrame(1, 12), nowMs: 5100 });
    expect(state.outOfOrderMessages).toBe(0);
    expect(state.lastSeq).toBe(1);
    expect(state.bufferedSnapshot?.total_samples).toBe(12);
  });

  it("preserves last-known counter on failed reconnect request", () => {
    let state = streamReducer(createInitialStreamState(), { type: "connect_requested" });
    state = streamReducer(state, { type: "raw_frame", data: helloFrame(100, 2.0), nowMs: 0 });
    state = streamReducer(state, { type: "raw_frame", data: snapFrame(1, 774), nowMs: 100 });

    state = streamReducer(state, { type: "connect_requested", preserveLastData: true });
    expect(state.status).toBe("connecting");
    expect(state.totalSamples).toBe(774);
    expect(state.isLastKnownStale).toBe(true);
  });
});

describe("stream edge cases (SYNTHETIC)", () => {
  it("ignores malformed JSON frames and counts them", () => {
    expect(parseStreamMessage("{not-json").kind).toBe("malformed");
    expect(parseStreamMessage(JSON.stringify({ type: "snapshot", seq: "bad" })).kind).toBe(
      "malformed",
    );

    let state = createInitialStreamState();
    state = streamReducer(state, { type: "raw_frame", data: "{broken" });
    expect(state.malformedMessages).toBe(1);
    expect(state.status).toBe("disconnected");
  });

  it("ignores unknown message types without failing", () => {
    const raw = JSON.stringify({ type: "future_event", payload: 123 });
    expect(parseStreamMessage(raw).kind).toBe("unknown");

    const state = streamReducer(createInitialStreamState(), {
      type: "raw_frame",
      data: raw,
    });
    expect(state.ignoredMessages).toBe(1);
    expect(state.malformedMessages).toBe(0);
  });

  it("drops out-of-order snapshot sequence numbers within the same session", () => {
    let state = streamReducer(createInitialStreamState(), {
      type: "connect_requested",
    });
    state = streamReducer(state, {
      type: "raw_frame",
      data: JSON.stringify({
        type: "hello",
        protocol: 1,
        pid: 1,
        rate_hz: 100,
        interval_s: 2,
        async_aware: false,
      }),
    });
    state = streamReducer(state, {
      type: "raw_frame",
      data: JSON.stringify({
        type: "snapshot",
        seq: 3,
        ts: "2027-01-01T00:00:03Z",
        total_samples: 30,
        samples_since_last: 10,
        stacks: [["tid:1;a.py:f:1", 30]],
      }),
    });
    state = streamReducer(state, {
      type: "raw_frame",
      data: JSON.stringify({
        type: "snapshot",
        seq: 2,
        ts: "2027-01-01T00:00:02Z",
        total_samples: 20,
        samples_since_last: 10,
        stacks: [["tid:1;a.py:f:1", 20]],
      }),
    });

    expect(state.lastSeq).toBe(3);
    expect(state.totalSamples).toBe(30);
    expect(state.outOfOrderMessages).toBe(1);
  });

  it("transitions cleanly to ended state while preserving the last snapshot", () => {
    let state = streamReducer(createInitialStreamState(), {
      type: "connect_requested",
    });
    state = streamReducer(state, {
      type: "raw_frame",
      data: JSON.stringify({
        type: "snapshot",
        seq: 1,
        ts: "2027-01-01T00:00:01Z",
        total_samples: 12,
        samples_since_last: 12,
        stacks: [["tid:1;main.py:work:10", 12]],
      }),
    });
    state = streamReducer(state, {
      type: "raw_frame",
      data: JSON.stringify({
        type: "ended",
        reason: "target_exited",
        message: "Target process PID 1 has exited.",
      }),
    });

    expect(state.status).toBe("ended");
    expect(state.endedReason).toBe("target_exited");
    expect(state.endedMessage).toBe("Target process PID 1 has exited.");
    expect(state.totalSamples).toBe(12);
    expect(state.displayedSnapshot).not.toBeNull();
  });
});
