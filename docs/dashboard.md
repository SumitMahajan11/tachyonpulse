# Dashboard Architecture & Usage

The TachyonPulse dashboard (`dashboard/`) is a static, local-first performance instrument for inspecting folded-stack flamegraphs (`.folded`), event-loop blocker logs (`.jsonl`), and Day 16 snapshot diffs (`.json`). It makes zero external network requests at runtime and bundles `IBM Plex Sans` and `JetBrains Mono` locally via exact-pinned `@fontsource` packages.

## Design Direction & Token System

All visual tokens live in `dashboard/src/styles/tokens.css`:

- **Dark-first performance instrument** (`data-theme="dark"`) with a refined **warm-paper light mode** (`data-theme="light"`), persisted in `localStorage` and read before first paint.
- **Zero pure `#000` or pure `#fff` surfaces** — deep slate-graphite scale in dark mode, archival warm paper in light mode.
- **Meaningful semantic color palette** (verified ≥ 4.5:1 WCAG AA via `node dashboard/scripts/check-contrast.mjs`):
  - **Your code (`app`)**: perceptually stepped ochre → amber heat ramp driven by self-time share.
  - **Async tasks (`async`)**: cool cerulean ramp.
  - **Stdlib / asyncio (`stdlib`)**: recessive slate-indigo.
  - **Framework / 3rd-party (`framework`)**: quiet charcoal/stone (de-emphasized so user code visually leads).
  - **Thread roots (`thread`)**: neutral slate.
  - **Search / highlight match**: luminous gold with dark ink.
  - **Diverging diff colors (colour-blind safe)**: orange/vermilion (new / regressed) vs teal/cyan (improved / removed).
- **Typography**: `IBM Plex Sans` for UI copy and `JetBrains Mono` for code/metrics with `tabular-nums`, minimum `13px` readable body text.
- **Accessibility & motion**: `:focus-visible` outlines on every interactive control, full ARIA labels, `prefers-reduced-motion: reduce` fallback, keyboard navigation (`1–4` tabs, `/` search, `?` shortcuts modal, arrow keys + `Enter`/`Space` + `Escape` in flamegraph).

## Views & Features

1. **Flamegraph** (`1`): Defaults to **Focus on my code**, collapsing consecutive single-child framework/stdlib wrapper chains (`uvicorn`, `starlette`, `fastapi`, `anyio`, `asyncio` internals) with a toggle for **Full stack**. Includes Flame/Icicle orientation switch, zoom breadcrumbs, overview minimap strip, double-click highlight-all, live search highlighting, copy stack path, pin frame, and right-side caller/callee inspector panel.
2. **Top functions** (`2`): Sortable table with self % and cumulative % inline bars, category filter chips, search integration, and click-to-jump into the flamegraph.
3. **Blockers** (`3`): Summary stat tiles (count, max, mean, p95, skipped), inline SVG timeline strip chart with a 20 ms threshold line, severity coloring (`moderate`, `elevated`, `critical`), sortable duration bars, and linked row/dot selection.
4. **Compare** (`4`): Real Day 16 diff viewer backed by `day16-diff.json` (`self`) and `day16-diff-cumulative.json` (`cumulative`). Includes a diverging horizontal bar chart of top share-point shifts, status filter chips, and the relative-share caveat from `docs/snapshot-diff.md`.

## Bundled Real Samples (`dashboard/public/samples/`)

- `day8-raw.folded` (8,285 bytes) — sync/blocking capture
- `day11-async.folded` (21,144 bytes) — async task attribution capture
- `day15-aggregated.folded` (8,278 bytes) — aggregated folded profile
- `day16-before.folded` (34,626 bytes) — Day 16 baseline capture
- `day16-after.folded` (10,836 bytes) — Day 16 capture with `/block`
- `day16-diff.json` (10,615 bytes) — real `profiler.diff --format json` (self share)
- `day16-diff-cumulative.json` (27,865 bytes) — real `profiler.diff --by cumulative --format json`
- `mid-review-blockers-20ms.jsonl` (4,196 bytes) — 20 real `/block` events at 20 ms threshold

## Running Locally

```powershell
cd dashboard
npm install
node scripts/check-contrast.mjs
npm run build
npm test
npm run preview
```

Redesign screenshots live under `reports/mid-review/screenshots-v2/`.
