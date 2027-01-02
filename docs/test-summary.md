# TachyonPulse — Test Summary

All test counts, durations, skipped counts, and warnings below were recorded from live runs on `2027-01-02` in this repository (`Windows 11 10.0.26300`, `Python 3.15.3`, `Node v22.19.0`, `npm 11.6.1`).

## Summary Table

| Suite | Command | Run | Result | Skipped | Warnings | Reported duration | Wall time |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| Python (main repo) | `.\.venv\Scripts\python.exe -m pytest -q` | Run 1 | **130 passed** | 0 | 1 | `62.41s` | `64.46s` |
| Python (main repo) | `.\.venv\Scripts\python.exe -m pytest -q` | Run 2 | **130 passed** | 0 | 1 | `58.29s` | `59.37s` |
| Dashboard (main repo) | `cd dashboard; npm test` | Run 1 | **10 files, 46 passed** | 0 | 0 | `7.10s` | `10.09s` |
| Dashboard build (main repo) | `cd dashboard; npm run build` | Run 1 | **Passed** | n/a | 0 | `549ms` | `2.50s` |

The 1 Python warning is:

```text
StarletteDeprecationWarning: Using `httpx` with `starlette.testclient` is deprecated; install `httpx2` instead.
```

## Fresh-Clone Verification

Cloned `3533ecd` into `$env:TEMP\tachyonpulse-verify` (fresh Python `3.15.3` `.venv`, fresh `pip install -e ".[dev]"`, fresh `npm install`):

| Suite | Command | Result | Skipped | Warnings | Duration |
| --- | --- | --- | ---: | ---: | --- |
| Python (fresh clone) | `.\.venv\Scripts\python.exe -m pytest -q` | **121 passed** | 9 | 1 | `61.89s` |
| Dashboard (fresh clone) | `cd dashboard; npm test` | **45 passed, 1 failed** (10 files) | 0 | 0 | `4.55s` |
| Dashboard build (fresh clone) | `cd dashboard; npm run build` | **Passed** | n/a | 0 | `464ms` |

- The **9 skipped** Python tests are real-file tests in `tests/test_aggregate.py` (8) and `tests/test_convert.py` (1) guarded by `benchmarks/results/day8-raw.folded`, `day9-raw.jsonl`, and `day11-async.folded`, which are intentionally excluded by `.gitignore`.
- The **1 failed** fresh-clone dashboard test is `src/lib/folded.test.ts` (`expect(rawText.includes("\r")).toBe(false)` on `dashboard/public/samples/day15-aggregated.folded`). Cause: Git for Windows global config sets `core.autocrlf=true`, rewriting LF to CRLF on checkout. Cloning with `git clone -c core.autocrlf=false` preserves LF line endings.
- Fresh-clone pip resolved `fastapi==0.170.10`, `uvicorn==0.58.0`, `starlette==1.11.2`, `anyio==4.17.0` (slightly newer than the main workspace venv) while honoring the exact pin `websockets==17.4`.

## Known Weak Points

1. **Port `8000` contention:** `tests/test_blocker.py` and `tests/test_server.py` launch `target_app` on fixed port `127.0.0.1:8000` and fail fast if port `8000` is already bound by another process. Run `pytest` only when port `8000` is free.
2. **Timing-sensitive integration tests:**
   - `tests/test_blocker.py` uses fixed `time.sleep(0.8)` waits for the `0.5 s` background flush thread and asserts `duration_ms >= 40.0` on `/block`. Under heavy CPU load, flush timing or scheduling jitter can cause flakiness.
   - `tests/test_target_app.py` asserts wall-clock latency windows (for example `45.0 <= elapsed_ms < 5000.0` on `/block` and `95.0 <= elapsed_ms < 5000.0` on `/hang?duration_ms=100`).
   - `tests/test_server.py` waits with `asyncio.wait_for(..., timeout=5.0)` / `8.0` for live WebSocket `hello` and `snapshot` frames from `target_app`.
   - `tests/test_sampler.py` and `tests/test_e2e_sampling.py` attach to live subprocesses with fixed sampling durations and HTTP request threads.
3. **Windows-only verification:** Real attach, `sys.remote_exec` injection, `dump_stack()`, and loopback timing tests have only been executed on Windows 11 (`10.0.26300`). Behavior on Linux/macOS (`ptrace`, permissions, timer resolution) is untested.
4. **Tests guarded by untracked real benchmark files:** `tests/test_aggregate.py`, `tests/test_convert.py`, and `tests/test_diff.py` use `pytest.mark.skipif` when local files under `benchmarks/results/` (`day8-raw.folded`, `day9-raw.jsonl`, `day11-async.folded`) are absent. `.gitignore` intentionally omits those large raw captures, so a fresh clone skips those tests while the populated workspace runs all `130`.
5. **External attach opt-out:** `tests/test_e2e_sampling.py` and `tests/test_sampler.py` skip live attach tests if `TACHYONPULSE_SKIP_REAL_ATTACH=1` is set or `profiling.sampling` is unavailable.
