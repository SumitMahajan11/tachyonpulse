"""Protocol, unit, and real end-to-end tests for profiler.server."""

from __future__ import annotations

import asyncio
import json
import re
import socket
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
import urllib.request

from fastapi.testclient import TestClient
import pytest
import websockets

from profiler.server import (
    DEFAULT_INTERVAL_S,
    MAX_INTERVAL_S,
    MIN_INTERVAL_S,
    StreamConfig,
    StreamHub,
    _ClientSlot,
    check_port_free,
    create_app,
    format_attach_error_with_hint,
    is_origin_allowed,
    parse_interval,
)
from profiler.stream import StreamCollector

TARGET_HOST = "127.0.0.1"
TARGET_PORT = 8000
STREAM_PORT = 8765


def _assert_port_free(host: str, port: int) -> None:
    """Fail fast if another process is already accepting connections on host:port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.25)
        if sock.connect_ex((host, port)) == 0:
            raise RuntimeError(
                f"Port {port} on {host} is already in use. "
                "Stop the existing process before running server tests."
            )


def _synthetic_sample(thread_id: int, func: str, lineno: int):
    """SYNTHETIC InterpreterInfo-shaped sample for protocol unit tests."""
    return [
        SimpleNamespace(
            interpreter_id=0,
            threads=[
                SimpleNamespace(
                    thread_id=thread_id,
                    status=37,
                    frame_info=[
                        SimpleNamespace(
                            filename="app.py",
                            location=(lineno, lineno, 0, 0),
                            funcname=func,
                            opcode=None,
                        )
                    ],
                )
            ],
        )
    ]


def test_origin_check_allows_only_expected_loopback_origins() -> None:
    assert is_origin_allowed(None) is True
    assert is_origin_allowed("") is True
    assert is_origin_allowed("http://127.0.0.1:5173") is True
    assert is_origin_allowed("http://localhost:5173") is True
    assert is_origin_allowed("http://127.0.0.1:4173") is True

    assert is_origin_allowed("http://evil.example.com") is False
    assert is_origin_allowed("https://127.0.0.1:5173") is False
    assert is_origin_allowed("http://127.0.0.1:9999") is False


def test_check_port_free_fails_fast_when_port_in_use() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        port = listener.getsockname()[1]

        with pytest.raises(RuntimeError, match=f"Port {port} on 127.0.0.1 is already in use"):
            check_port_free("127.0.0.1", port)


def test_default_interval_and_bounds() -> None:
    assert DEFAULT_INTERVAL_S == 2.0
    assert MIN_INTERVAL_S == 0.5
    assert MAX_INTERVAL_S == 10.0
    assert parse_interval("0.5") == 0.5
    assert parse_interval("2.0") == 2.0
    assert parse_interval("10.0") == 10.0

    for bad in ("0.4", "0", "-1", "10.1", "nan", "inf", "abc"):
        with pytest.raises(Exception):
            parse_interval(bad)


def test_format_attach_error_includes_windows_wrapper_hint() -> None:
    msg = format_attach_error_with_hint(4242, RuntimeError("PyRuntime not found"))
    assert "4242" in msg
    assert "actual Python child PID" in msg


def test_protocol_hello_first_monotonic_cumulative_truncation_and_ended() -> None:
    """SYNTHETIC collector inputs verifying hello-first, cumulative counts, truncation, and ended."""
    collector = StreamCollector()
    config = StreamConfig(
        pid=12345,
        interval_s=0.1,
        rate_hz=100,
        async_aware=False,
        max_stacks=2,
    )
    hub = StreamHub(
        config,
        collector=collector,
        process_alive_fn=lambda _pid: True,
        auto_start=False,
    )
    app = create_app(hub)

    with TestClient(app) as client:
        with client.websocket_connect("/ws", headers={"origin": "http://127.0.0.1:5173"}) as ws:
            hello = ws.receive_json()
            assert hello == {
                "type": "hello",
                "protocol": 1,
                "pid": 12345,
                "rate_hz": 100,
                "interval_s": 0.1,
                "async_aware": False,
            }

            collector.collect(_synthetic_sample(1, "alpha", 10))
            collector.collect(_synthetic_sample(1, "alpha", 10))
            collector.collect(_synthetic_sample(1, "beta", 20))
            collector.collect(_synthetic_sample(1, "gamma", 30))

            snap1 = ws.receive_json()
            assert snap1["type"] == "snapshot"
            assert snap1["seq"] == 1
            assert snap1["total_samples"] == 4
            assert snap1["samples_since_last"] == 4
            assert snap1["truncated"] is True
            assert snap1["dropped_samples"] == 1
            # alpha=2 first, then lexicographical tie-break between beta(1) and gamma(1)
            assert snap1["stacks"] == [
                ["tid:1;app.py:alpha:10", 2],
                ["tid:1;app.py:beta:20", 1],
            ]

            collector.collect(_synthetic_sample(1, "alpha", 10))
            snap2 = ws.receive_json()
            assert snap2["type"] == "snapshot"
            assert snap2["seq"] == 2
            assert snap2["total_samples"] == 5
            assert snap2["samples_since_last"] == 1
            assert snap2["total_samples"] >= snap1["total_samples"]

            hub.mark_ended("target_exited", "Target process PID 12345 has exited.")
            ended = ws.receive_json()
            assert ended == {
                "type": "ended",
                "reason": "target_exited",
                "message": "Target process PID 12345 has exited.",
            }

        # Health endpoint still works after target exit.
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["state"] == "ended"


def test_websocket_rejects_disallowed_origin() -> None:
    hub = StreamHub(StreamConfig(pid=12345, interval_s=0.5), auto_start=False)
    app = create_app(hub)
    with TestClient(app) as client:
        with pytest.raises(Exception):
            with client.websocket_connect("/ws", headers={"origin": "http://evil.example.com"}):
                pass


def test_multiple_clients_receive_same_snapshots() -> None:
    collector = StreamCollector()
    hub = StreamHub(
        StreamConfig(pid=99, interval_s=0.5),
        collector=collector,
        auto_start=False,
    )
    app = create_app(hub)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws1, client.websocket_connect("/ws") as ws2:
            assert ws1.receive_json()["type"] == "hello"
            assert ws2.receive_json()["type"] == "hello"

            collector.collect(_synthetic_sample(7, "work", 55))
            hub.emit_snapshot_now()

            m1 = ws1.receive_json()
            m2 = ws2.receive_json()
            assert m1["type"] == "snapshot"
            assert m1 == m2


def test_slow_client_is_dropped_without_blocking_fast_client() -> None:
    async def _run() -> None:
        hub = StreamHub(
            StreamConfig(pid=42, interval_s=10.0, client_queue_size=2),
            auto_start=False,
        )

        class _FakeWS:
            def __init__(self) -> None:
                self.closed_code: int | None = None

            async def close(self, code: int = 1000, reason: str = "") -> None:
                self.closed_code = code

        slow_ws = _FakeWS()
        fast_ws = _FakeWS()
        slow_slot = _ClientSlot(slow_ws, maxsize=2)  # type: ignore[arg-type]
        fast_slot = _ClientSlot(fast_ws, maxsize=10)  # type: ignore[arg-type]
        hub._clients.add(slow_slot)
        hub._clients.add(fast_slot)

        # Fill slow_slot beyond capacity (2) without draining it.
        for _ in range(4):
            hub.emit_snapshot_now()
        await asyncio.sleep(0)

        assert slow_slot.dropped is True
        assert slow_slot not in hub._clients
        assert slow_ws.closed_code == 1008
        assert fast_slot in hub._clients
        assert fast_slot.queue.qsize() == 4

    asyncio.run(_run())


def _start_target_app() -> tuple[subprocess.Popen[str], int]:
    _assert_port_free(TARGET_HOST, TARGET_PORT)
    proc = subprocess.Popen(
        [sys.executable, "-m", "target_app.run"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdout is not None
    startup_line = proc.stdout.readline().strip()
    match = re.search(r"PID:\s*(\d+)", startup_line)
    real_pid = int(match.group(1)) if match else proc.pid

    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"http://{TARGET_HOST}:{TARGET_PORT}/health", timeout=0.5) as resp:
                if resp.status == 200:
                    return proc, real_pid
        except Exception:
            time.sleep(0.1)

    proc.terminate()
    proc.wait(timeout=5)
    raise RuntimeError(f"target_app failed to start (startup line: {startup_line!r})")


def _start_stream_server(target_pid: int, port: int = STREAM_PORT) -> subprocess.Popen[str]:
    _assert_port_free(TARGET_HOST, port)
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "profiler.server",
            str(target_pid),
            "--port",
            str(port),
            "--interval",
            "0.5",
            "--rate",
            "100",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            out, err = proc.communicate(timeout=2)
            raise RuntimeError(f"profiler.server exited early ({proc.returncode}): {out}\n{err}")
        try:
            with urllib.request.urlopen(f"http://{TARGET_HOST}:{port}/health", timeout=0.5) as resp:
                if resp.status == 200:
                    return proc
        except Exception:
            time.sleep(0.1)

    proc.terminate()
    proc.wait(timeout=5)
    raise RuntimeError("profiler.server failed to become ready")


def _stop_proc(proc: subprocess.Popen[str] | None) -> None:
    if proc is None:
        return
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def test_e2e_live_websocket_stream_and_target_exit() -> None:
    """Real end-to-end test: target_app -> profiler.server -> real WebSocket client."""
    target_proc: subprocess.Popen[str] | None = None
    server_proc: subprocess.Popen[str] | None = None
    stop_load = threading.Event()
    load_thread: threading.Thread | None = None

    try:
        target_proc, real_pid = _start_target_app()
        server_proc = _start_stream_server(real_pid, port=STREAM_PORT)

        def _load_loop() -> None:
            while not stop_load.is_set():
                for path in ("/cpu?iterations=250000", "/block?duration_ms=50"):
                    try:
                        with urllib.request.urlopen(
                            f"http://{TARGET_HOST}:{TARGET_PORT}{path}", timeout=2.0
                        ) as resp:
                            resp.read()
                    except Exception:
                        pass

        load_thread = threading.Thread(target=_load_loop, daemon=True)
        load_thread.start()

        async def _consume() -> tuple[dict, list[dict], dict]:
            uri = f"ws://{TARGET_HOST}:{STREAM_PORT}/ws"
            async with websockets.connect(uri) as ws:
                hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                snapshots: list[dict] = []
                while len(snapshots) < 3:
                    raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
                    msg = json.loads(raw)
                    if msg.get("type") == "snapshot":
                        snapshots.append(msg)

                # Stop load and terminate the real Python target process.
                stop_load.set()
                _stop_proc(target_proc)
                # Ensure child Python process is gone on Windows venv wrappers.
                if sys.platform == "win32":
                    subprocess.run(
                        ["taskkill", "/F", "/PID", str(real_pid)],
                        capture_output=True,
                        check=False,
                    )

                ended = None
                deadline = time.monotonic() + 8.0
                while time.monotonic() < deadline:
                    raw = await asyncio.wait_for(ws.recv(), timeout=8.0)
                    msg = json.loads(raw)
                    if msg.get("type") == "ended":
                        ended = msg
                        break
                assert ended is not None, "Did not receive 'ended' after killing target"
                return hello, snapshots, ended

        hello, snapshots, ended = asyncio.run(_consume())

        assert hello["type"] == "hello"
        assert hello["protocol"] == 1
        assert hello["pid"] == real_pid

        assert len(snapshots) >= 3
        totals = [s["total_samples"] for s in snapshots]
        assert totals[-1] > totals[0], f"Expected total_samples to increase, got {totals}"
        assert all(totals[i] <= totals[i + 1] for i in range(len(totals) - 1))

        all_stack_text = "\n".join(stack for s in snapshots for stack, _ in s["stacks"])
        assert "main.py:" in all_stack_text, f"Expected target_app main.py frames, got:\n{all_stack_text[:1000]}"

        assert ended["type"] == "ended"
        assert ended["reason"] == "target_exited"
    finally:
        stop_load.set()
        if load_thread is not None:
            load_thread.join(timeout=3.0)
        _stop_proc(server_proc)
        _stop_proc(target_proc)
