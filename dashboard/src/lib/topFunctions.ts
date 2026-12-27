/**
 * Aggregates self and cumulative sample metrics per function from a parsed
 * folded-stack profile for the Top Functions table.
 */

import { classifyFrame, type FrameCategory } from "./classify";
import type { ParsedFoldedProfile } from "./folded";

export interface TopFunctionRow {
  key: string;
  name: string;
  file: string | null;
  line: number | null;
  category: FrameCategory;
  selfSamples: number;
  selfPct: number;
  cumulativeSamples: number;
  cumulativePct: number;
  callCount: number;
}

/**
 * Compute per-function self and cumulative sample totals.
 * Cumulative counts each distinct function at most once per stack (matching `profiler.diff`).
 */
export function computeTopFunctions(profile: ParsedFoldedProfile): TopFunctionRow[] {
  const total = profile.totalSamples || 1;
  const map = new Map<string, TopFunctionRow>();

  for (const entry of profile.entries) {
    const seenInStack = new Set<string>();
    const frames = entry.frames;

    for (let i = 0; i < frames.length; i += 1) {
      const f = frames[i];
      if (f.kind === "thread") {
        continue;
      }
      const key = f.file ? `${f.file}:${f.label}` : f.label;
      let row = map.get(key);
      if (!row) {
        row = {
          key,
          name: f.label,
          file: f.file,
          line: f.line,
          category: classifyFrame({
            raw: f.raw,
            name: f.label,
            file: f.file,
            kind: f.kind,
          }),
          selfSamples: 0,
          selfPct: 0,
          cumulativeSamples: 0,
          cumulativePct: 0,
          callCount: 0,
        };
        map.set(key, row);
      }

      if (!seenInStack.has(key)) {
        seenInStack.add(key);
        row.cumulativeSamples += entry.count;
        row.callCount += 1;
      }

      if (i === frames.length - 1) {
        row.selfSamples += entry.count;
      }
    }
  }

  const rows = Array.from(map.values());
  for (const row of rows) {
    row.selfPct = (row.selfSamples / total) * 100;
    row.cumulativePct = (row.cumulativeSamples / total) * 100;
  }

  rows.sort(
    (a, b) =>
      b.selfSamples - a.selfSamples ||
      b.cumulativeSamples - a.cumulativeSamples ||
      a.name.localeCompare(b.name),
  );
  return rows;
}
