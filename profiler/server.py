"""WebSocket streaming server for live TachyonPulse profiling snapshots.

Runnable as:
    python -m profiler.server <pid> [--port 8765] [--interval 1.0] [--rate 100]
        [--async-aware] [--max-stacks 500]

Binds exclusively to ``127.0.0.1``. Validates the target PID using the
existing helpers in ``profiler.cli``.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import math
from pathlib import Path
import socket
import sys
import threading
import time
from typing import Any, Callable, Sequence
import urllib.request

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
import uvicorn

from profiler.blocker import DEFAULT_THRESHOLD_MS
from profiler.blocker_inject import write_inject_script
from profiler.cli import (
    DEFAULT_RATE_HZ,
    is_process_running,
    parse_pid,
    parse_rate,
    parse_threshold_ms,
    validate_target_pid,
)
from profiler.dump import (
    DEFAULT_DUMP_DIR,
    DEFAULT_HEALTH_FAILURES,
    DEFAULT_HEALTH_INTERVAL_S,
    DEFAULT_HEALTH_TIMEOUT_S,
    DEFAULT_HEALTH_URL,
    HealthPollState,
    capture_hang_dump,
)
from profiler.sampler import rate_hz_to_interval_usec
from profiler.stream import CollectorSnapshot, StreamCollector

logger = logging.getLogger("profiler.server")

PROTOCOL_VERSION = 1
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
DEFAULT_INTERVAL_S = 2.0
MIN_INTERVAL_S = 0.5
MAX_INTERVAL_S = 10.0
DEFAULT_MAX_STACKS = 500
DEFAULT_HEARTBEAT_S = 10.0
DEFAULT_CLIENT_QUEUE_SIZE = 32
MAX_BLOCKER_ALERTS_PER_SEC = 20

ALLOWED_ORIGINS = frozenset(
    {
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:4173",
    }
)


def is_origin_allowed(origin: str | None) -> bool:
    """Return True if the WebSocket Origin header is permitted.

    Accepts Vite dev/preview loopback origins and clients that omit Origin
    (e.g., CLI/test clients).
    """
    if origin is None or origin == "":
        return True
    return origin in ALLOWED_ORIGINS


def check_port_free(host: str, port: int) -> None:
    """Fail fast with a clear error if ``host:port`` is already in use."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.25)
        if sock.connect_ex((host, port)) == 0:
            raise RuntimeError(
                f"Port {port} on {host} is already in use. "
                "Stop the existing process or pass a different --port."
            )
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as bind_sock:
        bind_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0)
        try:
            bind_sock.bind((host, port))
        except OSError as exc:
            raise RuntimeError(
                f"Port {port} on {host} is already in use or cannot be bound: {exc}"
            ) from exc


def format_attach_error_with_hint(pid: int, exc: BaseException) -> str:
    """Format sampler attach errors, reusing the Windows venv wrapper hint."""
    msg = str(exc) or type(exc).__name__
    if "PyRuntime" in msg:
        return (
            f"failed to attach to PID {pid}: {msg}. "
            "On Windows inside a venv, pass the actual Python child PID printed by "
            "target_app rather than the venv launcher wrapper PID."
        )
    return f"failed to attach to PID {pid}: {msg}"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def build_hello_message(
    *,
    pid: int,
    rate_hz: int,
    interval_s: float,
    async_aware: bool,
) -> dict[str, Any]:
    return {
        "type": "hello",
        "protocol": PROTOCOL_VERSION,
        "pid": pid,
        "rate_hz": rate_hz,
        "interval_s": interval_s,
        "async_aware": async_aware,
    }


def build_snapshot_message(
    snapshot: CollectorSnapshot,
    *,
    seq: int,
    prev_total: int,
    ts: str | None = None,
) -> dict[str, Any]:
    msg: dict[str, Any] = {
        "type": "snapshot",
        "seq": seq,
        "ts": ts if ts is not None else utc_now_iso(),
        "total_samples": snapshot.total_samples,
        "samples_since_last": max(0, snapshot.total_samples - prev_total),
        "stacks": snapshot.stacks,
    }
    if snapshot.truncated:
        msg["truncated"] = True
        msg["dropped_samples"] = snapshot.dropped_samples
    return msg


def build_ended_message(reason: str, message: str) -> dict[str, Any]:
    return {
        "type": "ended",
        "reason": reason,
        "message": message,
    }


def build_ping_message() -> dict[str, Any]:
    return {"type": "ping"}


def build_blocker_message(event: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "blocker",
        "ts": event.get("timestamp") or utc_now_iso(),
        "duration_ms": float(event.get("duration_ms", 0.0)),
        "callback": str(event.get("callback", "")),
        "source_file": event.get("source_file"),
        "source_line": event.get("source_line"),
        "thread_id": event.get("thread_id"),
    }


def build_hung_dump_message(
    *,
    ts: str,
    pid: int,
    path: str,
    threads: int,
    tasks: int,
    reason: str,
    consecutive_failures: int,
) -> dict[str, Any]:
    return {
        "type": "hung_dump",
        "ts": ts,
        "pid": pid,
        "path": path,
        "threads": threads,
        "tasks": tasks,
        "reason": reason,
        "consecutive_failures": consecutive_failures,
    }


def build_hung_dump_error_message(message: str) -> dict[str, Any]:
    return {
        "type": "hung_dump_error",
        "message": message,
    }


class _ClientSlot:
    """Bounded per-client outbound queue + blocker rate limiter."""

    def __init__(self, websocket: WebSocket, maxsize: int) -> None:
        self.websocket = websocket
        self.queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=maxsize)
        self.dropped = False
        self.blocker_sent_times: deque[float] = deque()

    def allow_blocker_alert(self, now_monotonic: float) -> bool:
        cutoff = now_monotonic - 1.0
        while self.blocker_sent_times and self.blocker_sent_times[0] <= cutoff:
            self.blocker_sent_times.popleft()
        if len(self.blocker_sent_times) >= MAX_BLOCKER_ALERTS_PER_SEC:
            return False
        self.blocker_sent_times.append(now_monotonic)
        return True


@dataclass
class StreamConfig:
    pid: int
    port: int = DEFAULT_PORT
    interval_s: float = DEFAULT_INTERVAL_S
    rate_hz: int = DEFAULT_RATE_HZ
    async_aware: bool = False
    async_mode: str = "all"
    max_stacks: int = DEFAULT_MAX_STACKS
    heartbeat_s: float = DEFAULT_HEARTBEAT_S
    client_queue_size: int = DEFAULT_CLIENT_QUEUE_SIZE
    detect_blockers: bool = False
    block_threshold_ms: float = DEFAULT_THRESHOLD_MS
    blocker_output: Path | None = None
    health_url: str | None = DEFAULT_HEALTH_URL
    health_interval_s: float = DEFAULT_HEALTH_INTERVAL_S
    health_timeout_s: float = DEFAULT_HEALTH_TIMEOUT_S
    health_failures: int = DEFAULT_HEALTH_FAILURES
    dump_dir: Path = DEFAULT_DUMP_DIR


class StreamHub:
    """Coordinates background sampling, snapshot broadcasting, and clients."""

    def __init__(
        self,
        config: StreamConfig,
        *,
        collector: StreamCollector | None = None,
        sample_runner: Callable[[StreamCollector, threading.Event], None] | None = None,
        process_alive_fn: Callable[[int], bool] | None = None,
        auto_start: bool = True,
    ) -> None:
        self.config = config
        self.collector = collector if collector is not None else StreamCollector()
        self._sample_runner = sample_runner
        self._process_alive = process_alive_fn if process_alive_fn is not None else is_process_running
        self._auto_start = auto_start

        self._clients: set[_ClientSlot] = set()
        self._stop_event = threading.Event()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._sampler_thread: threading.Thread | None = None
        self._blocker_tail_thread: threading.Thread | None = None
        self._health_thread: threading.Thread | None = None
        self._broadcast_task: asyncio.Task[None] | None = None
        self._heartbeat_task: asyncio.Task[None] | None = None
        self._blocker_log_path: Path | None = None
        self._health_state = HealthPollState(required_failures=max(1, config.health_failures))

        self._seq: int = 0
        self._last_total: int = 0
        self._last_snapshot_json: str | None = None
        self._ended_message: dict[str, Any] | None = None
        self._sampler_error: str | None = None
        self._started = False

    @property
    def state(self) -> str:
        if self._ended_message is not None:
            return "ended"
        if self._started:
            return "live"
        return "starting"

    @property
    def client_count(self) -> int:
        return len(self._clients)

    @property
    def ended_message(self) -> dict[str, Any] | None:
        return self._ended_message

    @property
    def last_seq(self) -> int:
        return self._seq

    def _default_sample_runner(
        self, collector: StreamCollector, stop_event: threading.Event
    ) -> None:
        from profiling.sampling.sample import SampleProfiler

        interval_usec = rate_hz_to_interval_usec(self.config.rate_hz)
        profiler_async_arg: str | bool = (
            self.config.async_mode if self.config.async_aware else False
        )
        try:
            profiler = SampleProfiler(
                self.config.pid,
                interval_usec,
                True,  # all_threads
                blocking=False,
            )
            # Sample in short chunks so shutdown stops promptly without blocking
            # Ctrl+C for an hour.
            while not stop_event.is_set():
                if not self._process_alive(self.config.pid):
                    break
                profiler.sample(
                    collector,
                    duration_sec=1.0,
                    async_aware=profiler_async_arg,
                )
        except (Exception, SystemExit) as exc:
            if not stop_event.is_set() and self._process_alive(self.config.pid):
                self._sampler_error = format_attach_error_with_hint(self.config.pid, exc)
                logger.error("Sampling error for PID %s: %s", self.config.pid, self._sampler_error)

    async def start(self) -> None:
        if self._started:
            return
        self._started = True
        self._stop_event.clear()
        self._loop = asyncio.get_running_loop()

        if self._auto_start:
            runner = self._sample_runner or self._default_sample_runner
            self._sampler_thread = threading.Thread(
                target=runner,
                args=(self.collector, self._stop_event),
                name=f"tachyon-sampler-{self.config.pid}",
                daemon=True,
            )
            self._sampler_thread.start()

            if self.config.detect_blockers:
                self._start_blocker_monitor()

            if self.config.health_url:
                self._health_thread = threading.Thread(
                    target=self._health_poll_loop,
                    name=f"tachyon-health-{self.config.pid}",
                    daemon=True,
                )
                self._health_thread.start()

        self._broadcast_task = asyncio.create_task(self._broadcast_loop())
        self._heartbeat_task = asyncio.create_task(self._heartbeat_loop())

    def _start_blocker_monitor(self) -> None:
        """Inject BlockerDetector via sys.remote_exec and tail its JSONL output."""
        if not hasattr(sys, "remote_exec"):
            logger.warning("sys.remote_exec unavailable; skipping --detect-blockers")
            return

        repo_root = Path(__file__).resolve().parent.parent
        ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")
        output_path = (
            self.config.blocker_output
            if self.config.blocker_output is not None
            else repo_root / "benchmarks" / "results" / f"blockers-live-{self.config.pid}-{ts}.jsonl"
        )
        output_path.parent.mkdir(parents=True, exist_ok=True)
        self._blocker_log_path = output_path

        script_path = write_inject_script(
            repo_root=repo_root,
            threshold_ms=self.config.block_threshold_ms,
            output_path=output_path,
            flush_interval_sec=0.1,
        )
        try:
            sys.remote_exec(self.config.pid, str(script_path))
            logger.info(
                "Injected blocker detector into PID %s (threshold=%.1fms) -> %s",
                self.config.pid,
                self.config.block_threshold_ms,
                output_path,
            )
        except Exception as exc:
            logger.error(
                "Failed to inject blocker detector into PID %s: %s",
                self.config.pid,
                format_attach_error_with_hint(self.config.pid, exc),
            )
            return

        self._blocker_tail_thread = threading.Thread(
            target=self._tail_blocker_jsonl,
            args=(output_path,),
            name=f"tachyon-blockers-{self.config.pid}",
            daemon=True,
        )
        self._blocker_tail_thread.start()

    def _emit_from_thread(self, msg: dict[str, Any], *, is_blocker: bool = False) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        payload = json.dumps(msg)
        if is_blocker:
            loop.call_soon_threadsafe(self._broadcast_blocker_json, payload)
        else:
            loop.call_soon_threadsafe(self._broadcast_json, payload)

    def _broadcast_blocker_json(self, payload: str) -> None:
        now_m = time.monotonic()
        for slot in list(self._clients):
            if slot.allow_blocker_alert(now_m):
                self._enqueue_for_client(slot, payload)

    def _tail_blocker_jsonl(self, path: Path) -> None:
        offset = 0
        while not self._stop_event.is_set():
            if path.exists():
                try:
                    with path.open("r", encoding="utf-8") as fh:
                        fh.seek(offset)
                        for line in fh:
                            stripped = line.strip()
                            if not stripped:
                                continue
                            try:
                                event = json.loads(stripped)
                            except json.JSONDecodeError:
                                continue
                            if isinstance(event, dict):
                                self._emit_from_thread(
                                    build_blocker_message(event),
                                    is_blocker=True,
                                )
                        offset = fh.tell()
                except OSError:
                    pass
            self._stop_event.wait(0.15)

    def _probe_health(self) -> bool:
        if not self.config.health_url:
            return True
        try:
            with urllib.request.urlopen(
                self.config.health_url,
                timeout=self.config.health_timeout_s,
            ) as resp:
                return 200 <= resp.status < 400
        except Exception:
            return False

    def _health_poll_loop(self) -> None:
        while not self._stop_event.is_set():
            alive = self._process_alive(self.config.pid)
            if not alive:
                self._stop_event.wait(self.config.health_interval_s)
                continue

            healthy = self._probe_health()
            should_dump = self._health_state.record_result(
                healthy=healthy,
                target_alive=self._process_alive(self.config.pid),
            )
            if should_dump:
                try:
                    result = capture_hang_dump(
                        self.config.pid,
                        dump_dir=self.config.dump_dir,
                        reason="health_timeout",
                        consecutive_failures=self._health_state.consecutive_failures,
                    )
                    self._emit_from_thread(
                        build_hung_dump_message(
                            ts=result.ts,
                            pid=result.pid,
                            path=str(result.txt_path),
                            threads=result.threads,
                            tasks=result.tasks,
                            reason=result.reason,
                            consecutive_failures=result.consecutive_failures,
                        )
                    )
                except Exception as exc:
                    self._emit_from_thread(
                        build_hung_dump_error_message(
                            f"Failed to capture hang dump for PID {self.config.pid}: {exc}"
                        )
                    )

            self._stop_event.wait(self.config.health_interval_s)

    async def stop(self) -> None:
        self._stop_event.set()
        if self._ended_message is None:
            self._ended_message = build_ended_message(
                "server_stopped", "Streaming server stopped."
            )
            self._broadcast_json(json.dumps(self._ended_message))

        for task in (self._broadcast_task, self._heartbeat_task):
            if task is not None:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        self._broadcast_task = None
        self._heartbeat_task = None

        for thread in (self._sampler_thread, self._blocker_tail_thread, self._health_thread):
            if thread is not None and thread.is_alive():
                thread.join(timeout=3.0)
        self._sampler_thread = None
        self._blocker_tail_thread = None
        self._health_thread = None

        # Signal client writer tasks to exit cleanly.
        for slot in list(self._clients):
            try:
                slot.queue.put_nowait(None)
            except asyncio.QueueFull:
                pass

    def _enqueue_for_client(self, slot: _ClientSlot, payload: str) -> None:
        if slot.dropped:
            return
        try:
            slot.queue.put_nowait(payload)
        except asyncio.QueueFull:
            slot.dropped = True
            logger.warning(
                "Dropping slow WebSocket client (queue limit %d exceeded)",
                self.config.client_queue_size,
            )
            self._clients.discard(slot)
            # Schedule a close without blocking the broadcast loop.
            asyncio.create_task(self._close_slow_client(slot.websocket))

    async def _close_slow_client(self, websocket: WebSocket) -> None:
        try:
            await websocket.close(code=1008, reason="slow client: outbound queue full")
        except Exception:
            pass

    def _broadcast_json(self, payload: str) -> None:
        for slot in list(self._clients):
            self._enqueue_for_client(slot, payload)

    def emit_snapshot_now(self) -> dict[str, Any]:
        """Take a snapshot from the collector, cache it, and enqueue to all clients."""
        snap = self.collector.get_snapshot(max_stacks=self.config.max_stacks)
        self._seq += 1
        msg = build_snapshot_message(
            snap,
            seq=self._seq,
            prev_total=self._last_total,
        )
        self._last_total = snap.total_samples
        payload = json.dumps(msg)
        self._last_snapshot_json = payload
        self._broadcast_json(payload)
        return msg

    def mark_ended(self, reason: str, message: str) -> None:
        """Transition hub to ended state and broadcast final ``ended`` frame."""
        if self._ended_message is not None:
            return
        self._ended_message = build_ended_message(reason, message)
        self._broadcast_json(json.dumps(self._ended_message))

    async def _broadcast_loop(self) -> None:
        try:
            while not self._stop_event.is_set():
                await asyncio.sleep(self.config.interval_s)
                if self._ended_message is not None:
                    continue

                if self._sampler_error is not None:
                    self.emit_snapshot_now()
                    self.mark_ended("error", self._sampler_error)
                    continue

                self.emit_snapshot_now()

                if self._auto_start and not self._process_alive(self.config.pid):
                    self.mark_ended(
                        "target_exited",
                        f"Target process PID {self.config.pid} has exited.",
                    )
                elif (
                    self._auto_start
                    and self._sampler_thread is not None
                    and not self._sampler_thread.is_alive()
                    and not self._stop_event.is_set()
                ):
                    if self._sampler_error is not None:
                        self.mark_ended("error", self._sampler_error)
                    else:
                        self.mark_ended(
                            "target_exited",
                            f"Target process PID {self.config.pid} stopped being sampled.",
                        )
        except asyncio.CancelledError:
            raise

    async def _heartbeat_loop(self) -> None:
        try:
            while not self._stop_event.is_set():
                await asyncio.sleep(self.config.heartbeat_s)
                if self._clients:
                    self._broadcast_json(json.dumps(build_ping_message()))
        except asyncio.CancelledError:
            raise

    async def handle_client(self, websocket: WebSocket) -> None:
        """Accept a WebSocket client, send ``hello`` first, and stream frames."""
        origin = websocket.headers.get("origin")
        if not is_origin_allowed(origin):
            logger.warning("Rejected WebSocket connection from origin %r", origin)
            await websocket.close(code=1008, reason=f"Origin not allowed: {origin}")
            return

        await websocket.accept()
        slot = _ClientSlot(websocket, maxsize=self.config.client_queue_size)

        # Guarantee hello is always the very first frame sent to this client.
        hello = build_hello_message(
            pid=self.config.pid,
            rate_hz=self.config.rate_hz,
            interval_s=self.config.interval_s,
            async_aware=self.config.async_aware,
        )
        await websocket.send_text(json.dumps(hello))

        # Immediately send the latest snapshot if one already exists.
        if self._last_snapshot_json is not None:
            await websocket.send_text(self._last_snapshot_json)

        # If already ended, notify immediately while staying open until client closes
        # (or until server stops).
        if self._ended_message is not None:
            await websocket.send_text(json.dumps(self._ended_message))

        self._clients.add(slot)

        async def _writer() -> None:
            while True:
                payload = await slot.queue.get()
                if payload is None:
                    break
                await websocket.send_text(payload)

        async def _reader() -> None:
            while True:
                await websocket.receive_text()

        writer_task = asyncio.create_task(_writer())
        reader_task = asyncio.create_task(_reader())
        try:
            done, pending = await asyncio.wait(
                {writer_task, reader_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, WebSocketDisconnect):
                    pass
            for task in done:
                exc = task.exception()
                if exc is not None and not isinstance(exc, (WebSocketDisconnect, asyncio.CancelledError)):
                    logger.debug("WebSocket client task ended with %r", exc)
        except WebSocketDisconnect:
            pass
        finally:
            self._clients.discard(slot)
            for task in (writer_task, reader_task):
                if not task.done():
                    task.cancel()


def create_app(hub: StreamHub) -> FastAPI:
    """Create the FastAPI app exposing ``GET /health`` and ``WS /ws``."""

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await hub.start()
        try:
            yield
        finally:
            await hub.stop()

    app = FastAPI(title="TachyonPulse Stream Server", lifespan=lifespan)
    app.state.hub = hub

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "state": hub.state,
            "pid": hub.config.pid,
            "clients": hub.client_count,
            "seq": hub.last_seq,
            "total_samples": hub.collector.total_samples,
        }

    @app.websocket("/ws")
    async def ws_endpoint(websocket: WebSocket) -> None:
        await hub.handle_client(websocket)

    return app


def parse_interval(raw: str) -> float:
    try:
        value = float(raw)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            f"invalid --interval {raw!r}: must be a number"
        ) from exc
    if not math.isfinite(value) or value < MIN_INTERVAL_S or value > MAX_INTERVAL_S:
        raise argparse.ArgumentTypeError(
            f"invalid --interval {value}: must be between {MIN_INTERVAL_S} and {MAX_INTERVAL_S} seconds"
        )
    return value


def parse_port(raw: str) -> int:
    try:
        port = int(raw)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            f"invalid --port {raw!r}: must be an integer"
        ) from exc
    if port < 1 or port > 65535:
        raise argparse.ArgumentTypeError(
            f"invalid --port {port}: must be between 1 and 65535"
        )
    return port


def parse_max_stacks(raw: str) -> int:
    try:
        value = int(raw)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            f"invalid --max-stacks {raw!r}: must be an integer"
        ) from exc
    if value < 1 or value > 50_000:
        raise argparse.ArgumentTypeError(
            f"invalid --max-stacks {value}: must be between 1 and 50000"
        )
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m profiler.server",
        description="Stream live TachyonPulse profiling snapshots over WebSocket (127.0.0.1 only).",
    )
    parser.add_argument(
        "pid",
        type=parse_pid,
        help="Target Python process ID (real child Python PID on Windows venvs).",
    )
    parser.add_argument(
        "--port",
        type=parse_port,
        default=DEFAULT_PORT,
        help=f"Localhost TCP port to bind on {DEFAULT_HOST} (default: {DEFAULT_PORT}).",
    )
    parser.add_argument(
        "--interval",
        type=parse_interval,
        default=DEFAULT_INTERVAL_S,
        help=f"Snapshot broadcast interval in seconds (default: {DEFAULT_INTERVAL_S}).",
    )
    parser.add_argument(
        "--rate",
        type=parse_rate,
        default=DEFAULT_RATE_HZ,
        help=f"Sampling rate in Hz (default: {DEFAULT_RATE_HZ}).",
    )
    parser.add_argument(
        "--async-aware",
        action="store_true",
        help="Enable async task/coroutine stack attribution.",
    )
    parser.add_argument(
        "--max-stacks",
        type=parse_max_stacks,
        default=DEFAULT_MAX_STACKS,
        help=f"Maximum cumulative stacks per snapshot message (default: {DEFAULT_MAX_STACKS}).",
    )
    parser.add_argument(
        "--detect-blockers",
        action="store_true",
        help="Inject the sys.monitoring blocker detector and stream blocker alert events.",
    )
    parser.add_argument(
        "--block-threshold-ms",
        type=parse_threshold_ms,
        default=DEFAULT_THRESHOLD_MS,
        help=f"Blocker alert threshold in ms (default: {DEFAULT_THRESHOLD_MS}).",
    )
    parser.add_argument(
        "--health-url",
        type=str,
        default=DEFAULT_HEALTH_URL,
        help=f"Health endpoint URL to poll for hang detection (default: {DEFAULT_HEALTH_URL}).",
    )
    parser.add_argument(
        "--health-interval",
        type=float,
        default=DEFAULT_HEALTH_INTERVAL_S,
        help=f"Seconds between health checks (default: {DEFAULT_HEALTH_INTERVAL_S}).",
    )
    parser.add_argument(
        "--health-timeout",
        type=float,
        default=DEFAULT_HEALTH_TIMEOUT_S,
        help=f"Per-request health timeout in seconds (default: {DEFAULT_HEALTH_TIMEOUT_S}).",
    )
    parser.add_argument(
        "--health-failures",
        type=int,
        default=DEFAULT_HEALTH_FAILURES,
        help=f"Consecutive failed health checks before triggering dump (default: {DEFAULT_HEALTH_FAILURES}).",
    )
    parser.add_argument(
        "--dump-dir",
        type=Path,
        default=DEFAULT_DUMP_DIR,
        help=f"Directory for hung-process dump files (default: {DEFAULT_DUMP_DIR}).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    pid_error = validate_target_pid(args.pid)
    if pid_error is not None:
        print(f"error: {pid_error}", file=sys.stderr)
        return 1

    try:
        check_port_free(DEFAULT_HOST, args.port)
    except RuntimeError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    config = StreamConfig(
        pid=args.pid,
        port=args.port,
        interval_s=args.interval,
        rate_hz=args.rate,
        async_aware=args.async_aware,
        max_stacks=args.max_stacks,
        detect_blockers=args.detect_blockers,
        block_threshold_ms=args.block_threshold_ms,
        health_url=args.health_url,
        health_interval_s=args.health_interval,
        health_timeout_s=args.health_timeout,
        health_failures=args.health_failures,
        dump_dir=args.dump_dir,
    )
    hub = StreamHub(config)
    app = create_app(hub)

    print(
        f"Starting TachyonPulse stream server on ws://{DEFAULT_HOST}:{args.port}/ws "
        f"for PID {args.pid} (rate={args.rate}Hz, interval={args.interval}s, "
        f"async_aware={args.async_aware}, max_stacks={args.max_stacks})",
        flush=True,
    )
    try:
        uvicorn.run(
            app,
            host=DEFAULT_HOST,
            port=args.port,
            log_level="warning",
        )
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
