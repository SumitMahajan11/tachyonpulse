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

## Backpressure & Client Isolation

Each connected client has a bounded outbound queue (`maxsize=8`). If a client cannot drain messages fast enough, it is dropped and closed with code `1008` (`slow client: outbound queue full`) so it never blocks sampling or other clients.
