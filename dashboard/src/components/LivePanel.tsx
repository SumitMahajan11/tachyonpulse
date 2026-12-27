import {
  formatStreamTimestamp,
  type StreamSessionState,
} from "../lib/stream";

export interface LivePanelProps {
  url: string;
  onUrlChange: (url: string) => void;
  state: StreamSessionState;
  onConnect: () => void;
  onDisconnect: () => void;
}

const STATE_LABELS: Record<StreamSessionState["status"], string> = {
  disconnected: "disconnected",
  connecting: "connecting",
  live: "live",
  ended: "ended",
  error: "error",
};

export function LivePanel({
  url,
  onUrlChange,
  state,
  onConnect,
  onDisconnect,
}: LivePanelProps) {
  const isActive = state.status === "connecting" || state.status === "live";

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
            disabled={isActive}
            spellCheck={false}
            placeholder="ws://127.0.0.1:8765/ws"
          />
        </div>

        <div className="live-actions">
          {isActive ? (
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
        <span
          className={`live-pill live-pill-${state.status}`}
          role="status"
          aria-live="polite"
        >
          <span className="live-pill-dot" aria-hidden="true" />
          <span>{STATE_LABELS[state.status]}</span>
        </span>

        <div className="live-stats">
          <span>
            <strong>{state.totalSamples.toLocaleString()}</strong> samples
          </span>
          <span>
            Last update:{" "}
            <strong>{formatStreamTimestamp(state.lastUpdateTs)}</strong>
          </span>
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

      {state.status === "error" && state.errorMessage && (
        <div className="notice-error" role="alert">
          {state.errorMessage}
        </div>
      )}

      {state.status === "ended" && (
        <div className="notice-warn" role="status">
          Stream ended ({state.endedReason ?? "ended"}):{" "}
          {state.endedMessage ?? "The profiling stream has stopped."}
          {state.lastSnapshot
            ? " Showing the last captured snapshot."
            : ""}
        </div>
      )}
    </section>
  );
}
