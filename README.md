# TachyonPulse

### Zero-Overhead Production Async & Thread Profiler

TachyonPulse is a Python profiling and observability tool designed to investigate performance bottlenecks in running Python services, especially applications combining asyncio and multi-threading.

## Project Overview

The goal is to attach to running Python processes, collect thread and asynchronous task stack samples, detect event-loop blockers, compare profiling snapshots, and visualize performance through a live APM dashboard.

## Core Modules

1. **External Sampler Engine**
   - Attach to running Python processes using their PID.
   - Capture OS thread stacks and asyncio task information.

2. **Event-Loop Blocker Detector**
   - Use sys.monitoring.
   - Identify coroutines that block the event loop beyond a configurable threshold.

3. **Differential Flamegraph Compiler**
   - Aggregate stack samples.
   - Compare profiling snapshots.
   - Highlight performance regressions.

4. **Live APM Dashboard**
   - React-based dashboard with D3 flamegraphs.
   - Real-time updates through WebSockets.
   - Display profiling results and hung-process thread dumps.

## Technology Stack

- Python 3.15 and Tachyon profiler
- sys.monitoring
- FastAPI and asyncio
- Rust (for performance-critical components)
- React
- D3-Flamegraph
- WebSockets

## Development Status

Updated to match committed code and tests on `main` (`be918c2`). An item is marked **Done** only when backed by both an implementation file and passing tests (`120` Python tests, `36` dashboard tests).

- **Done:**
  - Target FastAPI/asyncio workload & stress routes (`target_app/main.py`, `tests/test_target_app.py`)
  - Tachyon profiler capability probe & live PID attach verification (`profiler/probe.py`, `tests/test_probe.py`, [docs/tachyon-capability.md](docs/tachyon-capability.md))
  - External sampler engine & CLI validation (`profiler/sampler.py`, `profiler/cli.py`, `tests/test_sampler.py`, `tests/test_cli.py`, `tests/test_e2e_sampling.py`)
  - Normalized sample schema & format conversion (`profiler/schema.py`, `profiler/convert.py`, `tests/test_schema.py`, `tests/test_convert.py`, [docs/sample-schema.md](docs/sample-schema.md))
  - Event-loop blocker detector using `sys.monitoring` (`profiler/blocker.py`, `profiler/blocker_inject.py`, `tests/test_blocker.py`, [reports/mid-review/blocker-evidence.md](reports/mid-review/blocker-evidence.md))
  - Folded-stack aggregation pipeline (`profiler/aggregate.py`, `tests/test_aggregate.py`, [docs/aggregation.md](docs/aggregation.md))
  - Python snapshot diff / differential folded output (`profiler/diff.py`, `tests/test_diff.py`, [docs/snapshot-diff.md](docs/snapshot-diff.md))
  - WebSocket streaming server & cumulative stack collector (`profiler/server.py`, `profiler/stream.py`, `tests/test_server.py`, `tests/test_stream.py`, [docs/stream-protocol.md](docs/stream-protocol.md))
  - Dashboard UI: flamegraph, search/filter, dark/light themes, blocker timeline from JSONL upload, compare/top-functions views, and live WebSocket client (`dashboard/src/App.tsx`, `dashboard/src/components/Flamegraph.tsx`, `dashboard/src/components/BlockersPanel.tsx`, `dashboard/src/components/ComparePanel.tsx`, `dashboard/src/components/TopFunctionsPanel.tsx`, `dashboard/src/components/LivePanel.tsx`, `dashboard/src/lib/stream.ts`, `dashboard/src/App.test.tsx`, `dashboard/src/components/Flamegraph.test.tsx`, `dashboard/src/components/BlockersPanel.test.tsx`, `dashboard/src/lib/stream.test.ts`, `dashboard/src/lib/diff.test.ts`, `dashboard/src/lib/folded.test.ts`, `dashboard/src/lib/blockers.test.ts`)
  - Mid-review overhead benchmark helpers & report (`scripts/benchmark_overhead.py`, `tests/test_benchmark_helpers.py`, [reports/mid-review/overhead.md](reports/mid-review/overhead.md))
- **Partial:**
  - Differential Flamegraph Compiler: Python implementation is complete; Rust implementation is not present.
  - Live APM Dashboard: static/live flamegraph, search, compare, top-functions, and JSONL blocker timeline are implemented; live blocker alerts over WebSocket, hung-process thread dumps, and HTML report export are not present.

### Known limitations

- **No Rust compiler:** Snapshot aggregation and differential comparison are implemented in Python only (`profiler/aggregate.py`, `profiler/diff.py`); there is no Rust code or `Cargo.toml` in this repository.
- **No live blocker alerts over WebSocket:** Blocker events are loaded in the dashboard from JSONL files (`dashboard/src/components/BlockersPanel.tsx`); `profiler/server.py` streams cumulative stack snapshots only.
- **No hung-process thread dumps:** No hung-process dump capture or viewer is implemented.
- **No HTML report export:** No HTML export feature exists in the profiler or dashboard.
- **Windows only:** All benchmarks, sampling captures, and blocker injections have been verified on Windows 11 only; Linux/macOS behavior is unverified (see [reports/mid-review/README.md](reports/mid-review/README.md)).
- **No per-sample timestamps:** `.folded` stack files aggregate call counts without per-sample timestamps.
- **Real child PID required on Windows:** When running `target_app` inside `.venv`, pass the real Python PID printed by `target_app` rather than the venv launcher wrapper PID.

### Running Tests

> **Note:** Port `8000` must be free before running tests (`tests/test_blocker.py` communicates with `target_app` on `127.0.0.1:8000`).

```powershell
.\.venv\Scripts\python.exe -m pytest -q
cd dashboard; npm test
```

## Project Roadmap

- Week 1: PID attachment engine and target workload simulator.
- Week 2: Async-aware stack walking and flamegraph UI.
- Week 3: Differential profiling and live WebSocket streaming.
- Week 4: Hung-process snapshots, alerts, filtering and HTML reports.

---

**Project:** TachyonPulse  
**Organization:** Infotact Solutions
