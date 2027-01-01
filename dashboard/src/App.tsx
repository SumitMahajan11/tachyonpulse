import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { AlertsPanel } from "./components/AlertsPanel";
import { BlockersPanel } from "./components/BlockersPanel";
import { ComparePanel } from "./components/ComparePanel";
import { Flamegraph } from "./components/Flamegraph";
import { LivePanel } from "./components/LivePanel";
import {
  ActivityIcon,
  DiffIcon,
  FlameIcon,
  ListIcon,
  MoonIcon,
  SearchIcon,
  SunIcon,
  UploadIcon,
} from "./components/Icons";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { TopFunctionsPanel } from "./components/TopFunctionsPanel";
import { parseBlockerJsonl, type ParsedBlockerLog } from "./lib/blockers";
import { parseDiffJson, type ParsedSnapshotDiff } from "./lib/diff";
import { filterFlameTree } from "./lib/filters";
import {
  buildFlameTree,
  parseFoldedText,
  type ParsedFoldedProfile,
} from "./lib/folded";
import {
  createInitialStreamState,
  DEFAULT_STREAM_URL,
  getReconnectDelayMs,
  getRefreshIntervalMs,
  MAX_RECONNECT_ATTEMPTS,
  snapshotToProfile,
  streamReducer,
  type StreamSessionState,
} from "./lib/stream";
import { computeTopFunctions } from "./lib/topFunctions";

export type AppView = "flamegraph" | "top-functions" | "blockers" | "compare" | "alerts";

interface BuiltinProfileSample {
  id: string;
  label: string;
  url: string;
  sourcePath: string;
}

const BUILTIN_SAMPLES: BuiltinProfileSample[] = [
  {
    id: "day8",
    label: "day8-raw (sync/block)",
    url: "/samples/day8-raw.folded",
    sourcePath: "benchmarks/results/day8-raw.folded",
  },
  {
    id: "day11-async",
    label: "day11-async (async)",
    url: "/samples/day11-async.folded",
    sourcePath: "benchmarks/results/day11-async.folded",
  },
  {
    id: "day15-agg",
    label: "day15-agg (aggregated)",
    url: "/samples/day15-aggregated.folded",
    sourcePath: "benchmarks/results/day15-aggregated.folded",
  },
  {
    id: "day16-before",
    label: "day16-before (base)",
    url: "/samples/day16-before.folded",
    sourcePath: "benchmarks/results/day16-before.folded",
  },
  {
    id: "day16-after",
    label: "day16-after (+block)",
    url: "/samples/day16-after.folded",
    sourcePath: "benchmarks/results/day16-after.folded",
  },
];

const DEFAULT_BLOCKERS_URL = "/samples/mid-review-blockers-20ms.jsonl";
const DEFAULT_BLOCKERS_LABEL = "benchmarks/results/mid-review-blockers-20ms.jsonl";
const DEFAULT_DIFF_SELF_URL = "/samples/day16-diff.json";
const DEFAULT_DIFF_CUM_URL = "/samples/day16-diff-cumulative.json";

type Theme = "dark" | "light";

function getInitialTheme(): Theme {
  if (typeof window === "undefined") {
    return "dark";
  }
  try {
    const saved = window.localStorage.getItem("tachyonpulse-theme");
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return "dark";
}

export function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const expectedCloseRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const manualDisconnectRef = useRef<boolean>(false);
  const streamStateRef = useRef<StreamSessionState>(createInitialStreamState());
  const nextRefreshAtRef = useRef<number | null>(null);

  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [activeView, setActiveView] = useState<AppView>("flamegraph");
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  const [selectedSampleId, setSelectedSampleId] = useState<string>(BUILTIN_SAMPLES[0].id);
  const [profile, setProfile] = useState<ParsedFoldedProfile | null>(null);
  const [sourceName, setSourceName] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [hideThreadRoots, setHideThreadRoots] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [externalFocusQuery, setExternalFocusQuery] = useState<string | null>(null);

  const [blockerLog, setBlockerLog] = useState<ParsedBlockerLog | null>(null);
  const [blockerSource, setBlockerSource] = useState<string>("");
  const [blockerLoading, setBlockerLoading] = useState<boolean>(false);
  const [blockerError, setBlockerError] = useState<string | null>(null);

  const [selfDiff, setSelfDiff] = useState<ParsedSnapshotDiff | null>(null);
  const [cumulativeDiff, setCumulativeDiff] = useState<ParsedSnapshotDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState<boolean>(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const [dataSourceMode, setDataSourceMode] = useState<"file" | "live">("file");
  const [streamUrl, setStreamUrl] = useState<string>(DEFAULT_STREAM_URL);
  const [streamState, setStreamState] = useState<StreamSessionState>(
    createInitialStreamState,
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [liveMinSharePct, setLiveMinSharePct] = useState<number>(0);
  const [liveHideFramework, setLiveHideFramework] = useState<boolean>(false);

  useEffect(() => {
    streamStateRef.current = streamState;
  }, [streamState]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2600);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem("tachyonpulse-theme", theme);
    } catch {
      // Ignore storage access errors.
    }
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (event.key === "?" && !isTyping) {
        event.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }
      if (event.key === "/" && !isTyping) {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (!isTyping && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === "1") setActiveView("flamegraph");
        if (event.key === "2") setActiveView("top-functions");
        if (event.key === "3") setActiveView("blockers");
        if (event.key === "4") setActiveView("compare");
        if (event.key === "5") {
          setActiveView("alerts");
          setStreamState((prev) => streamReducer(prev, { type: "mark_alerts_read" }));
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const loadFoldedText = useCallback(
    (text: string, label: string, notify = false) => {
      const parsed = parseFoldedText(text);
      if (parsed.entries.length === 0) {
        setProfile(null);
        setSourceName(label);
        setError(
          `No valid folded-stack entries found in "${label}"` +
            (parsed.skippedLines > 0
              ? ` (${parsed.skippedLines} malformed lines skipped).`
              : "."),
        );
        return;
      }
      setError(null);
      setProfile(parsed);
      setSourceName(label);
      if (notify) {
        showToast(`Loaded ${label} (${parsed.totalSamples.toLocaleString()} samples)`);
      }
    },
    [showToast],
  );

  const handleLoadSample = useCallback(
    async (sampleId: string) => {
      const sample = BUILTIN_SAMPLES.find((s) => s.id === sampleId) ?? BUILTIN_SAMPLES[0];
      setSelectedSampleId(sample.id);
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(sample.url);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} loading ${sample.url}`);
        }
        const text = await response.text();
        loadFoldedText(text, sample.sourcePath);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setProfile(null);
        setError(`Failed to load built-in sample: ${message}`);
      } finally {
        setLoading(false);
      }
    },
    [loadFoldedText],
  );

  const handleLoadBlockersSample = useCallback(async () => {
    setBlockerLoading(true);
    setBlockerError(null);
    try {
      const response = await fetch(DEFAULT_BLOCKERS_URL);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} loading ${DEFAULT_BLOCKERS_URL}`);
      }
      const text = await response.text();
      setBlockerLog(parseBlockerJsonl(text));
      setBlockerSource(DEFAULT_BLOCKERS_LABEL);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setBlockerLog(null);
      setBlockerError(`Failed to load blocker events: ${message}`);
    } finally {
      setBlockerLoading(false);
    }
  }, []);

  const handleLoadDiffSamples = useCallback(async () => {
    setDiffLoading(true);
    setDiffError(null);
    try {
      const [selfRes, cumRes] = await Promise.all([
        fetch(DEFAULT_DIFF_SELF_URL),
        fetch(DEFAULT_DIFF_CUM_URL),
      ]);
      if (!selfRes.ok) {
        throw new Error(`HTTP ${selfRes.status} loading ${DEFAULT_DIFF_SELF_URL}`);
      }
      const selfText = await selfRes.text();
      setSelfDiff(parseDiffJson(selfText));
      if (cumRes.ok) {
        const cumText = await cumRes.text();
        setCumulativeDiff(parseDiffJson(cumText));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setDiffError(`Failed to load snapshot diff: ${message}`);
    } finally {
      setDiffLoading(false);
    }
  }, []);

  useEffect(() => {
    void handleLoadSample(BUILTIN_SAMPLES[0].id);
    void handleLoadBlockersSample();
    void handleLoadDiffSamples();
  }, [handleLoadSample, handleLoadBlockersSample, handleLoadDiffSamples]);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeActiveSocket = useCallback((expected: boolean) => {
    expectedCloseRef.current = expected;
    const socket = wsRef.current;
    wsRef.current = null;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      socket.close();
    }
  }, []);

  useEffect(() => {
    return () => {
      clearReconnectTimer();
      closeActiveSocket(true);
    };
  }, [clearReconnectTimer, closeActiveSocket]);

  const handleDisconnectLive = useCallback(() => {
    manualDisconnectRef.current = true;
    reconnectAttemptRef.current = 0;
    nextRefreshAtRef.current = null;
    clearReconnectTimer();
    closeActiveSocket(true);
    setStreamState((prev) => streamReducer(prev, { type: "disconnect_requested" }));
  }, [clearReconnectTimer, closeActiveSocket]);

  const openLiveSocket = useCallback(
    (targetUrl: string, isReconnect: boolean) => {
      closeActiveSocket(true);
      clearReconnectTimer();
      expectedCloseRef.current = false;

      if (!isReconnect) {
        reconnectAttemptRef.current = 0;
        setStreamState((prev) =>
          streamReducer(prev, {
            type: "connect_requested",
            preserveLastData: true,
          }),
        );
      } else {
        setStreamState((prev) =>
          streamReducer(prev, { type: "reconnect_attempt_started" }),
        );
      }

      let socket: WebSocket;
      try {
        socket = new WebSocket(targetUrl);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setStreamState((prev) =>
          streamReducer(prev, {
            type: "socket_error",
            message: `Could not open WebSocket "${targetUrl}": ${message}`,
          }),
        );
        return;
      }

      wsRef.current = socket;

      socket.onmessage = (event) => {
        if (typeof event.data !== "string") {
          return;
        }
        const tsNow = Date.now();
        setStreamState((prev) => {
          const next = streamReducer(prev, {
            type: "raw_frame",
            data: event.data,
            nowMs: tsNow,
          });
          if (next.status === "live" && prev.status !== "live") {
            reconnectAttemptRef.current = 0;
          }
          return next;
        });
      };

      socket.onerror = () => {
        setStreamState((prev) =>
          streamReducer(prev, {
            type: "socket_error",
            message: `Cannot connect to ${targetUrl}. Start profiler.server first and try again.`,
          }),
        );
      };

      socket.onclose = () => {
        if (wsRef.current === socket) {
          wsRef.current = null;
        }
        const expected = expectedCloseRef.current || manualDisconnectRef.current;
        expectedCloseRef.current = false;
        const current = streamStateRef.current;

        if (expected || current.status === "ended" || current.status === "disconnected") {
          setStreamState((prev) =>
            streamReducer(prev, { type: "socket_closed", expected: true }),
          );
          return;
        }

        const nextAttempt = reconnectAttemptRef.current + 1;
        if (nextAttempt > MAX_RECONNECT_ATTEMPTS) {
          reconnectAttemptRef.current = 0;
          setStreamState((prev) =>
            streamReducer(prev, {
              type: "reconnect_gave_up",
              message: `gave up - click Connect (after ${MAX_RECONNECT_ATTEMPTS} attempts to ${targetUrl})`,
            }),
          );
          return;
        }

        reconnectAttemptRef.current = nextAttempt;
        const delayMs = getReconnectDelayMs(nextAttempt);
        const now = Date.now();
        setStreamState((prev) =>
          streamReducer(prev, {
            type: "reconnect_scheduled",
            attempt: nextAttempt,
            delayMs,
            nowMs: now,
          }),
        );
        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectTimerRef.current = null;
          if (!manualDisconnectRef.current) {
            openLiveSocket(targetUrl, true);
          }
        }, delayMs);
      };
    },
    [clearReconnectTimer, closeActiveSocket],
  );

  const handleConnectLive = useCallback(() => {
    const targetUrl = streamUrl.trim();
    if (!targetUrl) {
      return;
    }
    manualDisconnectRef.current = false;
    setDataSourceMode("live");
    setError(null);
    openLiveSocket(targetUrl, false);
  }, [openLiveSocket, streamUrl]);

  const handleTogglePause = useCallback(() => {
    const now = Date.now();
    setNowMs(now);
    setStreamState((prev) =>
      streamReducer(prev, {
        type: "set_paused",
        paused: !prev.paused,
        nowMs: now,
      }),
    );
  }, []);

  const handleRefreshNow = useCallback(() => {
    const now = Date.now();
    setNowMs(now);
    const intervalMs = getRefreshIntervalMs(streamStateRef.current);
    nextRefreshAtRef.current = now + intervalMs;
    setStreamState((prev) =>
      streamReducer(prev, {
        type: "apply_buffered_refresh",
        nowMs: now,
        force: true,
      }),
    );
  }, []);

  // Fixed refresh cycle (default 2s, or hello.interval_s from server).
  const refreshIntervalMs = getRefreshIntervalMs(streamState);
  useEffect(() => {
    if (dataSourceMode !== "live") {
      nextRefreshAtRef.current = null;
      return;
    }
    nextRefreshAtRef.current = Date.now() + refreshIntervalMs;
    const timer = window.setInterval(() => {
      const now = Date.now();
      nextRefreshAtRef.current = now + refreshIntervalMs;
      setStreamState((prev) =>
        streamReducer(prev, { type: "apply_buffered_refresh", nowMs: now }),
      );
    }, refreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [dataSourceMode, refreshIntervalMs]);

  // 1-second ticker for "last updated Ns ago", "next refresh in Ns", and stale check.
  useEffect(() => {
    if (dataSourceMode !== "live") {
      return;
    }
    const ticker = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      setStreamState((prev) => streamReducer(prev, { type: "check_stale", nowMs: now }));
    }, 1000);
    return () => window.clearInterval(ticker);
  }, [dataSourceMode]);

  // Feed only the DISPLAYED snapshot into the existing ParsedFoldedProfile pipeline.
  useEffect(() => {
    if (dataSourceMode !== "live" || !streamState.displayedSnapshot) {
      return;
    }
    const nextProfile = snapshotToProfile(streamState.displayedSnapshot);
    setProfile(nextProfile);
    setSourceName(`live: ${streamUrl.trim()}`);
  }, [dataSourceMode, streamState.displayedSnapshot, streamUrl]);

  const handleBlockerFile = useCallback(
    async (file: File) => {
      setBlockerLoading(true);
      setBlockerError(null);
      try {
        const text = await file.text();
        const parsed = parseBlockerJsonl(text);
        setBlockerLog(parsed);
        setBlockerSource(file.name);
        setActiveView("blockers");
        showToast(`Loaded ${parsed.events.length} blocker events from ${file.name}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setBlockerLog(null);
        setBlockerError(`Failed to read "${file.name}": ${message}`);
      } finally {
        setBlockerLoading(false);
      }
    },
    [showToast],
  );

  const handleFile = useCallback(
    async (file: File) => {
      if (file.name.toLowerCase().endsWith(".jsonl")) {
        await handleBlockerFile(file);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const text = await file.text();
        loadFoldedText(text, file.name, true);
        setActiveView("flamegraph");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setProfile(null);
        setError(`Failed to read "${file.name}": ${message}`);
      } finally {
        setLoading(false);
      }
    },
    [handleBlockerFile, loadFoldedText],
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
    const rawTree = buildFlameTree(profile, {
      hideThreadRoots,
      rootLabel: "all",
    });
    if (dataSourceMode === "live") {
      return filterFlameTree(rawTree, {
        minSharePct: liveMinSharePct,
        hideFramework: liveHideFramework,
      });
    }
    return rawTree;
  }, [profile, hideThreadRoots, dataSourceMode, liveMinSharePct, liveHideFramework]);

  const nextRefreshInSec =
    dataSourceMode === "live" && nextRefreshAtRef.current !== null
      ? Math.max(0, Math.ceil((nextRefreshAtRef.current - nowMs) / 1000))
      : null;

  const topFunctionRows = useMemo(() => {
    if (!profile) {
      return [];
    }
    return computeTopFunctions(profile);
  }, [profile]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  const handleJumpToFlamegraph = useCallback((funcName: string) => {
    setActiveView("flamegraph");
    setExternalFocusQuery(funcName);
  }, []);

  const handleCopyDumpPath = useCallback(
    (dumpPath: string) => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        void navigator.clipboard.writeText(dumpPath).then(
          () => showToast("Dump file path copied"),
          () => showToast("Could not copy path"),
        );
      } else {
        showToast(dumpPath);
      }
    },
    [showToast],
  );

  const navItems: Array<{
    id: AppView;
    label: string;
    icon: React.ReactNode;
    keyHint: string;
    badge?: number;
  }> = [
    { id: "flamegraph", label: "Flamegraph", icon: <FlameIcon />, keyHint: "1" },
    { id: "top-functions", label: "Top functions", icon: <ListIcon />, keyHint: "2" },
    { id: "blockers", label: "Blockers", icon: <ActivityIcon />, keyHint: "3" },
    { id: "compare", label: "Compare", icon: <DiffIcon />, keyHint: "4" },
    {
      id: "alerts",
      label: "Alerts",
      icon: <ActivityIcon />,
      keyHint: "5",
      badge: streamState.unreadAlerts > 0 ? streamState.unreadAlerts : undefined,
    },
  ];

  const latestBlockerAlert = streamState.alerts.find((a) => a.kind === "blocker") ?? null;
  const showBlockerBanner =
    latestBlockerAlert !== null &&
    latestBlockerAlert.id !== streamState.dismissedBannerAlertId &&
    activeView !== "alerts";

  const activeDatasetLabel =
    activeView === "blockers"
      ? blockerSource || "No blocker log"
      : activeView === "compare"
        ? "day16-before.folded vs day16-after.folded"
        : dataSourceMode === "live"
          ? `Live · ${streamUrl.trim()}`
          : sourceName || "No profile loaded";

  return (
    <div
      className="app-frame"
      onDragOver={(event) => {
        event.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) {
          setIsDragging(false);
        }
      }}
      onDrop={handleDrop}
    >
      {/* Sticky top bar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true" />
            <h1 className="brand-name">TachyonPulse</h1>
          </div>
          <span className="dataset-pill" title={activeDatasetLabel}>
            {activeDatasetLabel.split(/[\\/]/).pop()}
          </span>
        </div>

        <div className="topbar-center">
          <div className="search-box">
            <SearchIcon size={15} className="search-icon" />
            <input
              ref={searchInputRef}
              id="frame-search"
              type="search"
              className="search-input"
              placeholder="Search functions or files... (/)"
              aria-label="Search functions or files"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
              >
                ×
              </button>
            )}
          </div>
        </div>

        <div className="topbar-right">
          <input
            ref={fileInputRef}
            id="folded-file-input"
            type="file"
            accept=".folded,.jsonl,.txt"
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
            className="btn btn-compact"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading}
          >
            <UploadIcon size={14} />
            <span className="hide-xs">Open file</span>
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={() => setShortcutsOpen(true)}
            aria-label="Keyboard shortcuts help"
            title="Keyboard shortcuts (?)"
          >
            <span className="kbd-btn-glyph">?</span>
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            aria-pressed={theme === "light"}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </header>

      {/* Main app layout: left nav rail + content */}
      <div className="app-body">
        <nav className="sidebar" aria-label="Dashboard views">
          <div className="nav-list" role="tablist">
            {navItems.map((item) => {
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={active ? "nav-item nav-item-active" : "nav-item"}
                  onClick={() => {
                    setActiveView(item.id);
                    if (item.id === "alerts") {
                      setStreamState((prev) => streamReducer(prev, { type: "mark_alerts_read" }));
                    }
                  }}
                >
                  <span className="nav-icon">{item.icon}</span>
                  <span className="nav-label">{item.label}</span>
                  {item.badge !== undefined && (
                    <span className="nav-badge" aria-label={`${item.badge} unread alerts`}>
                      {item.badge}
                    </span>
                  )}
                  <span className="nav-key" aria-hidden="true">
                    {item.keyHint}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="sidebar-section">
            <label className="sidebar-label">Data source</label>
            <button
              type="button"
              className={
                dataSourceMode === "live"
                  ? "btn btn-primary btn-compact sidebar-live-btn"
                  : "btn btn-compact sidebar-live-btn"
              }
              onClick={() => {
                setDataSourceMode("live");
                if (activeView === "compare" || activeView === "blockers") {
                  setActiveView("flamegraph");
                }
              }}
            >
              Live stream
            </button>

            <label className="sidebar-label" htmlFor="sample-selector">
              Profile dataset
            </label>
            <select
              id="sample-selector"
              className="select-input select-full"
              value={selectedSampleId}
              onChange={(event) => {
                handleDisconnectLive();
                setDataSourceMode("file");
                void handleLoadSample(event.target.value);
                if (activeView === "compare" || activeView === "blockers") {
                  setActiveView("flamegraph");
                }
              }}
              disabled={loading}
            >
              {BUILTIN_SAMPLES.map((sample) => (
                <option key={sample.id} value={sample.id}>
                  {sample.label}
                </option>
              ))}
            </select>

            <label className="toggle-label sidebar-toggle">
              <input
                type="checkbox"
                checked={hideThreadRoots}
                onChange={(event) => setHideThreadRoots(event.target.checked)}
                disabled={!profile || !profile.hasThreadRoots}
              />
              <span>Hide thread roots</span>
            </label>
          </div>

          <div className="sidebar-footer">
            Drop any <code>.folded</code> or <code>.jsonl</code> file anywhere to inspect locally.
          </div>
        </nav>

        <main className="main-content">
          {/* Status strip */}
          <div className="status-strip" aria-label="Loaded dataset status">
            <div className="status-meta">
              <span className="status-key">Dataset</span>
              <code className="status-val">{activeDatasetLabel}</code>
            </div>
            {profile && (activeView === "flamegraph" || activeView === "top-functions") && (
              <div className="status-stats">
                <span>
                  <strong>{profile.totalSamples.toLocaleString()}</strong> samples
                </span>
                <span>
                  <strong>{profile.uniqueFunctions.toLocaleString()}</strong> functions
                </span>
                <span>
                  <strong>{profile.threadCount}</strong>{" "}
                  {profile.threadCount === 1 ? "thread" : "threads"}
                </span>
                {profile.hasAsyncFrames && (
                  <span className="status-async">
                    <strong>{profile.asyncTaskCount}</strong> async tasks
                  </span>
                )}
              </div>
            )}
            {activeView === "blockers" && blockerLog && (
              <div className="status-stats">
                <span>
                  <strong>{blockerLog.events.length}</strong> events
                </span>
                <span>
                  max <strong>{blockerLog.maxDurationMs.toFixed(1)} ms</strong>
                </span>
              </div>
            )}
            {activeView === "compare" && selfDiff && (
              <div className="status-stats">
                <span>
                  <strong>{selfDiff.total_functions}</strong> functions compared
                </span>
                <span>
                  {selfDiff.before.total_samples} → {selfDiff.after.total_samples} samples
                </span>
              </div>
            )}
          </div>

          {error && (
            <div className="notice-error" role="alert">
              {error}
            </div>
          )}

          {profile && profile.skippedLines > 0 && activeView !== "compare" && activeView !== "blockers" && (
            <div className="notice-warn" role="status">
              Skipped {profile.skippedLines} malformed or count-only{" "}
              {profile.skippedLines === 1 ? "line" : "lines"} while parsing {sourceName}.
            </div>
          )}

          {streamState.activeHungDump && (
            <div className="hung-banner" role="alert">
              <div className="hung-banner-body">
                <strong>Hung process detected (PID {streamState.activeHungDump.pid}):</strong>{" "}
                Captured {streamState.activeHungDump.threads} threads and{" "}
                {streamState.activeHungDump.tasks} async tasks after{" "}
                {streamState.activeHungDump.consecutive_failures} failed health checks.{" "}
                <code className="alert-path">{streamState.activeHungDump.path}</code>
              </div>
              <div className="hung-banner-actions">
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => handleCopyDumpPath(streamState.activeHungDump!.path)}
                >
                  Copy path
                </button>
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() =>
                    setStreamState((prev) => streamReducer(prev, { type: "dismiss_hung_banner" }))
                  }
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {streamState.activeHungDumpError && !streamState.activeHungDump && (
            <div className="notice-error" role="alert">
              <span>Hang dump failed: {streamState.activeHungDumpError}</span>{" "}
              <button
                type="button"
                className="btn btn-compact"
                onClick={() =>
                  setStreamState((prev) => streamReducer(prev, { type: "dismiss_hung_banner" }))
                }
              >
                Dismiss
              </button>
            </div>
          )}

          {showBlockerBanner && latestBlockerAlert?.kind === "blocker" && (
            <div className="notice-warn alert-banner" role="status">
              <span>
                Blocker alert: <code>{latestBlockerAlert.data.callback}</code> blocked for{" "}
                <strong>{latestBlockerAlert.data.duration_ms.toFixed(1)} ms</strong>.
              </span>
              <div className="hung-banner-actions">
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => {
                    setActiveView("alerts");
                    setStreamState((prev) => streamReducer(prev, { type: "mark_alerts_read" }));
                  }}
                >
                  View alerts
                </button>
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() =>
                    setStreamState((prev) =>
                      streamReducer(prev, {
                        type: "dismiss_alert_banner",
                        id: latestBlockerAlert.id,
                      }),
                    )
                  }
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {dataSourceMode === "live" && (
            <LivePanel
              url={streamUrl}
              onUrlChange={setStreamUrl}
              state={streamState}
              nowMs={nowMs}
              nextRefreshInSec={nextRefreshInSec}
              minSharePct={liveMinSharePct}
              onMinShareChange={setLiveMinSharePct}
              hideFramework={liveHideFramework}
              onHideFrameworkChange={setLiveHideFramework}
              onConnect={handleConnectLive}
              onDisconnect={handleDisconnectLive}
              onTogglePause={handleTogglePause}
              onRefreshNow={handleRefreshNow}
            />
          )}

          {activeView === "flamegraph" &&
            (profile && tree ? (
              <Flamegraph
                root={tree}
                searchQuery={searchQuery}
                onNotify={showToast}
                externalFocusQuery={externalFocusQuery}
                onClearExternalFocus={() => setExternalFocusQuery(null)}
                preserveViewOnUpdate={dataSourceMode === "live"}
              />
            ) : (
              <div className="empty-state">
                <p className="empty-state-title">
                  {loading ? "Loading folded-stack profile..." : "No profile loaded"}
                </p>
                <p className="empty-state-body">
                  Drop a <code>.folded</code> file here, open one from disk, or choose a built-in
                  sample in the sidebar.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleLoadSample(selectedSampleId)}
                  disabled={loading}
                >
                  Load sample
                </button>
              </div>
            ))}

          {activeView === "top-functions" && (
            <TopFunctionsPanel
              rows={topFunctionRows}
              totalSamples={profile?.totalSamples ?? 0}
              searchQuery={searchQuery}
              onJumpToFlamegraph={handleJumpToFlamegraph}
            />
          )}

          {activeView === "blockers" && (
            <BlockersPanel
              log={blockerLog}
              sourceName={blockerSource}
              loading={blockerLoading}
              error={blockerError}
              onLoadSample={() => void handleLoadBlockersSample()}
              onOpenFile={(file) => void handleBlockerFile(file)}
            />
          )}

          {activeView === "compare" && (
            <ComparePanel
              selfDiff={selfDiff}
              cumulativeDiff={cumulativeDiff}
              loading={diffLoading}
              error={diffError}
              searchQuery={searchQuery}
            />
          )}

          {activeView === "alerts" && (
            <AlertsPanel
              alerts={streamState.alerts}
              onCopyPath={handleCopyDumpPath}
              onClearAlerts={() =>
                setStreamState((prev) => streamReducer(prev, { type: "clear_alerts" }))
              }
            />
          )}
        </main>
      </div>

      {/* Global drag-and-drop overlay */}
      {isDragging && (
        <div className="drop-overlay" aria-live="polite">
          <div className="drop-overlay-card">
            <UploadIcon size={28} />
            <p className="drop-overlay-title">Drop to inspect locally</p>
            <p className="drop-overlay-sub">Supports .folded stack profiles and .jsonl blocker logs</p>
          </div>
        </div>
      )}

      {/* Toast notification */}
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}

export default App;
