# Hung-Process Stack Dump (Day 19)

TachyonPulse's streaming server (`python -m profiler.server`) includes a read-only hang detector that polls the target service's health endpoint on a dedicated background thread (off both the sampling and WebSocket threads).

## How It Works

1. The health poller calls `--health-url` (default `http://127.0.0.1:8000/health`) every `--health-interval` seconds (`2.0 s`) with timeout `--health-timeout` (`1.0 s`).
2. After `--health-failures` (`3`) consecutive failures **while the target PID is still alive**, `HealthPollState` triggers **one** dump for the hang episode (`one-shot`).
3. `profiler.dump.capture_hang_dump()` calls Python 3.15 Tachyon's `profiling.sampling.sample.dump_stack()`:
   - `dump_stack(pid, all_threads=True, async_aware=None)` for all OS threads and frames.
   - `dump_stack(pid, all_threads=True, async_aware="all")` for asyncio tasks and coroutine await chains (best-effort).
4. Two files are written to `--dump-dir` (default `reports/dumps/`):
   - `dump-<pid>-<timestamp>.txt` (human-readable)
   - `dump-<pid>-<timestamp>.json` (machine-readable)
5. The server broadcasts `{"type":"hung_dump", ...}` over WebSocket (or `{"type":"hung_dump_error", ...}` on failure).
6. The trigger **re-arms only after a subsequent healthy response** from `--health-url`.

## Real Example Excerpt (captured 2027-01-01 on Python 3.15.3)

Captured during `GET /hang?duration_ms=6000` while `/health` timed out (run with `--health-failures 2` overriding the default of `3` so the 6-second hang triggered within the capture window; `DEFAULT_HEALTH_FAILURES = 3` in `profiler/dump.py`):

```text
TachyonPulse Hung-Process Dump
Timestamp: 2027-01-01T05:49:19.918218+00:00
PID: 14076
Reason: health_timeout
Consecutive health failures: 2
Threads: 2
Async tasks: 4

=== Thread 27568 (interpreter 0, status=0) ===
  -> C:\Users\SUMIT\AppData\Local\Python\pythoncore-3.15-64\Lib\threading.py:370 in Condition.wait
     C:\Users\SUMIT\AppData\Local\Python\pythoncore-3.15-64\Lib\threading.py:665 in Event.wait
     D:\Projects\TachyonPulse-repo\profiler\blocker.py:307 in BlockerDetector._flush_loop
     C:\Users\SUMIT\AppData\Local\Python\pythoncore-3.15-64\Lib\threading.py:1161 in Thread.run
     C:\Users\SUMIT\AppData\Local\Python\pythoncore-3.15-64\Lib\threading.py:1219 in Thread._bootstrap_inner
     C:\Users\SUMIT\AppData\Local\Python\pythoncore-3.15-64\Lib\threading.py:1181 in Thread._bootstrap

=== Thread 26748 (interpreter 0, status=32) ===
  -> D:\Projects\TachyonPulse-repo\target_app\main.py:135 in hang
     D:\Projects\TachyonPulse-repo\.venv\Lib\site-packages\fastapi\routing.py:388 in run_endpoint_function
     D:\Projects\TachyonPulse-repo\.venv\Lib\site-packages\fastapi\routing.py:769 in get_request_handler.<locals>.app
     D:\Projects\TachyonPulse-repo\.venv\Lib\site-packages\fastapi\routing.py:165 in request_response.<locals>.app.<locals>.app
     D:\Projects\TachyonPulse-repo\.venv\Lib\site-packages\starlette\_exception_handler.py:42 in wrap_app_handling_exceptions.<locals>.wrapped_app
     D:\Projects\TachyonPulse-repo\.venv\Lib\site-packages\fastapi\routing.py:179 in request_response.<locals>.app
     D:\Projects\TachyonPulse-repo\.venv\Lib\site-packages\starlette\routing.py:289 in Route.handle
     D:\Projects\TachyonPulse-repo\.venv\Lib\site-packages\fastapi\routing.py:1381 in APIRoute.handle
```

## Safety Notes & Limits

- **Strictly read-only:** Never kills, signals, pauses, or modifies the target process. `dump_stack()` reads target memory externally without needing the event loop to respond (`~16 ms` measured during a blocked event loop).
- **Test route only:** `target_app`'s `GET /hang?duration_ms=N` (`100`–`15000` ms, default `5000`) exists solely for testing hang detection locally.
- **Limits:**
  - Async task attribution (`async_aware="all"`) is best-effort; if it raises, the thread dump is still saved with an `async_error` note.
  - On Windows inside a venv, always pass the real child Python PID printed by `target_app`, not the launcher wrapper PID.
