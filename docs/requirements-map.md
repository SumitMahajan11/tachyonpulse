# TachyonPulse — Requirements Map

Updated to match committed code and passing tests on `main` (`be918c2`). An item is marked **Done** only when backed by both an implementation file and a test file.

## Four required modules

| Module | Required behaviour | Status | Evidence (code + tests) |
|---|---|---|---|
| A — External Sampler Engine | Attach to live PID; capture OS thread stacks and asyncio task info; no target pause; CLI with PID and options; async-aware reconstruction | **Done** | `profiler/sampler.py`, `profiler/cli.py`, `tests/test_sampler.py`, `tests/test_cli.py`, `tests/test_e2e_sampling.py`, `docs/async-aware.md`, `docs/e2e-verification.md` |
| B — Event-Loop Blocker Detector | `sys.monitoring`; configurable threshold (20 ms example); report coroutine and duration; detect hidden 50 ms `time.sleep()` without target code changes | **Done** | `profiler/blocker.py`, `profiler/blocker_inject.py`, `tests/test_blocker.py`, `docs/blocker-detection.md`, `reports/mid-review/blocker-evidence.md` |
| C — Differential Flamegraph Compiler | Aggregate samples; folded-stack output; compare two snapshots; identify CPU regressions/improvements; Python and Rust; documented I/O format | **Partial** (Python aggregation and snapshot diff done; Rust compiler missing) | `profiler/aggregate.py`, `profiler/diff.py`, `profiler/convert.py`, `tests/test_aggregate.py`, `tests/test_diff.py`, `tests/test_convert.py`, `docs/aggregation.md`, `docs/snapshot-diff.md` |
| D — Live APM Dashboard | React; D3 flamegraph; static folded profiles; WebSocket stream; search; compare/top-functions views; blocker alerts; hung-process dumps; HTML export | **Partial** (flamegraph, search, compare, top-functions, JSONL blocker timeline, and live WebSocket stack streaming done; live blocker alerts over WebSocket, hung-process thread dumps, and HTML report export missing) | `profiler/server.py`, `profiler/stream.py`, `tests/test_server.py`, `tests/test_stream.py`, `dashboard/src/App.tsx`, `dashboard/src/components/Flamegraph.tsx`, `dashboard/src/components/BlockersPanel.tsx`, `dashboard/src/components/ComparePanel.tsx`, `dashboard/src/components/TopFunctionsPanel.tsx`, `dashboard/src/components/LivePanel.tsx`, `dashboard/src/lib/stream.ts`, `dashboard/src/App.test.tsx`, `dashboard/src/components/Flamegraph.test.tsx`, `dashboard/src/components/BlockersPanel.test.tsx`, `dashboard/src/lib/stream.test.ts`, `dashboard/src/lib/diff.test.ts`, `dashboard/src/lib/folded.test.ts`, `dashboard/src/lib/blockers.test.ts`, `docs/stream-protocol.md` |

## Supporting work

| Area | Requirement | Status | Evidence (code + tests) |
|---|---|---|---|
| Target workload | FastAPI + asyncio app with health endpoint, CPU/memory routes, 50 ms blocking route; separate from profiler | **Done** | `target_app/main.py`, `target_app/run.py`, `tests/test_target_app.py` |
| Project scaffold | Folders, `.gitignore`, `pyproject.toml`, setup notes | **Done** | `pyproject.toml`, `.gitignore`, `docs/setup.md` |
| Runtime compatibility & probe | Python 3.15 & live PID attach verification, Tachyon profiler capability probe | **Done** | `profiler/probe.py`, `tests/test_probe.py`, `docs/compatibility-audit.md`, `docs/tachyon-capability.md` |
| Sample format | Documented schema with save/load; synthetic fixtures for unit tests only | **Done** | `profiler/schema.py`, `tests/test_schema.py`, `docs/sample-schema.md` |
| Mid-review evidence | Attached vs detached overhead benchmark, blocker detection proof, flamegraph, screenshots | **Done** | `scripts/benchmark_overhead.py`, `tests/test_benchmark_helpers.py`, `reports/mid-review/README.md`, `reports/mid-review/overhead.md`, `reports/mid-review/blocker-evidence.md`, `reports/mid-review/screenshots/`, `reports/mid-review/screenshots-v2/` |
| Final evidence | Updated README, test summary, benchmark data, limitations, HTML report | **Missing** | No HTML report export exists in `reports/` or `dashboard/` |

## Known limitations

- **No Rust compiler:** Aggregation and snapshot diff are implemented in Python only (`profiler/aggregate.py`, `profiler/diff.py`); there is no Rust implementation or `Cargo.toml`.
- **No live blocker alerts over WebSocket:** Blocker events are uploaded as JSONL files in the dashboard (`dashboard/src/components/BlockersPanel.tsx`); `profiler/server.py` streams cumulative stack snapshots only.
- **No hung-process thread dumps:** No hung-process thread dump capture or viewer is implemented.
- **No HTML report export:** No HTML report export is implemented in the profiler or dashboard.
- **Windows only:** All benchmarks, sampling captures, and blocker injections were executed on Windows 11; Linux/macOS behavior is unverified (`reports/mid-review/README.md`).
- **No per-sample timestamps:** `.folded` stack files aggregate call counts without per-sample timestamps.
- **Real child PID requirement on Windows:** Passing the `.venv` launcher wrapper PID fails `sys.remote_exec`; pass the real Python PID printed by `target_app`.

## Testing note

- **Port `8000` must be free** before running tests (`tests/test_blocker.py` communicates with `target_app` on `127.0.0.1:8000`).

## Acceptance constraints

- Target app and profiler stay separate; no profiler hooks inserted into target source.
- No silent substitution of Tachyon, `sys.monitoring`, or the required Python version.
- No claimed performance numbers without measured data.
