import { useEffect, useMemo, useRef, useState } from "react";
import { hierarchy, partition, type HierarchyRectangularNode } from "d3-hierarchy";
import {
  CATEGORY_LABELS,
  classifyFrame,
  isCollapsibleCategory,
  type FrameCategory,
} from "../lib/classify";
import { getFlameFrameColors } from "../lib/colors";
import type { FlameNode } from "../lib/folded";
import { CopyIcon, PinIcon } from "./Icons";

export type FlameOrientation = "flame" | "icicle";

export interface FlamegraphProps {
  root: FlameNode;
  searchQuery: string;
  onNotify?: (message: string) => void;
  externalFocusQuery?: string | null;
  onClearExternalFocus?: () => void;
  preserveViewOnUpdate?: boolean;
}

interface EnrichedNode extends FlameNode {
  category: FrameCategory;
  collapsedCount: number;
  stackPath: string[];
  parentId: string | null;
  parentName: string | null;
}

interface TooltipState {
  node: EnrichedNode;
  x: number;
  y: number;
}

const ROW_HEIGHT = 28;
const CHAR_WIDTH_PX = 7.9;
const MIN_LABEL_WIDTH_PX = 40;
const DEFAULT_WIDTH_PX = 960;

function truncateLabel(label: string, widthPx: number): string {
  if (widthPx < MIN_LABEL_WIDTH_PX) {
    return "";
  }
  const maxChars = Math.floor((widthPx - 12) / CHAR_WIDTH_PX);
  if (maxChars <= 2) {
    return "";
  }
  if (label.length <= maxChars) {
    return label;
  }
  return `${label.slice(0, Math.max(1, maxChars - 1))}…`;
}

function matchesQuery(node: EnrichedNode, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return false;
  }
  return (
    node.name.toLowerCase().includes(normalizedQuery) ||
    node.raw.toLowerCase().includes(normalizedQuery) ||
    (node.file !== null && node.file.toLowerCase().includes(normalizedQuery))
  );
}

/**
 * Convert a raw FlameNode tree into an enriched tree with semantic categories,
 * full stack paths, and optional collapsing of consecutive single-child
 * framework/stdlib wrapper chains when `focusOnMyCode` is enabled.
 */
function buildEnrichedTree(
  node: FlameNode,
  focusOnMyCode: boolean,
  parent: EnrichedNode | null = null,
  ancestors: string[] = [],
): { tree: EnrichedNode; totalCollapsed: number } {
  const baseCategory = classifyFrame({
    raw: node.raw,
    name: node.name,
    file: node.file,
    kind: node.kind,
  });

  const currentPath = node.kind === "root" ? [node.name] : [...ancestors, node.raw];
  let totalCollapsed = 0;

  // Collapse linear chains of pure plumbing frames (framework/stdlib, self === 0, single child).
  const isCollapsibleChain = (n: FlameNode): boolean => {
    const cat = classifyFrame({ raw: n.raw, name: n.name, file: n.file, kind: n.kind });
    return isCollapsibleCategory(cat) && n.self === 0 && n.children.length === 1;
  };

  let nextChildrenSource = node.children;
  let collapsedHere = 0;
  let displayName = node.name;
  let displayRaw = node.raw;
  let displayFile = node.file;
  let displayLine = node.line;
  let displayCategory = baseCategory;

  if (focusOnMyCode && isCollapsibleChain(node)) {
    let cursor = node;
    let chainCount = 1;
    let lastCategory = baseCategory;
    while (cursor.children.length === 1 && isCollapsibleChain(cursor.children[0])) {
      cursor = cursor.children[0];
      lastCategory = classifyFrame({
        raw: cursor.raw,
        name: cursor.name,
        file: cursor.file,
        kind: cursor.kind,
      });
      chainCount += 1;
    }

    if (chainCount >= 2) {
      collapsedHere = chainCount - 1;
      totalCollapsed += collapsedHere;
      displayName = `(${chainCount} ${lastCategory === "framework" ? "framework" : "runtime"} frames)`;
      displayRaw = `${node.raw} … ${cursor.raw}`;
      displayFile = null;
      displayLine = null;
      displayCategory = lastCategory;
      nextChildrenSource = cursor.children;
    }
  }

  const enriched: EnrichedNode = {
    ...node,
    name: displayName,
    raw: displayRaw,
    file: displayFile,
    line: displayLine,
    category: displayCategory,
    collapsedCount: collapsedHere,
    stackPath: currentPath,
    parentId: parent ? parent.id : null,
    parentName: parent ? parent.name : null,
    children: [],
  };

  enriched.children = nextChildrenSource.map((child) => {
    const res = buildEnrichedTree(child, focusOnMyCode, enriched, currentPath);
    totalCollapsed += res.totalCollapsed;
    return res.tree;
  });

  return { tree: enriched, totalCollapsed };
}

function findEnrichedById(node: EnrichedNode, targetId: string): EnrichedNode | null {
  if (node.id === targetId) {
    return node;
  }
  for (const child of node.children as EnrichedNode[]) {
    const found = findEnrichedById(child, targetId);
    if (found) {
      return found;
    }
  }
  return null;
}

function findPathById(
  node: EnrichedNode,
  targetId: string,
  path: EnrichedNode[] = [],
): EnrichedNode[] | null {
  const next = [...path, node];
  if (node.id === targetId) {
    return next;
  }
  for (const child of node.children as EnrichedNode[]) {
    const found = findPathById(child, targetId, next);
    if (found) {
      return found;
    }
  }
  return null;
}

function findFirstMatchByQuery(node: EnrichedNode, query: string): EnrichedNode | null {
  if (matchesQuery(node, query)) {
    return node;
  }
  for (const child of node.children as EnrichedNode[]) {
    const found = findFirstMatchByQuery(child, query);
    if (found) {
      return found;
    }
  }
  return null;
}

export function Flamegraph({
  root,
  searchQuery,
  onNotify,
  externalFocusQuery,
  onClearExternalFocus,
  preserveViewOnUpdate = false,
}: FlamegraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [width, setWidth] = useState<number>(DEFAULT_WIDTH_PX);
  const [focusOnMyCode, setFocusOnMyCode] = useState<boolean>(true);
  const [orientation, setOrientation] = useState<FlameOrientation>("flame");
  const [zoomId, setZoomId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [highlightFuncName, setHighlightFuncName] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [frameMissingNotice, setFrameMissingNotice] = useState<string | null>(null);

  const { tree: enrichedRoot, totalCollapsed } = useMemo(
    () => buildEnrichedTree(root, focusOnMyCode),
    [root, focusOnMyCode],
  );

  useEffect(() => {
    if (!preserveViewOnUpdate) {
      setZoomId(null);
      setSelectedId(null);
      setPinnedId(null);
      setHighlightFuncName(null);
      setTooltip(null);
      setFrameMissingNotice(null);
      return;
    }
    let missing = false;
    setZoomId((prev) => {
      if (prev && !findEnrichedById(enrichedRoot, prev)) {
        missing = true;
        return null;
      }
      return prev;
    });
    setSelectedId((prev) => {
      if (prev && !findEnrichedById(enrichedRoot, prev)) {
        missing = true;
        return null;
      }
      return prev;
    });
    setPinnedId((prev) => {
      if (prev && !findEnrichedById(enrichedRoot, prev)) {
        missing = true;
        return null;
      }
      return prev;
    });
    if (missing) {
      setFrameMissingNotice("Selected or zoomed frame no longer present in the latest snapshot.");
    }
    setTooltip(null);
  }, [enrichedRoot, preserveViewOnUpdate]);

  useEffect(() => {
    if (!externalFocusQuery) {
      return;
    }
    const found = findFirstMatchByQuery(enrichedRoot, externalFocusQuery.toLowerCase());
    if (found) {
      setSelectedId(found.id);
      setPinnedId(found.id);
      setHighlightFuncName(found.name);
      if (found.id !== enrichedRoot.id) {
        setZoomId(found.parentId ?? found.id);
      }
    }
    onClearExternalFocus?.();
  }, [externalFocusQuery, enrichedRoot, onClearExternalFocus]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }
    const updateWidth = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) {
        setWidth(Math.max(320, next));
      }
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (highlightFuncName) {
          setHighlightFuncName(null);
        } else if (zoomId !== null) {
          setZoomId(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomId, highlightFuncName]);

  const activeRoot = useMemo(() => {
    if (!zoomId) {
      return enrichedRoot;
    }
    return findEnrichedById(enrichedRoot, zoomId) ?? enrichedRoot;
  }, [enrichedRoot, zoomId]);

  const breadcrumbs = useMemo(() => {
    if (!zoomId) {
      return [enrichedRoot];
    }
    return findPathById(enrichedRoot, zoomId) ?? [enrichedRoot];
  }, [enrichedRoot, zoomId]);

  const inspectorNode = useMemo(() => {
    const target = pinnedId ?? selectedId;
    if (target) {
      const found = findEnrichedById(enrichedRoot, target);
      if (found) {
        return found;
      }
    }
    return activeRoot;
  }, [enrichedRoot, pinnedId, selectedId, activeRoot]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const { nodes, svgHeight, matchCount, matchedSamples, appFrameSharePct, appInclusivePct } =
    useMemo(() => {
      const h = hierarchy<EnrichedNode>(activeRoot).sum((d) =>
        d.children.length === 0 ? d.value : d.self,
      );
      h.sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || a.data.name.localeCompare(b.data.name));

      const maxDepth = h.height;
      const computedHeight = Math.max(ROW_HEIGHT * 2, (maxDepth + 1) * ROW_HEIGHT);
      const layout = partition<EnrichedNode>().size([width, computedHeight]).padding(1.5);
      const laidOut = layout(h);
      const descendants = laidOut.descendants();

      let count = 0;
      let samples = 0;
      let appSelf = 0;
      let appInclusive = 0;
      for (const node of descendants) {
        if (node.data.category === "app") {
          appSelf += node.data.self;
          // Count top-level app entrypoints once for inclusive share.
          if (!node.ancestors().slice(1).some((anc) => anc.data.category === "app")) {
            appInclusive += node.data.value;
          }
        }
        if (normalizedQuery && matchesQuery(node.data, normalizedQuery)) {
          count += 1;
          samples += node.data.self;
        }
      }

      const total = root.value || 1;
      return {
        nodes: descendants,
        svgHeight: computedHeight,
        matchCount: count,
        matchedSamples: samples,
        appFrameSharePct: (appSelf / total) * 100,
        appInclusivePct: Math.min(100, (appInclusive / total) * 100),
      };
    }, [activeRoot, width, normalizedQuery, root.value]);

  const totalSamples = root.value || 1;
  const activeSamples = activeRoot.value || 1;
  const isZoomed = activeRoot.id !== enrichedRoot.id;

  const copyStackPath = async (node: EnrichedNode) => {
    const text = node.stackPath.join(";");
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.(`Copied stack path (${node.stackPath.length} frames)`);
    } catch {
      onNotify?.("Clipboard unavailable in this browser context");
    }
  };

  const handleSelectNode = (node: HierarchyRectangularNode<EnrichedNode>) => {
    setSelectedId(node.data.id);
    if (node.data.id === activeRoot.id) {
      setZoomId(null);
    } else {
      setZoomId(node.data.id);
    }
    setTooltip(null);
  };

  const handleMoveFocus = (currentEl: SVGGElement, delta: number) => {
    const svg = svgRef.current;
    if (!svg) {
      return;
    }
    const items = Array.from(svg.querySelectorAll<SVGGElement>("g.flame-node"));
    const idx = items.indexOf(currentEl);
    if (idx === -1) {
      return;
    }
    const nextIdx = Math.max(0, Math.min(items.length - 1, idx + delta));
    items[nextIdx]?.focus();
  };

  if (root.value === 0) {
    return (
      <div className="empty-state">
        <p className="empty-state-title">No stack samples to render</p>
        <p className="empty-state-body">Load a folded-stack profile with at least one valid entry.</p>
      </div>
    );
  }

  // Minimap metrics
  const zoomRatio = Math.min(1, activeRoot.value / totalSamples);
  const minimapOffsetPct = useMemo(() => {
    if (!isZoomed) {
      return 0;
    }
    const fullH = hierarchy<EnrichedNode>(enrichedRoot).sum((d) =>
      d.children.length === 0 ? d.value : d.self,
    );
    fullH.sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || a.data.name.localeCompare(b.data.name));
    const laidOut = partition<EnrichedNode>().size([100, 10])(fullH);
    const match = laidOut.descendants().find((d) => d.data.id === activeRoot.id);
    return match ? match.x0 : 0;
  }, [enrichedRoot, activeRoot.id, isZoomed]);

  const sortedChildren = [...(inspectorNode.children as EnrichedNode[])].sort(
    (a, b) => b.value - a.value,
  );

  return (
    <div className="flame-workspace">
      <div className="flame-main-col">
        {frameMissingNotice && (
          <div className="notice-warn" role="status">
            <span>{frameMissingNotice}</span>{" "}
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => setFrameMissingNotice(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Controls strip */}
        <div className="flame-toolbar">
          <div className="flame-toolbar-left">
            <div className="segmented" role="group" aria-label="Stack visibility mode">
              <button
                type="button"
                className={focusOnMyCode ? "seg-btn seg-btn-active" : "seg-btn"}
                aria-pressed={focusOnMyCode}
                onClick={() => {
                  setFocusOnMyCode(true);
                  setZoomId(null);
                }}
              >
                Focus on my code
              </button>
              <button
                type="button"
                className={!focusOnMyCode ? "seg-btn seg-btn-active" : "seg-btn"}
                aria-pressed={!focusOnMyCode}
                onClick={() => {
                  setFocusOnMyCode(false);
                  setZoomId(null);
                }}
              >
                Full stack
              </button>
            </div>

            {focusOnMyCode && totalCollapsed > 0 && (
              <span className="collapse-badge">
                {totalCollapsed} framework/stdlib {totalCollapsed === 1 ? "frame" : "frames"} collapsed
              </span>
            )}
          </div>

          <div className="flame-toolbar-right">
            <div className="segmented" role="group" aria-label="Flamegraph orientation">
              <button
                type="button"
                className={orientation === "flame" ? "seg-btn seg-btn-active" : "seg-btn"}
                aria-pressed={orientation === "flame"}
                onClick={() => setOrientation("flame")}
              >
                Flame
              </button>
              <button
                type="button"
                className={orientation === "icicle" ? "seg-btn seg-btn-active" : "seg-btn"}
                aria-pressed={orientation === "icicle"}
                onClick={() => setOrientation("icicle")}
              >
                Icicle
              </button>
            </div>

            <button
              type="button"
              className="btn btn-compact"
              disabled={!isZoomed}
              onClick={() => setZoomId(null)}
            >
              Reset zoom
            </button>
          </div>
        </div>

        {/* Zoom status + Breadcrumb trail */}
        <div className="flame-status-row">
          {isZoomed ? (
            <div className="zoom-summary">
              <span className="zoom-badge">
                Zoomed into <span className="mono-inline">{activeRoot.name}</span>
              </span>
              <span className="zoom-meta">
                {activeRoot.value.toLocaleString()} samples (
                {((activeRoot.value / totalSamples) * 100).toFixed(1)}% of total)
              </span>
              <nav className="breadcrumbs" aria-label="Zoom breadcrumbs">
                {breadcrumbs.slice(-4).map((crumb, idx, arr) => (
                  <span key={crumb.id} className="breadcrumb-item">
                    {idx > 0 && <span className="breadcrumb-sep" aria-hidden="true">/</span>}
                    <button
                      type="button"
                      className={
                        idx === arr.length - 1
                          ? "breadcrumb-btn breadcrumb-current"
                          : "breadcrumb-btn"
                      }
                      onClick={() =>
                        setZoomId(crumb.id === enrichedRoot.id ? null : crumb.id)
                      }
                    >
                      {crumb.name}
                    </button>
                  </span>
                ))}
              </nav>
            </div>
          ) : (
            <span className="flame-hint">
              Your code:{" "}
              <strong>{appFrameSharePct.toFixed(1)}%</strong> self
              {appInclusivePct > appFrameSharePct + 0.5 && (
                <>
                  {" "}
                  (<strong>{appInclusivePct.toFixed(1)}%</strong> inclusive)
                </>
              )}
              . Click to zoom, double-click to highlight all.
            </span>
          )}

          <div className="flame-badges">
            {highlightFuncName && (
              <button
                type="button"
                className="chip chip-action"
                onClick={() => setHighlightFuncName(null)}
              >
                Highlighting: {highlightFuncName} ×
              </button>
            )}
            {normalizedQuery && (
              <span className="match-pill">
                {matchCount} matching {matchCount === 1 ? "frame" : "frames"} ({matchedSamples} self)
              </span>
            )}
          </div>
        </div>

        {/* Overview minimap strip */}
        <div className="minimap-strip" aria-label="Zoom overview strip">
          <div
            className="minimap-viewport"
            style={{
              left: `${minimapOffsetPct}%`,
              width: `${Math.max(4, zoomRatio * 100)}%`,
            }}
          />
          <span className="minimap-label">
            {isZoomed
              ? `Viewing ${(zoomRatio * 100).toFixed(1)}% of ${totalSamples.toLocaleString()} samples`
              : `Full capture: ${totalSamples.toLocaleString()} samples`}
          </span>
        </div>

        {/* Legend */}
        <div className="flame-legend" aria-label="Color legend">
          <span className="legend-item">
            <span className="legend-swatch swatch-app" aria-hidden="true" />
            Your code (heat = self %)
          </span>
          <span className="legend-item">
            <span className="legend-swatch swatch-async" aria-hidden="true" />
            Async task
          </span>
          <span className="legend-item">
            <span className="legend-swatch swatch-stdlib" aria-hidden="true" />
            Stdlib / asyncio
          </span>
          <span className="legend-item">
            <span className="legend-swatch swatch-framework" aria-hidden="true" />
            Framework / 3rd-party
          </span>
          <span className="legend-item">
            <span className="legend-swatch swatch-thread" aria-hidden="true" />
            Thread root
          </span>
          <span className="legend-item">
            <span className="legend-swatch swatch-match" aria-hidden="true" />
            Search / highlight
          </span>
        </div>

        {/* Main SVG canvas */}
        <div ref={containerRef} className="flamegraph-scroll">
          <svg
            ref={svgRef}
            className="flamegraph-svg"
            viewBox={`0 0 ${width} ${svgHeight}`}
            width={width}
            height={svgHeight}
            role="img"
            aria-label={`Flamegraph with ${root.value} total samples`}
          >
            {nodes.map((d) => {
              const boxW = Math.max(0, d.x1 - d.x0);
              const boxH = Math.max(2, d.y1 - d.y0);
              if (boxW < 0.75) {
                return null;
              }
              const yPos = orientation === "flame" ? svgHeight - d.y1 : d.y0;
              const isSearchMatch =
                (normalizedQuery.length > 0 && matchesQuery(d.data, normalizedQuery)) ||
                (highlightFuncName !== null && d.data.name === highlightFuncName);
              const isAnyFilterActive = normalizedQuery.length > 0 || highlightFuncName !== null;
              const isPinned = pinnedId === d.data.id;
              const isDimmed = focusOnMyCode && isCollapsibleCategory(d.data.category);
              const selfShare = d.data.self / totalSamples;
              const colors = getFlameFrameColors(
                d.data.category,
                selfShare,
                isSearchMatch,
                isPinned,
                isDimmed,
              );
              const label = truncateLabel(d.data.name, boxW);
              const pct = ((d.data.value / totalSamples) * 100).toFixed(1);
              const ariaText = `${d.data.name}, ${CATEGORY_LABELS[d.data.category]}, ${d.data.value} samples (${pct}%)`;

              return (
                <g
                  key={d.data.id}
                  className="flame-node"
                  transform={`translate(${d.x0},${yPos})`}
                  role="button"
                  tabIndex={0}
                  aria-label={ariaText}
                  onClick={() => handleSelectNode(d)}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    setHighlightFuncName((prev) =>
                      prev === d.data.name ? null : d.data.name,
                    );
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      handleSelectNode(d);
                    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                      event.preventDefault();
                      handleMoveFocus(event.currentTarget, 1);
                    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                      event.preventDefault();
                      handleMoveFocus(event.currentTarget, -1);
                    } else if (event.key === "Escape" && isZoomed) {
                      event.preventDefault();
                      setZoomId(null);
                    }
                  }}
                  onMouseMove={(event) => {
                    setTooltip({
                      node: d.data,
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }}
                  onMouseEnter={() => {
                    if (!pinnedId) {
                      setSelectedId(d.data.id);
                    }
                  }}
                  onMouseLeave={() => setTooltip(null)}
                  onFocus={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    if (!pinnedId) {
                      setSelectedId(d.data.id);
                    }
                    setTooltip({
                      node: d.data,
                      x: rect.left,
                      y: rect.bottom,
                    });
                  }}
                  onBlur={() => setTooltip(null)}
                >
                  <rect
                    className={
                      isSearchMatch
                        ? "flame-rect flame-rect-matched"
                        : isPinned
                          ? "flame-rect flame-rect-pinned"
                          : "flame-rect"
                    }
                    width={boxW}
                    height={boxH}
                    rx={3}
                    fill={colors.fill}
                    stroke={colors.stroke}
                    strokeWidth={isSearchMatch || isPinned ? 1.5 : 0.75}
                    opacity={isAnyFilterActive && !isSearchMatch ? 0.22 : 1}
                  />
                  {label && (
                    <text
                      className="flame-label"
                      x={6}
                      y={boxH / 2 + 4.5}
                      fill={colors.text}
                      fontWeight={d.data.category === "app" ? 600 : 400}
                    >
                      {label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Right-side frame inspector panel */}
      <aside className="inspector-panel" aria-label="Selected frame details">
        <div className="inspector-header">
          <span className={`cat-chip cat-chip-${inspectorNode.category}`}>
            {CATEGORY_LABELS[inspectorNode.category]}
          </span>
          <div className="inspector-actions">
            <button
              type="button"
              className={pinnedId === inspectorNode.id ? "btn-icon btn-icon-active" : "btn-icon"}
              aria-label={pinnedId === inspectorNode.id ? "Unpin frame" : "Pin frame"}
              title={pinnedId === inspectorNode.id ? "Unpin frame" : "Pin frame"}
              onClick={() =>
                setPinnedId((prev) => (prev === inspectorNode.id ? null : inspectorNode.id))
              }
            >
              <PinIcon />
            </button>
            <button
              type="button"
              className="btn-icon"
              aria-label="Copy stack path"
              title="Copy stack path"
              onClick={() => void copyStackPath(inspectorNode)}
            >
              <CopyIcon />
            </button>
          </div>
        </div>

        <h3 className="inspector-title">{inspectorNode.name}</h3>
        {inspectorNode.file && (
          <div className="inspector-location">
            {inspectorNode.file}
            {inspectorNode.line !== null ? `:${inspectorNode.line}` : ""}
          </div>
        )}

        <div className="inspector-metrics">
          <div className="metric-box">
            <span className="metric-label">Total</span>
            <span className="metric-val">{inspectorNode.value.toLocaleString()}</span>
            <span className="metric-sub">
              {((inspectorNode.value / totalSamples) * 100).toFixed(2)}%
            </span>
          </div>
          <div className="metric-box">
            <span className="metric-label">Self</span>
            <span className="metric-val">{inspectorNode.self.toLocaleString()}</span>
            <span className="metric-sub">
              {((inspectorNode.self / totalSamples) * 100).toFixed(2)}%
            </span>
          </div>
        </div>

        <div className="inspector-section">
          <div className="inspector-section-title">Caller</div>
          {inspectorNode.parentId && inspectorNode.parentName ? (
            <button
              type="button"
              className="inspector-link-row"
              onClick={() => {
                setSelectedId(inspectorNode.parentId);
                setPinnedId(inspectorNode.parentId);
              }}
            >
              <span className="inspector-link-name">{inspectorNode.parentName}</span>
            </button>
          ) : (
            <div className="inspector-muted">Root frame</div>
          )}
        </div>

        <div className="inspector-section">
          <div className="inspector-section-title">
            Top callees ({sortedChildren.length})
          </div>
          {sortedChildren.length === 0 ? (
            <div className="inspector-muted">Leaf frame (all time is self time).</div>
          ) : (
            <ul className="inspector-children">
              {sortedChildren.slice(0, 6).map((child) => {
                const pct = ((child.value / Math.max(1, inspectorNode.value)) * 100).toFixed(1);
                return (
                  <li key={child.id}>
                    <button
                      type="button"
                      className="inspector-child-btn"
                      onClick={() => {
                        setSelectedId(child.id);
                        setPinnedId(child.id);
                      }}
                    >
                      <span className="inspector-child-name">{child.name}</span>
                      <span className="inspector-child-pct">{pct}%</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="inspector-section">
          <button
            type="button"
            className="btn btn-compact btn-full"
            onClick={() =>
              setHighlightFuncName((prev) =>
                prev === inspectorNode.name ? null : inspectorNode.name,
              )
            }
          >
            {highlightFuncName === inspectorNode.name
              ? "Clear highlight"
              : "Highlight all occurrences"}
          </button>
        </div>
      </aside>

      {/* Rich hover tooltip */}
      {tooltip && (
        <div
          className="tooltip"
          role="status"
          aria-live="polite"
          style={{
            left: Math.min(tooltip.x + 16, Math.max(12, window.innerWidth - 400)),
            top: Math.min(tooltip.y + 18, Math.max(12, window.innerHeight - 165)),
          }}
        >
          <div className="tooltip-top">
            <span className="tooltip-name">{tooltip.node.name}</span>
            <span className={`cat-chip cat-chip-${tooltip.node.category}`}>
              {CATEGORY_LABELS[tooltip.node.category]}
            </span>
          </div>
          {tooltip.node.file && (
            <div className="tooltip-loc">
              {tooltip.node.file}
              {tooltip.node.line !== null ? `:${tooltip.node.line}` : ""}
            </div>
          )}
          <div className="tooltip-grid">
            <div>
              <span className="tooltip-k">Total</span>
              <span className="tooltip-v">
                {tooltip.node.value.toLocaleString()} (
                {((tooltip.node.value / totalSamples) * 100).toFixed(2)}%)
              </span>
            </div>
            <div>
              <span className="tooltip-k">Self</span>
              <span className="tooltip-v">
                {tooltip.node.self.toLocaleString()} (
                {((tooltip.node.self / totalSamples) * 100).toFixed(2)}%)
              </span>
            </div>
          </div>
          {isZoomed && (
            <div className="tooltip-view-share">
              {((tooltip.node.value / activeSamples) * 100).toFixed(2)}% of zoomed view
            </div>
          )}
          <div className="tooltip-hint">Click to zoom · Double-click to highlight all</div>
        </div>
      )}
    </div>
  );
}
