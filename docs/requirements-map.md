# TachyonPulse — Requirements Map (Day 1, 11 Dec 2026)

Source: TachyonPulse Build Plan (uploaded file). Status values: **Not started** (no code), **Planned** (in the schedule, no work yet). Nothing is marked done.

## Four required modules

| Module | Required behaviour (from plan) | Schedule day(s) | Status |
|---|---|---|---|
| A — External Sampler Engine | Attach to live PID; capture OS thread stacks and asyncio task info; no target pause; CLI with PID and options; async-aware reconstruction (Week 2) | Days 6–8, 10, 11 | Not started |
| B — Event-Loop Blocker Detector | `sys.monitoring`; configurable threshold (20 ms example); report coroutine and duration; detect hidden 50 ms `time.sleep()` without target code changes | Days 12, 19 | Not started |
| C — Differential Flamegraph Compiler | Aggregate samples; folded-stack output; compare two snapshots; identify CPU regressions/improvements; Python and Rust; documented I/O format | Days 15, 16 | Not started |
| D — Live APM Dashboard | React; D3 flamegraph; static folded profiles; WebSocket stream; 2-second refresh; search; blocker alerts; hung-process dumps; HTML export | Days 13, 17–20 | Not started |

## Supporting work

| Area | Requirement | Schedule day(s) | Status |
|---|---|---|---|
| Target workload | FastAPI + asyncio app with health endpoint, CPU/memory routes, 50 ms blocking route; separate from profiler | Days 3–5 | Not started |
| Project scaffold | Folders, `.gitignore`, `pyproject.toml`, setup notes | Day 2 | Not started |
| Sample format | Documented schema with save/load; synthetic fixtures for unit tests only | Day 9 | Not started |
| Mid-review evidence | Attached vs detached overhead benchmark, blocker detection proof, flamegraph, screenshots | Day 14; due 27–30 Dec | Not started |
| Final evidence | README, test summary, benchmark data, limitations, HTML report | Day 20 | Not started |

## Acceptance constraints from the plan

- Target app and profiler stay separate; no profiler hooks inserted into target source.
- No silent substitution of Tachyon, `sys.monitoring`, or the required Python version.
- No claimed performance numbers without measured data.
- One genuine commit per calendar day; no empty commits, no backdating.

## Commit schedule note

Day 1 commit message from the plan: `docs: map TachyonPulse requirements and runtime compatibility`. Git state is not visible from this session, so the commit has not been made. It should be made on the Windows machine after reviewing `git status`.
