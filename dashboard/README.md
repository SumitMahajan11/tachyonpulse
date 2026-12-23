# TachyonPulse Dashboard

Static React + TypeScript + D3 (`d3-hierarchy`) flamegraph viewer for saved
`.folded` stack profiles. All parsing and rendering happen locally in the
browser with zero CDN calls or backend connections.

## Commands

Run from `dashboard/`:

```powershell
# Install pinned dependencies
npm install

# Start local dev server (http://127.0.0.1:5173)
npm run dev

# Type-check and build production bundle to dist/
npm run build

# Run Vitest unit and component tests
npm test
```

## Bundled Sample

- `public/samples/day8-raw.folded` — **real** captured profile copied from
  `benchmarks/results/day8-raw.folded` (8,285 bytes, 494 samples across 7 stack
  lines, containing `main.py:block:96` and `main.py:_cpu_burn`).

## Features

- File picker and drag-and-drop for local `.folded` / `.txt` files.
- One-click loader for the bundled real sample.
- Toggle to hide `tid:NNN` thread root frames.
- Distinct styling and legend for async task frames (`<task>:Task-N:0`).
- Frame search highlighting with match count and self-sample total.
- Click-to-zoom (plus `Enter`/`Space`) and `Reset zoom` (or `Escape`).
- Hover/focus tooltip with function name, `file:line`, samples, percent of
  total, and self samples.
- Malformed and count-only line counting with warning banner.

## Limits

- Static viewer only (no WebSocket, live streaming, or diff view).
- No flamegraph export (SVG/PNG download) yet.
- Very large profiles (tens of thousands of unique frame nodes) may slow SVG
  rendering; a canvas renderer is out of scope for Day 13.
