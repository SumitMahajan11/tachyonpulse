# TachyonPulse — Requirements Map

Updated on Day 20 (`main`, based on commit `3533ecd` plus Day 20 packaging). An item is marked **Done** only when backed by committed implementation code and passing tests; **Partial** when part of the required scope is implemented and part is missing; **Open** when not started or pending external input.

## Four required modules

| Module | Required behaviour | Status | Evidence (code + tests) |
|---|---|---|---|
| A — External Sampler Engine | Attach to live PID; capture OS thread stacks and asyncio task info; no target pause; CLI with PID and options; async-aware reconstruction | **Done** | `profiler/sampler.py`, `profiler/cli.py`, `profiler/probe.py`, `profiler/schema.py`, `profiler/convert.py`, `tests/test_sampler.py`, `tests/test_cli.py`, `tests/test_e2e_sampling.py`, `tests/test_probe.py`, `tests/test_schema.py`, `tests/test_convert.py`, `docs/async-aware.md`, `docs/e2e-verification.md` |
| B — Event-Loop Blocker Detector | `sys.monitoring`; configurable threshold (20 ms example); report coroutine and duration; detect hidden 50 ms `time.sleep()` without target code changes | **Done** | `profiler/blocker.py`, `profiler/blocker_inject.py`, `tests/test_blocker.py`, `docs/blocker-detection.md`, `reports/mid-review/blocker-evidence.md`, `benchmarks/results/mid-review-blockers-20ms.jsonl` |
| C — Differential Flamegraph Compiler | Aggregate samples; folded-stack output; compare two snapshots; identify CPU regressions/improvements; Python and Rust; documented I/O format | **Partial** (Python aggregation and snapshot diff done; Rust compiler not implemented) | `profiler/aggregate.py`, `profiler/diff.py`, `profiler/convert.py`, `tests/test_aggregate.py`, `tests/test_diff.py`, `tests/test_convert.py`, `docs/aggregation.md`, `docs/snapshot-diff.md` |
| D — Live APM Dashboard | React; D3 flamegraph; static folded profiles; WebSocket stream; search; compare/top-functions views; live blocker alerts; hung-process dumps; HTML export | **Done** (all core UI, live streaming, live blocker alerts, one-shot hang dump, and HTML report export implemented; Linux/macOS and auth remain out of scope per `docs/known-limitations.md`) | `profiler/server.py`, `profiler/stream.py`, `profiler/dump.py`, `scripts/build_report.py`, `tests/test_server.py`, `tests/test_stream.py`, `tests/test_hang_dump.py`, `dashboard/src/App.tsx`, `dashboard/src/components/Flamegraph.tsx`, `dashboard/src/components/BlockersPanel.tsx`, `dashboard/src/components/ComparePanel.tsx`, `dashboard/src/components/TopFunctionsPanel.tsx`, `dashboard/src/components/LivePanel.tsx`, `dashboard/src/components/AlertsPanel.tsx`, `dashboard/src/lib/stream.ts`, `dashboard/src/lib/alerts.test.ts`, `dashboard/src/lib/stream.test.ts`, `dashboard/src/lib/diff.test.ts`, `dashboard/src/lib/folded.test.ts`, `dashboard/src/lib/blockers.test.ts`, `dashboard/src/components/Flamegraph.test.tsx`, `dashboard/src/components/BlockersPanel.test.tsx`, `dashboard/src/App.test.tsx`, `docs/stream-protocol.md`, `docs/hang-dump.md`, `reports/final/tachyonpulse-review-report.html` |

## Supporting work

| Area | Requirement | Status | Evidence (code + tests) |
|---|---|---|---|
| Target workload | FastAPI + asyncio app with health endpoint, CPU/memory routes, 50 ms blocking route, `/chain`, and test-only `/hang`; separate from profiler | **Done** | `target_app/main.py`, `target_app/run.py`, `tests/test_target_app.py` |
| Project scaffold | Folders, `.gitignore`, `pyproject.toml`, setup notes | **Done** | `pyproject.toml`, `.gitignore`, `README.md`, `docs/setup.md` |
| Runtime compatibility & probe | Python 3.15 & live PID attach verification, Tachyon profiler capability probe | **Done** | `profiler/probe.py`, `tests/test_probe.py`, `docs/compatibility-audit.md`, `docs/tachyon-capability.md` |
| Sample format | Documented schema (`v1.1`) with save/load; synthetic fixtures for unit tests only | **Done** | `profiler/schema.py`, `tests/test_schema.py`, `docs/sample-schema.md` |
| Mid-review evidence | Attached vs detached overhead benchmark, blocker detection proof, flamegraph, screenshots | **Done** | `scripts/benchmark_overhead.py`, `scripts/blocker_evidence.py`, `tests/test_benchmark_helpers.py`, `reports/mid-review/README.md`, `reports/mid-review/overhead.md`, `reports/mid-review/blocker-evidence.md`, `reports/mid-review/dry-run.md`, `reports/mid-review/screenshots/`, `reports/mid-review/screenshots-v2/` |
| Final packaging & report | Updated README, demo workflow, test summary, known limitations, self-contained HTML report, Alerts screenshot | **Done** | `README.md`, `docs/demo-workflow.md`, `docs/test-summary.md`, `docs/known-limitations.md`, `scripts/build_report.py`, `reports/final/tachyonpulse-review-report.html`, `reports/final/screenshots/alerts-tab.png` |
| Mentor review feedback | Recorded feedback from live review/demo | **Open** | `docs/review-feedback.md` is still the empty template |
| Rust differential compiler | Optional Rust port of aggregation/diff | **Open** | No Rust code or `Cargo.toml` in repository |
| Cross-platform verification | Linux/macOS live PID attach, `sys.remote_exec`, and benchmarks | **Open** | Verified on Windows 11 only (`docs/known-limitations.md`) |

## Open items

- **Mentor feedback pending:** `docs/review-feedback.md` has not yet been populated with real review feedback.
- **Larger benchmark repetition:** Re-run overhead benchmarks with more repetitions (e.g., 20+ alternating pairs) and controlled CPU affinity, especially for the `/cpu` `+8.27%` blocker-detector result and sub-millisecond `/health` noise floor.
- **Linux/macOS untested:** `profiling.sampling`, `sys.remote_exec`, `dump_stack()`, and loopback timing behavior have not been verified on Linux or macOS.
- **Rust compiler not implemented:** Module C remains Python-only.

## Known limitations

Maintained as a single source list in [docs/known-limitations.md](known-limitations.md).

## Testing note

- **Port `8000` must be free** before running `pytest` (`tests/test_blocker.py` and `tests/test_server.py` launch `target_app` on `127.0.0.1:8000`).

## Acceptance constraints

- Target app and profiler stay separate; no profiler hooks inserted into target source.
- No silent substitution of Tachyon, `sys.monitoring`, or the required Python version.
- No claimed performance numbers without measured data.
