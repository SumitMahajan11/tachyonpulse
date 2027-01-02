# TachyonPulse

**External Async & Thread Profiler for Live Python 3.15 Services**

TachyonPulse attaches to a running Python 3.15 process by PID, captures OS thread stacks and asyncio task await chains without pausing or modifying the target, detects event-loop blocking callbacks via `sys.monitoring`, aggregates and diffs folded stack profiles, streams live snapshots and alerts over localhost WebSocket, and captures read-only hung-process stack dumps.

## Feature Status

Status below reflects committed code and verified tests on `main` (see [docs/requirements-map.md](docs/requirements-map.md) for evidence links).

### DONE

- **External Sampler Engine (Module A):** Attach to a live Python 3.15 PID using stdlib `profiling.sampling` (Tachyon), capture OS thread stacks and `--async-aware` (`--async-mode running|all`) coroutine await chains, CLI validation, normalized sample schema (`v1.1`), and `.folded`/`.jsonl` conversion (`profiler/sampler.py`, `profiler/cli.py`, `profiler/schema.py`, `profiler/convert.py`, `profiler/probe.py`).
- **Event-Loop Blocker Detector (Module B):** Inject a `sys.monitoring` detector into a live process via `sys.remote_exec` targeting `asyncio.events.Handle._run`, configurable threshold (default `20.0 ms`), off-loop buffered JSONL persistence (`profiler/blocker.py`, `profiler/blocker_inject.py`). Measured `20/20` `/block` detections and `0` false positives across `/health` and `/work` (`reports/mid-review/blocker-evidence.md`).
- **Differential Flamegraph Compiler — Python (Module C):** Deterministic folded-stack aggregation (`profiler/aggregate.py`) and snapshot diffing (`profiler/diff.py`) supporting `self` and `cumulative` share modes, `--by-line`, `table`/`json`/`folded` outputs, and raw-JSONL rejection.
- **Live APM Dashboard & Alerts (Module D):** React 19 + TypeScript + D3 hierarchy dashboard with Flamegraph (Flame/Icicle, Focus on my code, search, minimap, inspector), Top functions, Blockers JSONL timeline, Compare diff viewer, Live WebSocket stream with 2-second refresh cycle/pause/reconnect/filters, live blocker alerts (`blocker` frames rate-limited to `20/s` per client), read-only one-shot hung-process stack dumps (`profiler/dump.py`, `hung_dump` frames), dark/light themes, and offline bundled fonts (`dashboard/src/`).
- **Target Workload & Benchmarks:** Standalone FastAPI/asyncio target app (`target_app/main.py`, `target_app/run.py`) with `/health`, `/work`, `/cpu`, `/block`, `/chain`, and test-only `/hang`, plus overhead and blocker evidence scripts (`scripts/benchmark_overhead.py`, `scripts/blocker_evidence.py`).
- **Exportable HTML Review Report:** Self-contained single-file HTML report generator (`scripts/build_report.py` -> `reports/final/tachyonpulse-review-report.html`) with inline CSS/SVG, light/dark modes, and print styles.

### LIMITED

- **Differential Compiler is Python-only:** No Rust implementation or `Cargo.toml` exists in this repository.
- **Platform support:** Verified on Windows 11 and Python `3.15.3` only; Linux/macOS behavior is untested.
- **Localhost-only streaming without auth:** `profiler/server.py` binds strictly to `127.0.0.1` with an origin allowlist and no TLS or authentication.
- **Overhead measurement floor:** Loopback `/health` benchmarks sit at a ~1 ms measurement floor (inconclusive on `/health`; alternating 10-pair run measured `+1.05%`, `+0.011 ms`, with overlapping ranges).
- **No timestamps in `.folded` / no stacks in raw JSONL:** Raw Tachyon JSONL lacks call stacks and timestamps; `.folded` provides full stacks but discards per-sample timestamps.
- **Mentor feedback pending:** `docs/review-feedback.md` is still the empty template awaiting live review feedback.

See [docs/known-limitations.md](docs/known-limitations.md) for the complete single-source list.

## Requirements

- **OS:** Windows 11 (verified on Build 26300, `10.0.26300`; Linux/macOS untested)
- **Python:** `3.15.3` (`py -3.15 --version` must succeed; install with `py install 3.15` on Windows if missing)
- **Node.js:** `22.x` (verified with `v22.19.0`, `npm 11.6.1`)
- **Git:** Git for Windows
- **Free ports:** `8000` (required for `target_app` and `pytest`), `8765` (for `profiler.server`), `5173`/`4173` (for Vite dev/preview)
- **Line endings on Windows:** Clone with `git clone -c core.autocrlf=false <repo-url>` so `dashboard/public/samples/day15-aggregated.folded` preserves LF endings required by `src/lib/folded.test.ts` (Git for Windows defaults to `core.autocrlf=true`).

## Setup (PowerShell)

Run from the repository root:

```powershell
# 1. Verify required runtimes
py -3.15 --version
node --version

# 2. Create and activate a Python 3.15 virtual environment
py -3.15 -m venv .venv
.\.venv\Scripts\Activate.ps1

# 3. Install TachyonPulse and dev dependencies
python -m pip install --upgrade pip
python -m pip install -e ".[dev]"

# 4. Install dashboard dependencies
cd dashboard
npm install
cd ..
```

If PowerShell blocks venv activation, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or invoke `.\.venv\Scripts\python.exe` directly without activating.

> **Important (Windows venv PIDs):** When starting `target_app` inside `.venv`, Windows spawns a launcher wrapper process and a child Python process. Always pass the **real child Python PID** printed by `target_app` (`Starting target_app (PID: <pid>)`) to `profiler` and `profiler.server`, never the wrapper PID.

## 5-Minute Demo Workflow

Full step-by-step script with timings, expected outputs, and recovery instructions: [docs/demo-workflow.md](docs/demo-workflow.md).

Quick commands (run from the repo root; replace `<PID>` with the real PID printed by `target_app`):

```powershell
# Terminal 1: Start target_app (port 8000 must be free)
.\.venv\Scripts\python.exe -m target_app.run

# Terminal 2: Trigger workload & profile via CLI
Invoke-RestMethod "http://127.0.0.1:8000/health"
$demoDir = Join-Path $env:TEMP "tp_demo"
New-Item -ItemType Directory -Force -Path $demoDir | Out-Null
.\.venv\Scripts\python.exe -m profiler <PID> --duration 3 --rate 100 --async-aware --output "$demoDir\demo.folded"

# Aggregate and diff folded snapshots
.\.venv\Scripts\python.exe -m profiler.aggregate benchmarks\results\day16-before.folded -o "$demoDir\agg.folded" --top 5
.\.venv\Scripts\python.exe -m profiler.diff benchmarks\results\day16-before.folded benchmarks\results\day16-after.folded --top 10

# Terminal 2 (live mode with blocker alerts + hung-process dump trigger)
.\.venv\Scripts\python.exe -m profiler.server <PID> --port 8765 --interval 2.0 --rate 100 --detect-blockers --block-threshold-ms 20 --health-url http://127.0.0.1:8000/health --health-interval 1.0 --health-timeout 0.5 --health-failures 2 --dump-dir "$demoDir\dumps"

# Terminal 3: Drive load (Ctrl+C to stop)
while ($true) {
    Invoke-RestMethod "http://127.0.0.1:8000/cpu?iterations=250000" | Out-Null
    Invoke-RestMethod "http://127.0.0.1:8000/block?duration_ms=50" | Out-Null
}

# Trigger a one-shot hang dump (test route only)
Invoke-RestMethod "http://127.0.0.1:8000/hang?duration_ms=6000"

# Terminal 4: Start the dashboard (open http://127.0.0.1:5173 -> Live stream -> Connect, then Alerts)
cd dashboard
npm run dev
```

## Running Tests & Building

Port `8000` must be free before running `pytest` (`tests/test_blocker.py` and `tests/test_server.py` start `target_app` on `127.0.0.1:8000`).

```powershell
# Python test suite
.\.venv\Scripts\python.exe -m pytest -q

# Dashboard unit tests & production build
cd dashboard
npm test
npm run build
cd ..

# Rebuild self-contained HTML review report
.\.venv\Scripts\python.exe scripts\build_report.py
```

Latest verified test counts and durations are recorded in [docs/test-summary.md](docs/test-summary.md).

## Known Limitations

Key limits (full list in [docs/known-limitations.md](docs/known-limitations.md)):

- Tested on Windows 11 and Python `3.15.3` only; Linux/macOS untested.
- `sys.remote_exec` requires the real child Python PID, not the `.venv` launcher wrapper PID.
- `target_app` port `8000` is fixed and must be free.
- Raw Tachyon JSONL has no full call stacks; `.folded` is the stack source and has no timestamps.
- Sample timing is approximate to one sampling interval (`~10 ms` at `100 Hz`).
- Blocker detector reports any callback over `--block-threshold-ms`; always inspect the `callback` name (heavy host load or `/cpu` can add unrelated events).
- Overhead benchmark floor is about `1 ms` on a single machine (`/health` inconclusive; tight run `+1.05%`).
- WebSocket server is localhost-only with an origin allowlist and no authentication.
- Diff compares relative shares, not absolute speed, with no statistical significance test.
- Hang dump capture is read-only and one-shot per hang episode; single-process target only.
- Differential compiler is Python-only (no Rust implementation).

## Project Structure

```text
TachyonPulse-repo/
├── api/                    # Reserved API package marker
├── benchmarks/results/     # Tracked benchmark JSON/JSONL and Day 16 folded snapshots
├── compiler/               # Reserved compiler package marker (diff/aggregate live in profiler/)
├── dashboard/              # React 19 + TypeScript + D3 flamegraph & live APM UI
│   ├── public/samples/     # Bundled real folded, diff, blocker, stream, and alert samples
│   ├── scripts/            # Screenshot capture & contrast verification scripts
│   └── src/                # Components, stream/diff/filter libs, styles, Vitest tests
├── docs/                   # Design, protocol, demo workflow, limitations, requirements map
├── profiler/               # Core Python package (Modules A, B, C, live server, hang dump)
│   ├── aggregate.py        # Deterministic folded-stack aggregation CLI
│   ├── blocker.py          # sys.monitoring event-loop blocker detector
│   ├── blocker_inject.py   # sys.remote_exec injection helper
│   ├── cli.py              # python -m profiler CLI & PID validation
│   ├── convert.py          # Raw Tachyon JSONL / folded -> normalized Capture converter
│   ├── diff.py             # Snapshot diff CLI (table / json / folded)
│   ├── dump.py             # Read-only hung-process dump capture & HealthPollState
│   ├── probe.py            # Tachyon profiling.sampling capability probe
│   ├── sampler.py          # External PID sampler wrapper (sync & async-aware)
│   ├── schema.py           # Normalized sample schema (v1.1)
│   ├── server.py           # Localhost WebSocket server (snapshots, blockers, hung_dump)
│   └── stream.py           # Cumulative snapshot collector
├── reports/
│   ├── final/              # Exportable HTML review report and final Alerts screenshot
│   └── mid-review/         # Mid-review overhead, blocker, dry-run docs & screenshots
├── scripts/
│   ├── benchmark_overhead.py
│   ├── blocker_evidence.py
│   └── build_report.py     # Generates reports/final/tachyonpulse-review-report.html
├── target_app/             # Separate FastAPI/asyncio workload (port 8000, no profiler hooks)
├── tests/                  # pytest unit & live-attach integration suite
└── pyproject.toml          # Package metadata and exact-pinned websockets==17.4
```

## Documentation

- [docs/demo-workflow.md](docs/demo-workflow.md) — Verified 5-minute review demo script and recovery steps
- [docs/test-summary.md](docs/test-summary.md) — Latest `pytest` and `vitest` runs, durations, skips, and weak points
- [docs/known-limitations.md](docs/known-limitations.md) — Single-source known limitations list
- [docs/requirements-map.md](docs/requirements-map.md) — Module requirements status map and open items
- [docs/stream-protocol.md](docs/stream-protocol.md) — WebSocket protocol (v1), `blocker` and `hung_dump` frames
- [docs/hang-dump.md](docs/hang-dump.md) — Read-only hung-process stack dump design and real excerpt
- [docs/blocker-detection.md](docs/blocker-detection.md) — `sys.monitoring` blocker detection and `sys.remote_exec`
- [docs/snapshot-diff.md](docs/snapshot-diff.md) — Snapshot diff methodology and Day 16 example
- [docs/aggregation.md](docs/aggregation.md) — Deterministic folded-stack aggregation
- [docs/sample-schema.md](docs/sample-schema.md) — Normalized sample schema (`v1.1`)
- [docs/async-aware.md](docs/async-aware.md) — Async coroutine stack reconstruction
- [docs/dashboard.md](docs/dashboard.md) — Dashboard architecture and views
- [docs/review-feedback.md](docs/review-feedback.md) — Mentor/reviewer feedback log (currently empty template)
- [reports/mid-review/overhead.md](reports/mid-review/overhead.md) — Overhead benchmark report
- [reports/mid-review/blocker-evidence.md](reports/mid-review/blocker-evidence.md) — Blocker detection proof (20/20, 0 FP)

---

**Project:** TachyonPulse · **Organization:** Infotact Solutions
