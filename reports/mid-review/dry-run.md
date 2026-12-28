# TachyonPulse — Mid-Review Demo Dry-Run (2026-12-28)

Executed against `main` (`561915d`) on Windows 11 with `.venv` (`Python 3.15.3`), following [docs/mid-review-demo.md](../../docs/mid-review-demo.md).

## Pre-flight port check — **PASS**

```text
PORT_8000: 
PORT_8765: 
```
Both ports `8000` and `8765` were free before starting. No existing process was killed.

## Step 1 — Start `target_app` and verify `/health` — **PASS**

Command:
```powershell
Set-Location "D:\Projects\TachyonPulse-repo"; .\.venv\Scripts\python.exe -m target_app.run
Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" | ConvertTo-Json -Compress
```

Literal output:
```text
Starting target_app (PID: 17488)
INFO:     Started server process [17488]
INFO:     Waiting for application startup.
INFO:     Application startup complete.
INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)
```
```json
{"status":"ok"}
```

## Step 2 — Attach event-loop blocker detector — **PASS**

Literal output (using real child PID `17488`):
```text
Injected event-loop blocker detector into PID 17488 (threshold=20.0ms) -> C:\Users\SUMIT\AppData\Local\Temp\tp_demo\blockers.jsonl
```

## Step 3 — Trigger `/cpu` and `/block` — **PASS**

Literal output:
```json
{"iterations":200000,"checksum":304002,"elapsed_ms":18.73}
{"blocked_ms":50.0,"elapsed_ms":50.61}
{"blocked_ms":50.0,"elapsed_ms":50.29}
{"blocked_ms":50.0,"elapsed_ms":50.21}
```

## Step 4 — Attach async-aware sampler while triggering `/cpu` — **PASS**

Literal output:
```text
Captured 300 samples in 3.00 seconds
Sample rate: 99.98 samples/sec
Error rate: 0.00
Collapsed stack output written to C:\Users\SUMIT\AppData\Local\Temp\tp_demo\demo.folded
Saved raw samples for PID 17488 (duration=3.0s, rate=100Hz, interval_usec=10000, async_aware=True) to C:\Users\SUMIT\AppData\Local\Temp\tp_demo\demo.folded (931 bytes)
--- FOLDED PREVIEW ---
tid:7500;<task>:Task-2:0;on.py:LifespanOn.main:86;proxy_headers.py:ProxyHeadersMiddleware.__call__:30;applications.py:FastAPI.__call__:1209;_runtime.py:lifespan:252;applications.py:Starlette.__call__:96;errors.py:ServerErrorMiddleware.__call__:151;_asgi.py:ExceptionTelemetryMiddleware.__call__:164;_body_limit.py:AppBodyLimitMiddleware.__call__:80;exceptions.py:ExceptionMiddleware.__call__:49;asyncexitstack.py:AsyncExitStackMiddleware.__call__:18;routing.py:Router.__call__:683;routing.py:APIRouter.app:2952;routing.py:Router.lifespan:668;_runtime.py:lifespan.<locals>.wrapped_receive:228;on.py:LifespanOn.receive:137;queues.py:Queue.get:186 300
tid:7500;<task>:Task-5:0;windows_events.py:IocpProactor.accept.<locals>.accept_coro:567 300
tid:7500;<task>:Task-1:0;server.py:Server.serve:90;server.py:Server._serve:107;server.py:Server.main_loop:248;tasks.py:sleep:732 299
```

## Step 5 — Show blocker events — **PASS**

Literal output:
```json
{"duration_ms":51.956,"callback":"block","source_file":"D:\\Projects\\TachyonPulse-repo\\target_app\\main.py","source_line":90,"timestamp":"2026-12-28T16:57:43.584207+00:00","thread_id":7500,"unwound":false}
{"duration_ms":51.636,"callback":"block","source_file":"D:\\Projects\\TachyonPulse-repo\\target_app\\main.py","source_line":90,"timestamp":"2026-12-28T16:57:43.637962+00:00","thread_id":7500,"unwound":false}
{"duration_ms":51.535,"callback":"block","source_file":"D:\\Projects\\TachyonPulse-repo\\target_app\\main.py","source_line":90,"timestamp":"2026-12-28T16:57:43.691553+00:00","thread_id":7500,"unwound":false}
```
Note: `/cpu` took `18.73 ms` (< `20.0 ms` threshold), so only the three `/block` events were recorded. `docs/mid-review-demo.md` has been clarified accordingly.

## Step 6 — Dashboard build check (`npm run build`) — **PASS**

Literal output (summary; full bundle output confirmed clean build):
```text
> tachyonpulse-dashboard@0.1.0 build
> tsc --noEmit && vite build

vite v8.4.5 building client environment for production...
transforming...
✓ 39 modules transformed.
dist/index.html                                                     0.75 kB │ gzip:  0.44 kB
dist/assets/index-DY2TBXy3.css                                     83.72 kB │ gzip: 32.34 kB
dist/assets/index-CEg4PGTr.js                                     288.57 kB │ gzip: 87.89 kB

✓ built in 640ms
```

## Live mode — WebSocket stream (`profiler.server`) — **PASS**

Command:
```powershell
.\.venv\Scripts\python.exe -m profiler.server 17488 --port 8765 --interval 1.0 --rate 100
```

Literal output:
```text
Starting TachyonPulse stream server on ws://127.0.0.1:8765/ws for PID 17488 (rate=100Hz, interval=1.0s, async_aware=False, max_stacks=500)
=== LIVE HEALTH ===
{"status":"ok","state":"live","pid":17488,"clients":0,"seq":10,"total_samples":2196}
=== LIVE WS TEST ===
HELLO: {"type": "hello", "protocol": 1, "pid": 17488, "rate_hz": 100, "interval_s": 1.0, "async_aware": false}
SNAPSHOT: {"type": "snapshot", "seq": 11, "total_samples": 2214, "samples_since_last": 200, "stack_count": 2}
```

## Cleanup — **PASS**

Stopped both processes started by this dry-run (`profiler.server` and `target_app` PID `17488`) and removed `$env:TEMP\tp_demo`:
```text
CLEANUP_DONE
```

## Doc fixes applied to `docs/mid-review-demo.md`

- Step 5: noted that the `cpu` blocker event only appears when `/cpu` exceeds the `20.0 ms` threshold (on fast runs, only the three `block` events appear).
- Cleanup: noted replacing `<PID>` with the printed PID (instead of hardcoded `6152`) and stopping `profiler.server` (Ctrl+C) when running Live mode.
