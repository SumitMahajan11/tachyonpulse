# Dashboard (Static Folded-Stack Flamegraph Viewer)

The `dashboard/` app is a local-only Vite + React + TypeScript + D3
(`d3-hierarchy`) frontend that loads saved TachyonPulse `.folded` files and
renders an interactive SVG flamegraph.

- **Stack:** React 19, TypeScript, Vite, `d3-hierarchy` (`partition`), Vitest.
- **No runtime network dependencies:** zero CDN links, zero external fonts, zero
  live WebSocket/backend calls.
- **Built-in sample:** `dashboard/public/samples/day8-raw.folded`, copied from
  the real capture `benchmarks/results/day8-raw.folded` (8,285 bytes, 494
  samples, containing `main.py:block:96` and `main.py:_cpu_burn`).

## Exact Commands

```powershell
cd dashboard
npm install
npm run dev      # http://127.0.0.1:5173
npm run build    # tsc --noEmit && vite build
npm test         # vitest run
```

## Folded Data Format

Each non-empty line has the form:

```text
frame1;frame2;frame3 <count>
```

Parser behavior (`dashboard/src/lib/folded.ts`):

- **Thread root:** leading `tid:NNN` frames are classified as `thread` and shown
  in slate grey. Users can hide them with the **Hide thread roots (tid:NNN)**
  toggle.
- **Async task marker:** `<task>:Task-N:0` frames are classified as `async` and
  rendered in a distinct blue palette noted in the legend.
- **Frames with colons:** file/function/line tokens are split from the right so
  Windows paths (`C:\...`) or names containing colons are preserved.
- **Blank lines:** ignored silently.
- **Count-only / malformed lines:** skipped without crashing, counted in
  `skippedLines`, and surfaced in a warning banner.
- **Tree invariant:** `root.value` equals the exact sum of parsed line counts.

## Controls & Accessibility

- File picker button, drag-and-drop onto the empty dropzone or loaded chart,
  and a built-in real sample loader.
- Keyboard navigation: every frame group has `role="button"`, `tabIndex={0}`,
  `aria-label`, `Enter`/`Space` zoom, and `Escape` to reset zoom.
- `:focus-visible` outlines on interactive elements and
  `prefers-reduced-motion: reduce` support.

## Limits

- Static only: no live WebSocket streaming, no diff view, and no backend API
  integration (planned for later days).
- SVG-based rendering works comfortably for small/medium captures; extremely
  large folded files may need aggregation or canvas rendering.
