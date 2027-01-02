# TachyonPulse WebSocket Stream Protocol (v1)

This document defines the JSON text-frame protocol exposed by `python -m profiler.server`.

## Endpoint & Security

- **Bind address:** `127.0.0.1` only (never `0.0.0.0`).
- **Default URL:** `ws://127.0.0.1:8765/ws`
- **Health endpoint:** `GET http://127.0.0.1:8765/health`
- **Origin check:** Only the following `Origin` headers are accepted:
  - `http://127.0.0.1:5173` (Vite dev)
  - `http://localhost:5173` (Vite dev)
  - `http://127.0.0.1:4173` (Vite preview)
  - No `Origin` header (local CLI/test clients)
  - Any other `Origin` is rejected with WebSocket close code `1008`.

## Message Types (JSON Text Frames)

Every message is a UTF-8 JSON object with a string `"type"` field.

### 1. `hello` (always sent first)

The server **never** sends any frame before `hello`.

```json
{
  "type": "hello",
  "protocol": 1,
  "pid": 12345,
  "rate_hz": 100,
  "interval_s": 1.0,
  "async_aware": false
}
```

### 2. `snapshot` (periodic, every `interval_s`)

Contains **cumulative** folded stack counts since sampling started. Default `--interval` is `2.0` seconds (configurable between `0.5` and `10.0` seconds). If a client connects after snapshots have already been produced, the latest cached snapshot is sent immediately after `hello`.

```json
{
  "type": "snapshot",
  "seq": 1,
  "ts": "2026-12-27T07:20:00.123456+00:00",
  "total_samples": 100,
  "samples_since_last": 100,
  "stacks": [
    ["tid:1234;main.py:cpu:75;main.py:_cpu_burn:43", 60],
    ["tid:1234;main.py:block:90", 40]
  ]
}
```

- Stack string format matches `.folded` files: `tid:<thread_id>;<file>:<func>:<line>;...` (with `<task>:Task-N:0` tokens when `async_aware` is `true`).
- `stacks` are sorted deterministically by `(-count, stack_str)` (highest count first, ascending Unicode code-point tie-break — matching `profiler/aggregate.py`'s `--top` ordering).
- When the number of distinct stacks exceeds `--max-stacks`, only the top `--max-stacks` entries are included and two additional fields are set:
  - `"truncated": true`
  - `"dropped_samples": <integer count of omitted samples>`
- The server protocol does **not** use `_omitted_stacks` or any underscore-prefixed JSON keys (verified across `profiler/server.py` and all committed `.json`/`.jsonl` fixtures).

### 3. `ping` (heartbeat every 10 s)

```json
{
  "type": "ping"
}
```

### 4. `ended` (terminal stream state)

Sent when the target process exits, the server stops, or sampling encounters a fatal error. After `target_exited`, the server remains running and continues serving the last snapshot (followed immediately by `ended`) until stopped with Ctrl+C.

```json
{
  "type": "ended",
  "reason": "target_exited",
  "message": "Target process PID 12345 has exited."
}
```

Valid `"reason"` values:
- `"target_exited"`
- `"server_stopped"`
- `"error"`

### 5. `blocker` (additive, Day 19)

Sent when `profiler.server` is started with `--detect-blockers` and the injected `BlockerDetector` records a new event in its JSONL log. Rate-limited to **at most 20 blocker alerts per second per client**.

```json
{
  "type": "blocker",
  "ts": "2027-01-01T05:49:17.648021+00:00",
  "duration_ms": 61.824,
  "callback": "block",
  "source_file": "D:\\Projects\\TachyonPulse-repo\\target_app\\main.py",
  "source_line": 93,
  "thread_id": 26748
}
```

### 6. `hung_dump` (additive, Day 19)

Sent once per hang episode when `--health-url` fails `--health-failures` consecutive times (default: `3`, with per-request `--health-timeout`) while the target PID is still alive. Re-arms only after a subsequent healthy response.

> **Fixture note:** The example below and `dashboard/public/samples/day19-alerts-sample.jsonl` show `"consecutive_failures": 2` because that real capture overrode the default by passing `--health-failures 2` so `GET /hang?duration_ms=6000` triggered a dump within the capture window (the server default remains `3`, see `DEFAULT_HEALTH_FAILURES = 3` in `profiler/dump.py`).

```json
{
  "type": "hung_dump",
  "ts": "2027-01-01T05:49:19.918218+00:00",
  "pid": 14076,
  "path": "reports/dumps/dump-14076-20270101T054919_918218Z.txt",
  "threads": 2,
  "tasks": 4,
  "reason": "health_timeout",
  "consecutive_failures": 2
}
```

### 7. `hung_dump_error` (additive, Day 19)

Sent if the one-shot hang dump fails (does not retry in a loop during the same hang episode).

```json
{
  "type": "hung_dump_error",
  "message": "Failed to capture hang dump for PID 14076: ..."
}
```

## Server CLI Options (Day 19 additions)

- `--detect-blockers`: Inject `profiler.blocker.BlockerDetector` into the target PID via `sys.remote_exec` and tail its JSONL output under `benchmarks/results/`.
- `--block-threshold-ms`: Event-loop blocking threshold in milliseconds (default: `20.0`).
- `--health-url`: Health check URL to poll for hang detection (default: `http://127.0.0.1:8000/health`).
- `--health-interval`: Seconds between health probes (default: `2.0`).
- `--health-timeout`: Per-probe HTTP timeout in seconds (default: `1.0`).
- `--health-failures`: Consecutive failed probes required before triggering a dump (default: `3`).
- `--dump-dir`: Directory where `.txt` and `.json` dump files are written (default: `reports/dumps`).

## Backpressure & Client Isolation

Each connected client has a bounded outbound queue (`DEFAULT_CLIENT_QUEUE_SIZE = 32` in `profiler/server.py`). If a client cannot drain messages fast enough, it is dropped and closed with code `1008` (`slow client: outbound queue full`) so it never blocks sampling or other clients.
