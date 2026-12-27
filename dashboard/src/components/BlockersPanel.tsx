import { useMemo, useRef, useState } from "react";
import {
  computeBlockerStats,
  formatSourceLocation,
  formatTimestamp,
  getBlockerSeverity,
  sortBlockerEvents,
  type DurationSortDirection,
  type ParsedBlockerLog,
} from "../lib/blockers";
import { UploadIcon } from "./Icons";

export interface BlockersPanelProps {
  log: ParsedBlockerLog | null;
  sourceName: string;
  loading: boolean;
  error: string | null;
  onLoadSample: () => void;
  onOpenFile: (file: File) => void;
  thresholdMs?: number;
}

const CHART_WIDTH = 920;
const CHART_HEIGHT = 210;
const PAD = { top: 20, right: 24, bottom: 32, left: 56 };

export function BlockersPanel({
  log,
  sourceName,
  loading,
  error,
  onLoadSample,
  onOpenFile,
  thresholdMs = 20,
}: BlockersPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [sortDir, setSortDir] = useState<DurationSortDirection>("desc");
  const [selectedEventKey, setSelectedEventKey] = useState<string | null>(null);

  const eventKey = (ev: { timestamp: string; thread_id: number; duration_ms: number }) =>
    `${ev.timestamp}|${ev.thread_id}|${ev.duration_ms}`;

  const stats = useMemo(() => computeBlockerStats(log?.events ?? []), [log]);

  const sortedEvents = useMemo(() => {
    if (!log) {
      return [];
    }
    return sortBlockerEvents(log.events, sortDir);
  }, [log, sortDir]);

  const chartData = useMemo(() => {
    if (!log || log.events.length === 0) {
      return null;
    }
    const points = log.events.map((ev) => ({
      ev,
      key: eventKey(ev),
      t: new Date(ev.timestamp).getTime(),
    }));
    const validTimes = points.map((p) => p.t).filter((t) => Number.isFinite(t));
    const minT = validTimes.length > 0 ? Math.min(...validTimes) : 0;
    const maxT = validTimes.length > 0 ? Math.max(...validTimes) : 1;
    const spanT = Math.max(1, maxT - minT);

    const maxY = Math.max(thresholdMs * 1.4, stats.maxMs * 1.15, 10);
    const innerW = CHART_WIDTH - PAD.left - PAD.right;
    const innerH = CHART_HEIGHT - PAD.top - PAD.bottom;

    const toX = (t: number, idx: number) =>
      validTimes.length > 1
        ? PAD.left + ((t - minT) / spanT) * innerW
        : PAD.left + (idx / Math.max(1, points.length - 1)) * innerW;

    const toY = (dur: number) => PAD.top + innerH - (dur / maxY) * innerH;

    const mapped = points.map((p, idx) => ({
      ...p,
      cx: toX(p.t, idx),
      cy: toY(p.ev.duration_ms),
      severity: getBlockerSeverity(p.ev.duration_ms, thresholdMs),
    }));

    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({
      val: maxY * f,
      y: toY(maxY * f),
    }));

    return {
      points: mapped,
      thresholdY: toY(thresholdMs),
      ticks,
      durationSpanSec: spanT / 1000,
    };
  }, [log, stats.maxMs, thresholdMs]);

  const toggleSort = () => {
    setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
  };

  return (
    <section className="panel-card" aria-labelledby="blockers-heading">
      <div className="panel-top">
        <div>
          <h2 id="blockers-heading" className="panel-title">
            Event-loop blocker events
          </h2>
          <p className="panel-subtitle">
            Source: <code>{sourceName || "none loaded"}</code> · Threshold: {thresholdMs} ms
          </p>
        </div>

        <div className="toolbar-group">
          <input
            ref={fileInputRef}
            id="blocker-file-input"
            type="file"
            accept=".jsonl,.json,.txt"
            className="file-input-hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                onOpenFile(file);
              }
              event.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading}
          >
            <UploadIcon size={14} /> Open .jsonl
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={onLoadSample}
            disabled={loading}
          >
            {loading ? "Loading..." : "Load real blockers"}
          </button>
        </div>
      </div>

      {error && (
        <div className="notice-error" role="alert">
          {error}
        </div>
      )}

      {log && log.skippedLines > 0 && (
        <div className="notice-warn" role="status">
          Skipped {log.skippedLines} malformed {log.skippedLines === 1 ? "line" : "lines"} while
          parsing {sourceName}.
        </div>
      )}

      {log && (
        <div className="stat-row" aria-label="Blocker summary">
          <div className="stat-tile">
            <span className="stat-label">Events</span>
            <span className="stat-value">{stats.count}</span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">Max duration</span>
            <span className="stat-value">
              {stats.count > 0 ? `${stats.maxMs.toFixed(3)} ms` : "—"}
            </span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">Mean</span>
            <span className="stat-value">
              {stats.count > 0 ? `${stats.meanMs.toFixed(2)} ms` : "—"}
            </span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">p95</span>
            <span className="stat-value">
              {stats.count > 0 ? `${stats.p95Ms.toFixed(2)} ms` : "—"}
            </span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">Skipped lines</span>
            <span className="stat-value">{log.skippedLines}</span>
          </div>
        </div>
      )}

      {chartData && (
        <div className="chart-box">
          <div className="chart-header">
            <span className="chart-title">Blocker duration over time</span>
            <span className="chart-caption">
              Window: {chartData.durationSpanSec.toFixed(1)} s · Click a dot or table row to link
            </span>
          </div>
          <div className="chart-scroll">
            <svg
              className="blocker-chart-svg"
              viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
              role="img"
              aria-label={`Timeline of ${stats.count} blocker events with threshold at ${thresholdMs} ms`}
            >
              {chartData.ticks.map((tick) => (
                <g key={tick.val.toFixed(1)}>
                  <line
                    x1={PAD.left}
                    y1={tick.y}
                    x2={CHART_WIDTH - PAD.right}
                    y2={tick.y}
                    className="chart-gridline"
                  />
                  <text
                    x={PAD.left - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    className="chart-axis-text"
                  >
                    {tick.val.toFixed(0)}
                  </text>
                </g>
              ))}

              {/* Threshold reference line */}
              <line
                x1={PAD.left}
                y1={chartData.thresholdY}
                x2={CHART_WIDTH - PAD.right}
                y2={chartData.thresholdY}
                className="chart-threshold-line"
              />
              <rect
                x={CHART_WIDTH - PAD.right - 134}
                y={chartData.thresholdY - 22}
                width={134}
                height={18}
                rx={3}
                fill="var(--bg-inset)"
                opacity={0.94}
              />
              <text
                x={CHART_WIDTH - PAD.right - 4}
                y={chartData.thresholdY - 8}
                textAnchor="end"
                className="chart-threshold-label"
              >
                {thresholdMs} ms threshold
              </text>

              {/* Event stems and interactive dots */}
              {chartData.points.map((pt) => {
                const isSelected = selectedEventKey === pt.key;
                const fillVar =
                  pt.severity === "critical"
                    ? "var(--sev-critical)"
                    : pt.severity === "elevated"
                      ? "var(--sev-elevated)"
                      : "var(--sev-moderate)";

                return (
                  <g key={pt.key}>
                    <line
                      x1={pt.cx}
                      y1={CHART_HEIGHT - PAD.bottom}
                      x2={pt.cx}
                      y2={pt.cy}
                      stroke={fillVar}
                      strokeWidth={isSelected ? 3 : 1.5}
                      opacity={isSelected ? 1 : 0.45}
                    />
                    <circle
                      cx={pt.cx}
                      cy={pt.cy}
                      r={isSelected ? 7.5 : 5.5}
                      fill={fillVar}
                      stroke={isSelected ? "var(--ink-primary)" : "var(--bg-surface)"}
                      strokeWidth={isSelected ? 2 : 1.5}
                      className="chart-dot"
                      role="button"
                      tabIndex={0}
                      aria-label={`${pt.ev.callback} blocked for ${pt.ev.duration_ms.toFixed(2)} ms at ${formatTimestamp(pt.ev.timestamp)}`}
                      onClick={() =>
                        setSelectedEventKey((prev) => (prev === pt.key ? null : pt.key))
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedEventKey((prev) => (prev === pt.key ? null : pt.key));
                        }
                      }}
                    />
                  </g>
                );
              })}

              <text x={PAD.left} y={CHART_HEIGHT - 8} className="chart-axis-text">
                Start of capture
              </text>
              <text
                x={CHART_WIDTH - PAD.right}
                y={CHART_HEIGHT - 8}
                textAnchor="end"
                className="chart-axis-text"
              >
                End (+{chartData.durationSpanSec.toFixed(1)} s)
              </text>
            </svg>
          </div>
        </div>
      )}

      {!log && !loading && !error && (
        <div className="empty-state">
          <p className="empty-state-title">No blocker log loaded</p>
          <p className="empty-state-body">
            Open a local <code>.jsonl</code> file or load the bundled real capture.
          </p>
        </div>
      )}

      {log && log.events.length === 0 && (
        <div className="empty-state">
          <p className="empty-state-title">No blocker events recorded</p>
          <p className="empty-state-body">
            Zero events in <code>{sourceName}</code> exceeded the threshold.
          </p>
        </div>
      )}

      {log && log.events.length > 0 && (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col" aria-sort={sortDir === "desc" ? "descending" : "ascending"}>
                  <button
                    type="button"
                    className="sort-btn"
                    onClick={toggleSort}
                    aria-label={`Sort by duration (${sortDir === "desc" ? "currently descending" : "currently ascending"})`}
                  >
                    <span>Duration (ms)</span>
                    <span aria-hidden="true">{sortDir === "desc" ? "↓" : "↑"}</span>
                  </button>
                </th>
                <th scope="col">Severity</th>
                <th scope="col">Callback</th>
                <th scope="col">Source</th>
                <th scope="col">Timestamp (UTC)</th>
                <th scope="col">Thread</th>
              </tr>
            </thead>
            <tbody>
              {sortedEvents.map((ev, idx) => {
                const key = eventKey(ev);
                const isSelected = selectedEventKey === key;
                const sev = getBlockerSeverity(ev.duration_ms, thresholdMs);
                const barPct = stats.maxMs > 0 ? (ev.duration_ms / stats.maxMs) * 100 : 0;

                return (
                  <tr
                    key={`${key}-${idx}`}
                    className={
                      isSelected ? "clickable-row row-selected" : "clickable-row"
                    }
                    onClick={() =>
                      setSelectedEventKey((prev) => (prev === key ? null : key))
                    }
                  >
                    <td className="bar-cell">
                      <div className="inline-bar-wrap">
                        <span className="inline-bar-track" aria-hidden="true">
                          <span
                            className={`inline-bar-fill sev-bar-${sev}`}
                            style={{ width: `${Math.max(4, barPct)}%` }}
                          />
                        </span>
                        <span className="mono-cell duration-cell">
                          {ev.duration_ms.toFixed(3)}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className={`sev-chip sev-chip-${sev}`}>{sev}</span>
                    </td>
                    <td className="mono-cell">{ev.callback}</td>
                    <td className="source-cell" title={ev.source_file ?? undefined}>
                      {formatSourceLocation(ev.source_file, ev.source_line)}
                    </td>
                    <td className="mono-cell">{formatTimestamp(ev.timestamp)}</td>
                    <td className="mono-cell">{ev.thread_id}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
