import {
  formatSecondsAgo,
  MAX_RECONNECT_ATTEMPTS,
  type StreamSessionState,
} from "../lib/stream";

export interface LivePanelProps {
  url: string;
  onUrlChange: (url: string) => void;
  state: StreamSessionState;
  nowMs: number;
  nextRefreshInSec: number | null;
  minSharePct: number;
  onMinShareChange: (pct: number) => void;
  hideFramework: boolean;
  onHideFrameworkChange: (hide: boolean) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onTogglePause: () => void;
  onRefreshNow: () => void;
}

const STATE_LABELS: Record<StreamSessionState["status"], string> = {
  disconnected: "disconnected",
  connecting: "connecting",
  live: "live",
  stale: "stale",
  reconnecting: "reconnecting",
  ended: "ended",
  error: "error",
};

const MIN_SHARE_OPTIONS = [0, 0.5, 1, 2, 5, 10];

export function LivePanel({
  url,
  onUrlChange,
  state,
  nowMs,
  nextRefreshInSec,
  minSharePct,
  onMinShareChange,
  hideFramework,
  onHideFrameworkChange,
  onConnect,
  onDisconnect,
  onTogglePause,
  onRefreshNow,
}: LivePanelProps) {
  const isConnectedOrTrying =
    state.status === "connecting" ||
    state.status === "live" ||
    state.status === "stale" ||
    state.status === "reconnecting";

  const staleForSec =
    state.status === "stale" && state.lastReceivedAtMs !== null
      ? Math.max(0, Math.floor((nowMs - state.lastReceivedAtMs) / 1000))
      : null;

  const reconnectInSec =
    state.status === "reconnecting" && state.nextReconnectAtMs !== null
      ? Math.max(0, Math.ceil((state.nextReconnectAtMs - nowMs) / 1000))
      : null;

  const pillText =
    state.status === "stale" && staleForSec !== null
      ? `stale (${staleForSec}s)`
      : state.status === "reconnecting"
        ? `reconnecting (${state.reconnectAttempt}/${MAX_RECONNECT_ATTEMPTS}${
            reconnectInSec !== null ? ` · ${reconnectInSec}s` : ""
          })`
        : state.paused && state.status === "live"
          ? "live · paused"
          : STATE_LABELS[state.status];

  const hasBufferedUpdate = state.bufferedSnapshot !== null;
  const lastUpdatedText = formatSecondsAgo(state.lastDisplayedAtMs, nowMs);

  return (
    <section className="live-panel" aria-label="Live WebSocket stream controls">
      <div className="live-panel-row">
        <div className="live-url-group">
          <label className="live-label" htmlFor="live-ws-url">
            Live stream URL
          </label>
          <input
            id="live-ws-url"
            type="text"
            className="live-url-input"
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            disabled={isConnectedOrTrying}
            spellCheck={false}
            placeholder="ws://127.0.0.1:8765/ws"
          />
        </div>

        <div className="live-actions">
          {state.displayedSnapshot !== null && (
            <>
              <button
                type="button"
                className="btn"
                onClick={onTogglePause}
                aria-pressed={state.paused}
              >
                {state.paused ? "Resume" : "Pause"}
              </button>
              <button
                type="button"
                className="btn"
                onClick={onRefreshNow}
                disabled={!hasBufferedUpdate}
                title={
                  hasBufferedUpdate
                    ? "Apply the latest buffered snapshot immediately"
                    : "No new snapshot buffered yet"
                }
              >
                Refresh now
              </button>
            </>
          )}

          {isConnectedOrTrying ? (
            <button
              type="button"
              className="btn"
              onClick={onDisconnect}
            >
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onConnect}
              disabled={!url.trim()}
            >
              Connect
            </button>
          )}
        </div>
      </div>

      <div className="live-meta-row">
        <div className="live-pill-group">
          <span
            className={`live-pill live-pill-${state.status}`}
            role="status"
            aria-live="polite"
          >
            <span className="live-pill-dot" aria-hidden="true" />
            <span>{pillText}</span>
          </span>

          {state.isLastKnownStale && state.displayedSnapshot !== null && state.status !== "stale" && (
            <span className="live-stale-tag">showing last known (stale)</span>
          )}
        </div>

        <div className="live-stats">
          <span>
            <strong>{state.totalSamples.toLocaleString()}</strong> samples
          </span>
          <span>
            Last updated <strong>{lastUpdatedText}</strong>
          </span>
          {!state.paused && nextRefreshInSec !== null && (state.status === "live" || state.status === "stale") && (
            <span className="live-countdown">
              next refresh in <strong>{nextRefreshInSec}s</strong>
            </span>
          )}
          {state.paused && hasBufferedUpdate && (
            <span className="live-buffered-tag">
              buffered seq #{state.bufferedSnapshot?.seq}
            </span>
          )}
          {state.hello && (
            <span>
              PID <strong>{state.hello.pid}</strong> · {state.hello.rate_hz} Hz
              {state.hello.async_aware ? " · async" : ""}
            </span>
          )}
          {state.truncated && (
            <span className="live-truncated">
              truncated ({state.droppedSamples.toLocaleString()} dropped)
            </span>
          )}
        </div>
      </div>

      {/* Live filtering controls */}
      <div className="live-filter-row" aria-label="Live frame filters">
        <label className="live-filter-item" htmlFor="live-min-share">
          <span>Min share</span>
          <select
            id="live-min-share"
            className="select-input live-min-share-select"
            value={minSharePct}
            onChange={(event) => onMinShareChange(Number(event.target.value))}
          >
            {MIN_SHARE_OPTIONS.map((pct) => (
              <option key={pct} value={pct}>
                {pct === 0 ? "0% (all)" : `≥ ${pct}%`}
              </option>
            ))}
          </select>
        </label>

        <label className="toggle-label live-filter-toggle">
          <input
            type="checkbox"
            checked={hideFramework}
            onChange={(event) => onHideFrameworkChange(event.target.checked)}
          />
          <span>Hide framework frames</span>
        </label>
      </div>

      {state.status === "error" && state.errorMessage && (
        <div className="notice-error" role="alert">
          {state.errorMessage}
        </div>
      )}

      {state.status === "reconnecting" && (
        <div className="notice-warn" role="status">
          Connection lost. Reconnect attempt {state.reconnectAttempt} of{" "}
          {MAX_RECONNECT_ATTEMPTS}
          {reconnectInSec !== null ? ` in ${reconnectInSec}s` : "…"}
          {state.displayedSnapshot
            ? " Showing last known snapshot (stale)."
            : ""}
        </div>
      )}

      {state.status === "stale" && (
        <div className="notice-warn" role="status">
          No snapshot received for {staleForSec ?? 0}s (stale).{" "}
          {state.displayedSnapshot ? "Showing last known snapshot." : ""}
        </div>
      )}

      {state.status === "ended" && (
        <div className="notice-warn" role="status">
          Stream ended ({state.endedReason ?? "ended"}):{" "}
          {state.endedMessage ?? "The profiling stream has stopped."}
          {state.displayedSnapshot
            ? " Showing the last captured snapshot."
            : ""}
        </div>
      )}
    </section>
  );
}
