import { useMemo, useState } from "react";
import { CATEGORY_LABELS, type FrameCategory } from "../lib/classify";
import type { TopFunctionRow } from "../lib/topFunctions";

export interface TopFunctionsPanelProps {
  rows: TopFunctionRow[];
  totalSamples: number;
  searchQuery: string;
  onJumpToFlamegraph: (functionName: string) => void;
}

type SortKey = "selfSamples" | "cumulativeSamples" | "name";

export function TopFunctionsPanel({
  rows,
  totalSamples,
  searchQuery,
  onJumpToFlamegraph,
}: TopFunctionsPanelProps) {
  const [sortKey, setSortKey] = useState<SortKey>("selfSamples");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [categoryFilter, setCategoryFilter] = useState<FrameCategory | "all">("all");

  const handleSort = (nextKey: SortKey) => {
    if (sortKey === nextKey) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(nextKey);
      setSortDir(nextKey === "name" ? "asc" : "desc");
    }
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows
      .filter((row) => {
        if (categoryFilter !== "all" && row.category !== categoryFilter) {
          return false;
        }
        if (!q) {
          return true;
        }
        return (
          row.name.toLowerCase().includes(q) ||
          row.key.toLowerCase().includes(q) ||
          (row.file !== null && row.file.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        const mult = sortDir === "desc" ? -1 : 1;
        if (sortKey === "name") {
          return a.name.localeCompare(b.name) * (sortDir === "asc" ? 1 : -1);
        }
        return (a[sortKey] - b[sortKey]) * mult || a.name.localeCompare(b.name);
      });
  }, [rows, categoryFilter, searchQuery, sortKey, sortDir]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows.length, app: 0, async: 0, stdlib: 0, framework: 0 };
    for (const r of rows) {
      if (r.category in c) {
        c[r.category] += 1;
      }
    }
    return c;
  }, [rows]);

  if (rows.length === 0) {
    return (
      <div className="empty-state">
        <p className="empty-state-title">No functions available</p>
        <p className="empty-state-body">Load a folded-stack profile to inspect hot functions.</p>
      </div>
    );
  }

  return (
    <section className="panel-card" aria-labelledby="top-functions-heading">
      <div className="panel-top">
        <div>
          <h2 id="top-functions-heading" className="panel-title">
            Top functions
          </h2>
          <p className="panel-subtitle">
            {filtered.length} of {rows.length} functions across {totalSamples.toLocaleString()}{" "}
            samples. Click any row to jump to it in the flamegraph.
          </p>
        </div>

        <div className="chip-row" role="group" aria-label="Filter by category">
          {(["all", "app", "async", "stdlib", "framework"] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              className={categoryFilter === cat ? "chip chip-active" : "chip"}
              aria-pressed={categoryFilter === cat}
              onClick={() => setCategoryFilter(cat)}
            >
              {cat === "all" ? "All" : CATEGORY_LABELS[cat]} ({counts[cat] ?? 0})
            </button>
          ))}
        </div>
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th
                scope="col"
                aria-sort={
                  sortKey === "name" ? (sortDir === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" className="sort-btn" onClick={() => handleSort("name")}>
                  Function {sortKey === "name" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                </button>
              </th>
              <th scope="col">Category</th>
              <th
                scope="col"
                aria-sort={
                  sortKey === "selfSamples"
                    ? sortDir === "desc"
                      ? "descending"
                      : "ascending"
                    : "none"
                }
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort("selfSamples")}
                >
                  Self % {sortKey === "selfSamples" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={
                  sortKey === "cumulativeSamples"
                    ? sortDir === "desc"
                      ? "descending"
                      : "ascending"
                    : "none"
                }
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort("cumulativeSamples")}
                >
                  Cumulative %{" "}
                  {sortKey === "cumulativeSamples" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                </button>
              </th>
              <th scope="col">Location</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => (
              <tr
                key={row.key}
                className="clickable-row"
                onClick={() => onJumpToFlamegraph(row.name)}
              >
                <td className="mono-cell fn-name-cell">{row.name}</td>
                <td>
                  <span className={`cat-chip cat-chip-${row.category}`}>
                    {CATEGORY_LABELS[row.category]}
                  </span>
                </td>
                <td className="bar-cell">
                  <div className="inline-bar-wrap">
                    <span className="inline-bar-track" aria-hidden="true">
                      <span
                        className="inline-bar-fill inline-bar-self"
                        style={{ width: `${Math.min(100, row.selfPct)}%` }}
                      />
                    </span>
                    <span className="mono-cell pct-val">
                      {row.selfPct.toFixed(1)}% ({row.selfSamples})
                    </span>
                  </div>
                </td>
                <td className="bar-cell">
                  <div className="inline-bar-wrap">
                    <span className="inline-bar-track" aria-hidden="true">
                      <span
                        className="inline-bar-fill inline-bar-cum"
                        style={{ width: `${Math.min(100, row.cumulativePct)}%` }}
                      />
                    </span>
                    <span className="mono-cell pct-val">
                      {row.cumulativePct.toFixed(1)}% ({row.cumulativeSamples})
                    </span>
                  </div>
                </td>
                <td className="source-cell" title={row.file ?? undefined}>
                  {row.file ? `${row.file}${row.line !== null ? `:${row.line}` : ""}` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
