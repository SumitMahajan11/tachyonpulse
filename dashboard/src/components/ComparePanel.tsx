import { useMemo, useState } from "react";
import { CATEGORY_LABELS } from "../lib/classify";
import {
  countDiffStatuses,
  formatDeltaPp,
  type DiffMode,
  type DiffStatus,
  type ParsedSnapshotDiff,
} from "../lib/diff";

export interface ComparePanelProps {
  selfDiff: ParsedSnapshotDiff | null;
  cumulativeDiff: ParsedSnapshotDiff | null;
  loading: boolean;
  error: string | null;
  searchQuery: string;
}

const STATUS_OPTIONS: Array<DiffStatus | "all"> = [
  "all",
  "new",
  "regressed",
  "improved",
  "removed",
  "unchanged",
];

const STATUS_LABELS: Record<DiffStatus | "all", string> = {
  all: "All",
  new: "New",
  regressed: "Regressed",
  improved: "Improved",
  removed: "Removed",
  unchanged: "Unchanged",
};

export function ComparePanel({
  selfDiff,
  cumulativeDiff,
  loading,
  error,
  searchQuery,
}: ComparePanelProps) {
  const [mode, setMode] = useState<DiffMode>("self");
  const [statusFilter, setStatusFilter] = useState<DiffStatus | "all">("all");

  const activeDiff = mode === "cumulative" && cumulativeDiff ? cumulativeDiff : selfDiff;

  const statusCounts = useMemo(
    () => countDiffStatuses(activeDiff?.rows ?? []),
    [activeDiff],
  );

  const filteredRows = useMemo(() => {
    if (!activeDiff) {
      return [];
    }
    const q = searchQuery.trim().toLowerCase();
    return activeDiff.rows.filter((row) => {
      if (statusFilter !== "all" && row.status !== statusFilter) {
        return false;
      }
      if (q && !row.function.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [activeDiff, statusFilter, searchQuery]);

  // Top movers for the diverging horizontal bar chart.
  const chartRows = useMemo(() => {
    const candidates = [...filteredRows].sort(
      (a, b) => Math.abs(b.delta_share_pp) - Math.abs(a.delta_share_pp),
    );
    return candidates.slice(0, 10);
  }, [filteredRows]);

  const maxAbsDelta = useMemo(() => {
    return Math.max(
      1,
      ...chartRows.map((r) => Math.abs(r.delta_share_pp)),
    );
  }, [chartRows]);

  if (loading && !activeDiff) {
    return (
      <div className="empty-state">
        <p className="empty-state-title">Loading snapshot comparison...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="notice-error" role="alert">
        {error}
      </div>
    );
  }

  if (!activeDiff) {
    return (
      <div className="empty-state">
        <p className="empty-state-title">No snapshot diff loaded</p>
        <p className="empty-state-body">
          Generate a diff JSON with <code>python -m profiler.diff --format json</code>.
        </p>
      </div>
    );
  }

  return (
    <section className="panel-card" aria-labelledby="compare-heading">
      <div className="panel-top">
        <div>
          <h2 id="compare-heading" className="panel-title">
            Snapshot comparison (Day 16 real diff)
          </h2>
          <p className="panel-subtitle">
            Comparing <code>{activeDiff.before.source.split(/[\\/]/).pop()}</code> (
            {activeDiff.before.total_samples} samples) vs{" "}
            <code>{activeDiff.after.source.split(/[\\/]/).pop()}</code> (
            {activeDiff.after.total_samples} samples). Threshold: {activeDiff.min_delta_pct.toFixed(1)}{" "}
            pp.
          </p>
        </div>

        <div className="segmented" role="group" aria-label="Diff metric mode">
          <button
            type="button"
            className={mode === "self" ? "seg-btn seg-btn-active" : "seg-btn"}
            aria-pressed={mode === "self"}
            onClick={() => setMode("self")}
          >
            Self share
          </button>
          <button
            type="button"
            className={mode === "cumulative" ? "seg-btn seg-btn-active" : "seg-btn"}
            aria-pressed={mode === "cumulative"}
            disabled={!cumulativeDiff}
            onClick={() => setMode("cumulative")}
          >
            Cumulative share
          </button>
        </div>
      </div>

      {/* Plain-language guide + real caveat from docs/snapshot-diff.md */}
      <div className="caveat-banner" role="note">
        <strong>How to read this diff:</strong> Positive values (orange) indicate a function grew
        as a share of samples; negative values (teal) indicate its share shrank.{" "}
        <strong>Caveat:</strong> Shares compare relative sample distribution, not absolute
        per-request speed. For example, in Day 16, adding <code>/block</code> took ~39% of
        wall-clock samples, which lowered <code>_cpu_burn</code>&apos;s share from 38.66% to 31.43%
        even though each <code>/cpu</code> call ran 8× more iterations.
      </div>

      {!activeDiff.time_available && activeDiff.time_note && (
        <div className="notice-subtle">{activeDiff.time_note}</div>
      )}

      {/* Diverging bar chart */}
      <div className="chart-box">
        <div className="chart-header">
          <span className="chart-title">Top function shifts (share points, pp)</span>
          <div className="legend-inline">
            <span className="legend-item">
              <span className="legend-swatch swatch-diff-neg" aria-hidden="true" />
              Decreased share
            </span>
            <span className="legend-item">
              <span className="legend-swatch swatch-diff-pos" aria-hidden="true" />
              Increased share
            </span>
          </div>
        </div>

        <div className="diverging-list">
          {chartRows.map((row) => {
            const widthPct = Math.max(
              2,
              (Math.abs(row.delta_share_pp) / maxAbsDelta) * 100,
            );
            const isPos = row.delta_share_pp > 0;
            const isNeg = row.delta_share_pp < 0;
            return (
              <div key={row.function} className="diverging-row">
                <div className="diverging-label" title={row.function}>
                  {row.function}
                </div>
                <div className="diverging-track">
                  <div className="diverging-half diverging-left">
                    {isNeg && (
                      <div
                        className="diverging-bar diverging-bar-neg"
                        style={{ width: `${widthPct}%` }}
                      />
                    )}
                  </div>
                  <div className="diverging-axis" aria-hidden="true" />
                  <div className="diverging-half diverging-right">
                    {isPos && (
                      <div
                        className="diverging-bar diverging-bar-pos"
                        style={{ width: `${widthPct}%` }}
                      />
                    )}
                  </div>
                </div>
                <div
                  className={`diverging-val mono-cell ${
                    isPos ? "val-pos" : isNeg ? "val-neg" : ""
                  }`}
                >
                  {formatDeltaPp(row.delta_share_pp)}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Status filter chips */}
      <div className="chip-row" role="group" aria-label="Filter diff rows by status">
        {STATUS_OPTIONS.map((st) => (
          <button
            key={st}
            type="button"
            className={statusFilter === st ? "chip chip-active" : "chip"}
            aria-pressed={statusFilter === st}
            onClick={() => setStatusFilter(st)}
          >
            {STATUS_LABELS[st]} ({statusCounts[st]})
          </button>
        ))}
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Function</th>
              <th scope="col">Category</th>
              <th scope="col">Before</th>
              <th scope="col">After</th>
              <th scope="col">Delta</th>
              <th scope="col">Delta share</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((row) => (
              <tr key={row.function}>
                <td className="mono-cell fn-name-cell">{row.function}</td>
                <td>
                  <span className={`cat-chip cat-chip-${row.category}`}>
                    {CATEGORY_LABELS[row.category]}
                  </span>
                </td>
                <td className="mono-cell">
                  {row.before} ({row.before_share_pct.toFixed(2)}%)
                </td>
                <td className="mono-cell">
                  {row.after} ({row.after_share_pct.toFixed(2)}%)
                </td>
                <td className="mono-cell">
                  {row.delta > 0 ? `+${row.delta}` : row.delta}
                </td>
                <td
                  className={`mono-cell ${
                    row.delta_share_pp > 0
                      ? "val-pos"
                      : row.delta_share_pp < 0
                        ? "val-neg"
                        : ""
                  }`}
                >
                  {formatDeltaPp(row.delta_share_pp)}
                </td>
                <td>
                  <span className={`diff-chip diff-chip-${row.status}`}>{row.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
