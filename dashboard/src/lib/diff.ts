/**
 * Typed parser and helpers for `profiler.diff --format json` output.
 */

import { classifyFunctionKey, type FrameCategory } from "./classify";

export type DiffStatus = "new" | "removed" | "regressed" | "improved" | "unchanged";
export type DiffMode = "self" | "cumulative";

export interface SnapshotMeta {
  source: string;
  kind: string;
  total_samples: number;
  unique_stacks: number;
  rate_hz: number | null;
  duration_s: number | null;
  schema_version: string | null;
}

export interface DiffRow {
  function: string;
  before: number;
  after: number;
  delta: number;
  before_share_pct: number;
  after_share_pct: number;
  delta_share_pp: number;
  rel_change_pct: number | null;
  status: DiffStatus;
  before_ms?: number | null;
  after_ms?: number | null;
  delta_ms?: number | null;
  category: FrameCategory;
}

export interface ParsedSnapshotDiff {
  by: DiffMode;
  by_line: boolean;
  min_delta_pct: number;
  time_available: boolean;
  time_note: string | null;
  before: SnapshotMeta;
  after: SnapshotMeta;
  total_functions: number;
  rows: DiffRow[];
}

const VALID_STATUSES = new Set<DiffStatus>([
  "new",
  "removed",
  "regressed",
  "improved",
  "unchanged",
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseSnapshotMeta(raw: unknown, label: string): SnapshotMeta {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`Invalid diff JSON: missing "${label}" metadata.`);
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.source !== "string" || !isFiniteNumber(rec.total_samples)) {
    throw new Error(`Invalid diff JSON: "${label}" is missing source or total_samples.`);
  }
  return {
    source: rec.source,
    kind: typeof rec.kind === "string" ? rec.kind : "folded",
    total_samples: rec.total_samples,
    unique_stacks: isFiniteNumber(rec.unique_stacks) ? rec.unique_stacks : 0,
    rate_hz: isFiniteNumber(rec.rate_hz) ? rec.rate_hz : null,
    duration_s: isFiniteNumber(rec.duration_s) ? rec.duration_s : null,
    schema_version: typeof rec.schema_version === "string" ? rec.schema_version : null,
  };
}

/**
 * Parse and validate JSON text produced by `python -m profiler.diff ... --format json`.
 */
export function parseDiffJson(text: string): ParsedSnapshotDiff {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Failed to parse snapshot diff JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid diff JSON: expected a top-level object.");
  }

  const rec = raw as Record<string, unknown>;
  const by: DiffMode = rec.by === "cumulative" ? "cumulative" : "self";
  const rowsRaw = Array.isArray(rec.rows) ? rec.rows : null;
  if (!rowsRaw) {
    throw new Error('Invalid diff JSON: missing "rows" array.');
  }

  const rows: DiffRow[] = rowsRaw.map((entry, idx) => {
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`Invalid diff JSON: row ${idx} is not an object.`);
    }
    const r = entry as Record<string, unknown>;
    if (typeof r.function !== "string" || !isFiniteNumber(r.delta_share_pp)) {
      throw new Error(`Invalid diff JSON: row ${idx} missing function or delta_share_pp.`);
    }
    const statusCandidate = String(r.status ?? "unchanged") as DiffStatus;
    const status: DiffStatus = VALID_STATUSES.has(statusCandidate) ? statusCandidate : "unchanged";

    return {
      function: r.function,
      before: isFiniteNumber(r.before) ? r.before : 0,
      after: isFiniteNumber(r.after) ? r.after : 0,
      delta: isFiniteNumber(r.delta) ? r.delta : 0,
      before_share_pct: isFiniteNumber(r.before_share_pct) ? r.before_share_pct : 0,
      after_share_pct: isFiniteNumber(r.after_share_pct) ? r.after_share_pct : 0,
      delta_share_pp: r.delta_share_pp,
      rel_change_pct: isFiniteNumber(r.rel_change_pct) ? r.rel_change_pct : null,
      status,
      before_ms: isFiniteNumber(r.before_ms) ? r.before_ms : null,
      after_ms: isFiniteNumber(r.after_ms) ? r.after_ms : null,
      delta_ms: isFiniteNumber(r.delta_ms) ? r.delta_ms : null,
      category: classifyFunctionKey(r.function),
    };
  });

  return {
    by,
    by_line: Boolean(rec.by_line),
    min_delta_pct: isFiniteNumber(rec.min_delta_pct) ? rec.min_delta_pct : 1.0,
    time_available: Boolean(rec.time_available),
    time_note: typeof rec.time_note === "string" ? rec.time_note : null,
    before: parseSnapshotMeta(rec.before, "before"),
    after: parseSnapshotMeta(rec.after, "after"),
    total_functions: isFiniteNumber(rec.total_functions) ? rec.total_functions : rows.length,
    rows,
  };
}

/** Counts of rows by status for filter chips. */
export function countDiffStatuses(rows: DiffRow[]): Record<DiffStatus | "all", number> {
  const counts: Record<DiffStatus | "all", number> = {
    all: rows.length,
    new: 0,
    removed: 0,
    regressed: 0,
    improved: 0,
    unchanged: 0,
  };
  for (const row of rows) {
    counts[row.status] += 1;
  }
  return counts;
}

/**
 * Format signed percentage-point delta (e.g. `+39.39 pp` or `-7.23 pp`).
 */
export function formatDeltaPp(deltaPp: number): string {
  const sign = deltaPp > 0 ? "+" : "";
  return `${sign}${deltaPp.toFixed(2)} pp`;
}
