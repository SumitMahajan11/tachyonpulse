"""Unit and end-to-end tests for blocker alerts and hung-process dump trigger."""

from __future__ import annotations

import asyncio
import json
import re
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
import urllib.request

import websockets

from profiler.dump import HealthPollState, capture_hang_dump
from profiler.server import MAX_BLOCKER_ALERTS_PER_SEC, _ClientSlot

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
                "Stop the existing process before running hang-dump tests."
            )


def test_health_poll_state_consecutive_one_shot_rearm_and_alive_pid() -> None:
    state = HealthPollState(required_failures=3)

    # First two failures do not trigger dump.
    assert state.record_result(healthy=False, target_alive=True) is False
    assert state.consecutive_failures == 1
    assert state.record_result(healthy=False, target_alive=True) is False
    assert state.consecutive_failures == 2

    # Healthy probe resets counter.
    assert state.record_result(healthy=True, target_alive=True) is False
    assert state.consecutive_failures == 0
    assert state.armed is True

    # Three consecutive failures while dead must NOT trigger dump.
    assert state.record_result(healthy=False, target_alive=False) is False
    assert state.record_result(healthy=False, target_alive=False) is False
    assert state.record_result(healthy=False, target_alive=False) is False
    assert state.armed is True

    # Three consecutive failures while alive trigger EXACTLY ONCE (one-shot).
    state2 = HealthPollState(required_failures=3)
    assert state2.record_result(healthy=False, target_alive=True) is False
    assert state2.record_result(healthy=False, target_alive=True) is False
    assert state2.record_result(healthy=False, target_alive=True) is True
    assert state2.armed is False

    # Subsequent failures in the same hang episode do not re-trigger.
    assert state2.record_result(healthy=False, target_alive=True) is False
    assert state2.record_result(healthy=False, target_alive=True) is False

    # Healthy probe re-arms for a future hang episode.
    assert state2.record_result(healthy=True, target_alive=True) is False
    assert state2.armed is True
    assert state2.record_result(healthy=False, target_alive=True) is False
    assert state2.record_result(healthy=False, target_alive=True) is False
    assert state2.record_result(healthy=False, target_alive=True) is True


def test_capture_hang_dump_writes_txt_and_json_synthetic(tmp_path: Path) -> None:
    """SYNTHETIC dump_fn output verifying .txt and .json serialization."""

    def _fake_dump(_pid: int, *, all_threads: bool = False, async_aware=None):
        if async_aware is None:
            return [
                SimpleNamespace(
                    interpreter_id=0,
                    threads=[
                        SimpleNamespace(
                            thread_id=4242,
                            status=32,
                            frame_info=[
                                SimpleNamespace(
                                    filename="main.py",
                                    location=(135, 135, 0, 0),
                                    funcname="hang",
                                    opcode=None,
                                )
                            ],
                        )
                    ],
                )
            ]
        return [
            SimpleNamespace(
                awaited_by=[
                    SimpleNamespace(
                        task_name="Task-1",
                        task_id=999,
                        coroutine_stack=[
                            SimpleNamespace(
                                call_stack=[
                                    SimpleNamespace(
                                        filename="server.py",
                                        location=(90, 90, 0, 0),
                                        funcname="serve",
                                        opcode=None,
                                    )
                                ]
                            )
                        ],
                        awaited_by=[],
                    )
                ]
            )
        ]

    res = capture_hang_dump(
        1234,
        dump_dir=tmp_path,
        reason="health_timeout",
        consecutive_failures=3,
        dump_fn=_fake_dump,
    )
    assert res.threads == 1
    assert res.tasks == 1
    assert res.txt_path.exists()
    assert res.json_path.exists()

    txt = res.txt_path.read_text(encoding="utf-8")
    assert "Thread 4242" in txt
    assert "main.py:135 in hang" in txt
    assert "Task Task-1" in txt

    data = json.loads(res.json_path.read_text(encoding="utf-8"))
    assert data["pid"] == 1234
    assert data["reason"] == "health_timeout"
    assert len(data["threads"]) == 1
    assert len(data["tasks"]) == 1


def test_blocker_alert_rate_limiter_caps_at_20_per_sec() -> None:
    slot = _ClientSlot(websocket=None, maxsize=64)  # type: ignore[arg-type]
    allowed = [slot.allow_blocker_alert(100.0 + i * 0.01) for i in range(30)]
    assert sum(allowed) == MAX_BLOCKER_ALERTS_PER_SEC
    assert slot.allow_blocker_alert(101.05) is True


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


def test_e2e_blocker_alerts_and_single_hung_dump(tmp_path: Path) -> None:
    """Real E2E: target_app -> profiler.server --detect-blockers -> /block & /hang -> WS alerts & dump."""
    _assert_port_free(TARGET_HOST, TARGET_PORT)
    _assert_port_free(TARGET_HOST, STREAM_PORT)

    dump_dir = tmp_path / "dumps"
    target_proc: subprocess.Popen[str] | None = None
    server_proc: subprocess.Popen[str] | None = None
    real_pid: int | None = None

    try:
        target_proc = subprocess.Popen(
            [sys.executable, "-m", "target_app.run"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        assert target_proc.stdout is not None
        line = target_proc.stdout.readline().strip()
        match = re.search(r"PID:\s*(\d+)", line)
        real_pid = int(match.group(1)) if match else target_proc.pid

        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(f"http://{TARGET_HOST}:{TARGET_PORT}/health", timeout=0.5) as resp:
                    if resp.status == 200:
                        break
            except Exception:
                time.sleep(0.1)

        server_proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "profiler.server",
                str(real_pid),
                "--port",
                str(STREAM_PORT),
                "--interval",
                "1.0",
                "--rate",
                "100",
                "--detect-blockers",
                "--block-threshold-ms",
                "20",
                "--health-url",
                f"http://{TARGET_HOST}:{TARGET_PORT}/health",
                "--health-interval",
                "0.8",
                "--health-timeout",
                "0.4",
                "--health-failures",
                "2",
                "--dump-dir",
                str(dump_dir),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(f"http://{TARGET_HOST}:{STREAM_PORT}/health", timeout=0.5) as resp:
                    if resp.status == 200:
                        break
            except Exception:
                time.sleep(0.1)

        async def _consume() -> tuple[list[dict], list[dict]]:
            blockers: list[dict] = []
            hung_dumps: list[dict] = []
            async with websockets.connect(f"ws://{TARGET_HOST}:{STREAM_PORT}/ws") as ws:
                await asyncio.sleep(0.5)

                def _trigger_blocks() -> None:
                    for _ in range(3):
                        try:
                            urllib.request.urlopen(
                                f"http://{TARGET_HOST}:{TARGET_PORT}/block?duration_ms=60",
                                timeout=5.0,
                            ).read()
                        except Exception:
                            pass

                bt = threading.Thread(target=_trigger_blocks, daemon=True)
                bt.start()

                b_deadline = time.monotonic() + 6.0
                while time.monotonic() < b_deadline and not blockers:
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                    if msg.get("type") == "blocker":
                        blockers.append(msg)

                def _trigger_hang() -> None:
                    try:
                        urllib.request.urlopen(
                            f"http://{TARGET_HOST}:{TARGET_PORT}/hang?duration_ms=8000",
                            timeout=12.0,
                        ).read()
                    except Exception:
                        pass

                ht = threading.Thread(target=_trigger_hang, daemon=True)
                ht.start()

                h_deadline = time.monotonic() + 14.0
                while time.monotonic() < h_deadline and not hung_dumps:
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=10.0))
                    if msg.get("type") == "blocker":
                        blockers.append(msg)
                    elif msg.get("type") == "hung_dump":
                        hung_dumps.append(msg)

                ht.join(timeout=12.0)
                return blockers, hung_dumps

        blockers, hung_dumps = asyncio.run(_consume())

        assert len(blockers) >= 1, "Expected at least one live blocker alert"
        assert blockers[0]["callback"] == "block"
        assert blockers[0]["duration_ms"] >= 40.0

        assert len(hung_dumps) == 1, f"Expected exactly 1 hung_dump, got {hung_dumps}"
        dump_msg = hung_dumps[0]
        assert dump_msg["reason"] == "health_timeout"
        assert dump_msg["threads"] >= 1

        txt_files = list(dump_dir.glob("dump-*.txt"))
        json_files = list(dump_dir.glob("dump-*.json"))
        assert len(txt_files) == 1, f"Expected 1 .txt dump, found {txt_files}"
        assert len(json_files) == 1, f"Expected 1 .json dump, found {json_files}"

        txt_content = txt_files[0].read_text(encoding="utf-8")
        assert "Thread " in txt_content
        assert "main.py" in txt_content and "in hang" in txt_content

        json_content = json.loads(json_files[0].read_text(encoding="utf-8"))
        assert json_content["pid"] == real_pid
        assert len(json_content["threads"]) >= 1

        # Target must remain healthy after the /hang finishes (read-only dump).
        with urllib.request.urlopen(f"http://{TARGET_HOST}:{TARGET_PORT}/health", timeout=3.0) as resp:
            assert resp.status == 200
            assert json.loads(resp.read().decode("utf-8")) == {"status": "ok"}
    finally:
        _stop_proc(server_proc)
        _stop_proc(target_proc)
        if real_pid and sys.platform == "win32":
            subprocess.run(["taskkill", "/F", "/PID", str(real_pid)], capture_output=True, check=False)
