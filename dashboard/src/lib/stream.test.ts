import { describe, expect, it } from "vitest";
import day17StreamText from "../../public/samples/day17-stream-sample.jsonl?raw";
import { buildFlameTree } from "./folded";
import {
  createInitialStreamState,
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
    for (const line of lines) {
      state = streamReducer(state, { type: "raw_frame", data: line });
      if (state.lastSnapshot) {
        seenTotals.push(state.lastSnapshot.total_samples);
      }
    }

    expect(state.status).toBe("live");
    expect(state.hello?.protocol).toBe(1);
    expect(state.hello?.pid).toBeGreaterThan(0);
    expect(state.lastSeq).toBe(4);
    expect(state.malformedMessages).toBe(0);
    expect(state.ignoredMessages).toBe(0);
    expect(state.outOfOrderMessages).toBe(0);

    // Cumulative sample counts must never decrease across real snapshots.
    for (let i = 1; i < seenTotals.length; i += 1) {
      expect(seenTotals[i]).toBeGreaterThanOrEqual(seenTotals[i - 1]);
    }
    expect(state.totalSamples).toBeGreaterThan(0);
    expect(state.lastSnapshot).not.toBeNull();

    const profile = snapshotToProfile(state.lastSnapshot!);
    expect(profile.totalSamples).toBe(state.lastSnapshot!.total_samples);
    const tree = buildFlameTree(profile, { hideThreadRoots: false, rootLabel: "all" });
    expect(tree.value).toBe(profile.totalSamples);
    expect(tree.children.length).toBeGreaterThan(0);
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

  it("drops out-of-order snapshot sequence numbers", () => {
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
        interval_s: 1,
        async_aware: false,
      }),
    });
    state = streamReducer(state, {
      type: "raw_frame",
      data: JSON.stringify({
        type: "snapshot",
        seq: 3,
        ts: "2026-12-27T07:00:03Z",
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
        ts: "2026-12-27T07:00:02Z",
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
        ts: "2026-12-27T07:00:01Z",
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
    expect(state.lastSnapshot).not.toBeNull();
  });

  it("marks unexpected close as error and expected close as disconnected", () => {
    const connecting = streamReducer(createInitialStreamState(), {
      type: "connect_requested",
    });
    const errored = streamReducer(connecting, {
      type: "socket_closed",
      expected: false,
    });
    expect(errored.status).toBe("error");
    expect(errored.errorMessage).toContain("profiler.server");

    const disconnected = streamReducer(connecting, {
      type: "socket_closed",
      expected: true,
    });
    expect(disconnected.status).toBe("disconnected");
  });
});
