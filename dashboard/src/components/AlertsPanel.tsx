import {
  BLOCKER_RATE_LIMIT_PER_SEC,
  formatStreamTimestamp,
  type StreamAlertItem,
} from "../lib/stream";

export interface AlertsPanelProps {
  alerts: StreamAlertItem[];
  thresholdMs?: number;
  onCopyPath: (path: string) => void;
  onClearAlerts: () => void;
}

function getSeverity(durationMs: number, thresholdMs: number): "moderate" | "elevated" | "critical" {
  if (durationMs >= thresholdMs * 4) {
    return "critical";
  }
  if (durationMs >= thresholdMs * 2) {
    return "elevated";
  }
  return "moderate";
}

function basename(filePath: string | null): string {
  if (!filePath) {
    return "unknown";
  }
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export function AlertsPanel({
  alerts,
  thresholdMs = 20,
  onCopyPath,
  onClearAlerts,
}: AlertsPanelProps) {
  const maxDuration = alerts.reduce((max, item) => {
    if (item.kind === "blocker") {
      return Math.max(max, item.data.duration_ms);
    }
    return max;
  }, thresholdMs);

  return (
    <section className="panel-card" aria-label="Live alerts and hung-process dumps">
      <div className="panel-top">
        <div>
          <h2 className="panel-title">Live Alerts</h2>
          <p className="panel-sub">
            Event-loop blocker alerts (rate-limited to {BLOCKER_RATE_LIMIT_PER_SEC}/s per client)
            and hung-process stack dumps. Alerts continue arriving while the flamegraph is paused.
          </p>
        </div>

        {alerts.length > 0 && (
          <button
            type="button"
            className="btn btn-compact"
            onClick={onClearAlerts}
          >
            Clear alerts
          </button>
        )}
      </div>

      {alerts.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-title">No alerts received yet</p>
          <p className="empty-state-body">
            Start <code>profiler.server</code> with <code>--detect-blockers</code> to receive live
            event-loop blocker alerts and automatic hung-process dumps here.
          </p>
        </div>
      ) : (
        <ul className="alerts-list" role="list">
          {alerts.map((item) => {
            if (item.kind === "hung_dump") {
              const d = item.data;
              return (
                <li key={item.id} className="alert-row alert-row-hung">
                  <div className="alert-row-head">
                    <span className="alert-sev alert-sev-critical">hung dump</span>
                    <span className="alert-title">
                      PID {d.pid} hung ({d.consecutive_failures} failed checks)
                    </span>
                    <span className="alert-meta">
                      {d.threads} threads · {d.tasks} tasks · {formatStreamTimestamp(d.ts)}
                    </span>
                  </div>
                  <div className="alert-dump-path-row">
                    <code className="alert-path">{d.path}</code>
                    <button
                      type="button"
                      className="btn btn-compact"
                      onClick={() => onCopyPath(d.path)}
                    >
                      Copy path
                    </button>
                  </div>
                </li>
              );
            }

            if (item.kind === "hung_dump_error") {
              return (
                <li key={item.id} className="alert-row alert-row-error">
                  <div className="alert-row-head">
                    <span className="alert-sev alert-sev-critical">dump error</span>
                    <span className="alert-title">{item.message}</span>
                    <span className="alert-meta">{formatStreamTimestamp(item.ts)}</span>
                  </div>
                </li>
              );
            }

            const b = item.data;
            const severity = getSeverity(b.duration_ms, thresholdMs);
            const widthPct = Math.max(4, Math.min(100, (b.duration_ms / maxDuration) * 100));
            const loc =
              b.source_file !== null
                ? `${basename(b.source_file)}${b.source_line !== null ? `:${b.source_line}` : ""}`
                : "unknown";

            return (
              <li key={item.id} className="alert-row">
                <div className="alert-row-head">
                  <span className={`alert-sev alert-sev-${severity}`}>{severity}</span>
                  <code className="alert-callback">{b.callback || "<callback>"}</code>
                  <span className="alert-loc">{loc}</span>
                  <span className="alert-duration">
                    <strong>{b.duration_ms.toFixed(1)} ms</strong>
                  </span>
                  <span className="alert-meta">{formatStreamTimestamp(b.ts)}</span>
                </div>
                <div className="alert-bar-track" aria-hidden="true">
                  <div
                    className={`alert-bar-fill alert-bar-${severity}`}
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
