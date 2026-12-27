# TachyonPulse Dashboard

Static, local-first performance profiler instrument built with React 19, TypeScript, Vite, and `d3-hierarchy`. Zero runtime CDN requests — fonts (`IBM Plex Sans` and `JetBrains Mono`) are bundled locally via exact-pinned `@fontsource` packages.

## Views

- **Flamegraph**: Focus-on-my-code collapsing of framework/stdlib frames, Flame/Icicle toggle, breadcrumbs, overview minimap, double-click highlight-all, right-side inspector with callers/callees/pin/copy-stack.
- **Top functions**: Sortable self & cumulative % table with inline bars, category chips, click-to-jump.
- **Blockers**: Summary stats (count, max, mean, p95), timeline strip chart with threshold line, severity-coded sortable table with linked dot/row selection.
- **Compare**: Real Day 16 snapshot diff (`self` and `cumulative`) with diverging share-point bar chart and status filter chips.

## Commands

```powershell
npm install
node scripts/check-contrast.mjs
npm run build
npm test
npm run preview
```

See [docs/dashboard.md](../docs/dashboard.md) for architecture, design tokens, and bundled real samples.
