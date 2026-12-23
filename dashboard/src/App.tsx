import { useCallback, useMemo, useRef, useState, type DragEvent } from "react";
import { Flamegraph } from "./components/Flamegraph";
import { buildFlameTree, parseFoldedText, type ParsedFoldedProfile } from "./lib/folded";

const SAMPLE_URL = "/samples/day8-raw.folded";
const SAMPLE_SOURCE_LABEL = "benchmarks/results/day8-raw.folded (real captured profile)";

export function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [profile, setProfile] = useState<ParsedFoldedProfile | null>(null);
  const [sourceName, setSourceName] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [hideThreadRoots, setHideThreadRoots] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const loadFoldedText = useCallback((text: string, label: string) => {
    const parsed = parseFoldedText(text);
    if (parsed.entries.length === 0) {
      setProfile(null);
      setSourceName(label);
      setError(
        `No valid folded-stack entries found in "${label}"` +
          (parsed.skippedLines > 0 ? ` (${parsed.skippedLines} malformed lines skipped).` : "."),
      );
      return;
    }
    setError(null);
    setProfile(parsed);
    setSourceName(label);
  }, []);

  const handleLoadSample = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(SAMPLE_URL);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} loading ${SAMPLE_URL}`);
      }
      const text = await response.text();
      loadFoldedText(text, SAMPLE_SOURCE_LABEL);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setProfile(null);
      setError(`Failed to load built-in sample: ${message}`);
    } finally {
      setLoading(false);
    }
  }, [loadFoldedText]);

  const handleFile = useCallback(
    async (file: File) => {
      setLoading(true);
      setError(null);
      try {
        const text = await file.text();
        loadFoldedText(text, file.name);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setProfile(null);
        setError(`Failed to read "${file.name}": ${message}`);
      } finally {
        setLoading(false);
      }
    },
    [loadFoldedText],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsDragging(false);
      const file = event.dataTransfer.files?.[0];
      if (!file) {
        return;
      }
      void handleFile(file);
    },
    [handleFile],
  );

  const tree = useMemo(() => {
    if (!profile) {
      return null;
    }
    return buildFlameTree(profile, {
      hideThreadRoots,
      rootLabel: "all",
    });
  }, [profile, hideThreadRoots]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">TachyonPulse flamegraph viewer</h1>
          <p className="app-subtitle">
            Static folded-stack profile explorer. Files stay local in your browser.
          </p>
        </div>

        <div className="header-actions">
          <input
            ref={fileInputRef}
            id="folded-file-input"
            type="file"
            accept=".folded,.txt"
            className="file-input-hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                void handleFile(file);
              }
              event.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading}
          >
            Open .folded file
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleLoadSample()}
            disabled={loading}
          >
            {loading ? "Loading..." : "Load real sample"}
          </button>
        </div>
      </header>

      <section className="toolbar" aria-label="Flamegraph controls">
        <div className="toolbar-group">
          <label className="search-label" htmlFor="frame-search">
            Filter frames
          </label>
          <input
            id="frame-search"
            type="search"
            className="search-input"
            placeholder="e.g. _cpu_burn or block"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            disabled={!profile}
          />
          {searchQuery && (
            <button
              type="button"
              className="btn"
              onClick={() => setSearchQuery("")}
            >
              Clear
            </button>
          )}
        </div>

        <div className="toolbar-group">
          <label className="toggle-label">
            <input
              type="checkbox"
              checked={hideThreadRoots}
              onChange={(event) => setHideThreadRoots(event.target.checked)}
              disabled={!profile || !profile.hasThreadRoots}
            />
            Hide thread roots (tid:NNN)
          </label>
        </div>
      </section>

      {error && (
        <div className="notice-error" role="alert">
          {error}
        </div>
      )}

      {profile && profile.skippedLines > 0 && (
        <div className="notice-warn" role="status">
          Skipped {profile.skippedLines} malformed or count-only{" "}
          {profile.skippedLines === 1 ? "line" : "lines"} while parsing {sourceName}.
        </div>
      )}

      {profile && tree ? (
        <>
          <div className="meta-row">
            <div className="meta-stats">
              <span>
                Source: <span className="meta-value">{sourceName}</span>
              </span>
              <span>
                Samples: <span className="meta-value">{profile.totalSamples}</span>
              </span>
              <span>
                Stacks: <span className="meta-value">{profile.entries.length}</span>
              </span>
              <span>
                Skipped: <span className="meta-value">{profile.skippedLines}</span>
              </span>
            </div>

            <div className="legend" aria-label="Frame color legend">
              <span className="legend-item">
                <span className="legend-swatch swatch-sync" aria-hidden="true" />
                Sync frame
              </span>
              <span className="legend-item">
                <span className="legend-swatch swatch-async" aria-hidden="true" />
                Async task (&lt;task&gt;:Task-N:0)
              </span>
              <span className="legend-item">
                <span className="legend-swatch swatch-thread" aria-hidden="true" />
                Thread root (tid:NNN)
              </span>
              <span className="legend-item">
                <span className="legend-swatch swatch-match" aria-hidden="true" />
                Search match
              </span>
            </div>
          </div>

          <main
            className={isDragging ? "flamegraph-panel flamegraph-panel-drag" : "flamegraph-panel"}
            onDragOver={(event) => {
              event.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <Flamegraph root={tree} searchQuery={searchQuery} />
          </main>
        </>
      ) : (
        <main
          className={isDragging ? "dropzone dropzone-active" : "dropzone"}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
        >
          <p className="dropzone-heading">
            {loading ? "Loading folded-stack profile..." : "No profile loaded"}
          </p>
          <p className="dropzone-body">
            Drop a <code>.folded</code> file here, open one from disk, or load the bundled real
            capture (<code>benchmarks/results/day8-raw.folded</code>).
          </p>
          <div className="toolbar-group" style={{ justifyContent: "center" }}>
            <button
              type="button"
              className="btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
            >
              Choose .folded file
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleLoadSample()}
              disabled={loading}
            >
              Load real sample
            </button>
          </div>
        </main>
      )}

      <footer className="app-footer">
        Built-in sample: {SAMPLE_SOURCE_LABEL}. Format: semicolon-delimited frames followed by
        sample count.
      </footer>
    </div>
  );
}

export default App;
