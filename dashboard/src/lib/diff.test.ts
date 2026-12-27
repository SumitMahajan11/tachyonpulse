import { describe, expect, it } from "vitest";
import day16SelfText from "../../public/samples/day16-diff.json?raw";
import day16CumText from "../../public/samples/day16-diff-cumulative.json?raw";
import { countDiffStatuses, formatDeltaPp, parseDiffJson } from "./diff";

describe("parseDiffJson (real Day 16 snapshots)", () => {
  it("parses the real day16-diff.json self-share diff accurately", () => {
    const diff = parseDiffJson(day16SelfText);
    expect(diff.by).toBe("self");
    expect(diff.before.total_samples).toBe(476);
    expect(diff.after.total_samples).toBe(490);
    expect(diff.rows.length).toBeGreaterThan(5);

    const block = diff.rows.find((r) => r.function === "main.py:block");
    expect(block).toBeDefined();
    expect(block?.status).toBe("new");
    expect(block?.after).toBe(193);
    expect(block?.category).toBe("app");

    const cpu = diff.rows.find((r) => r.function === "main.py:_cpu_burn");
    expect(cpu).toBeDefined();
    expect(cpu?.status).toBe("improved");
    expect(cpu?.delta_share_pp).toBeLessThan(0);

    const counts = countDiffStatuses(diff.rows);
    expect(counts.all).toBe(diff.rows.length);
    expect(counts.new).toBeGreaterThanOrEqual(1);
    expect(counts.improved).toBeGreaterThanOrEqual(1);
  });

  it("parses the real day16-diff-cumulative.json cumulative diff", () => {
    const diff = parseDiffJson(day16CumText);
    expect(diff.by).toBe("cumulative");
    expect(diff.rows.length).toBeGreaterThan(diff.rows.length * 0);
  });

  it("formats signed percentage-point deltas", () => {
    expect(formatDeltaPp(39.3878)).toBe("+39.39 pp");
    expect(formatDeltaPp(-7.2269)).toBe("-7.23 pp");
    expect(formatDeltaPp(0)).toBe("0.00 pp");
  });

  it("rejects malformed JSON cleanly", () => {
    expect(() => parseDiffJson("{not valid json")).toThrow(/Failed to parse snapshot diff JSON/);
  });
});
