"""Read-only hung-process stack dump capture and health-poller state machine.

Uses Python 3.15 Tachyon's ``profiling.sampling.sample.dump_stack`` which
reads target process memory externally without requiring the target event loop
to respond. Never kills, signals, or modifies the target process.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any, Callable

from profiling.sampling.collector import extract_lineno
from profiling.sampling.sample import dump_stack

DEFAULT_HEALTH_URL = "http://127.0.0.1:8000/health"
DEFAULT_HEALTH_INTERVAL_S = 2.0
DEFAULT_HEALTH_TIMEOUT_S = 1.0
DEFAULT_HEALTH_FAILURES = 3
DEFAULT_DUMP_DIR = Path("reports") / "dumps"


def _frame_to_dict(frame: Any) -> dict[str, Any]:
    if isinstance(frame, tuple):
        filename = str(frame[0])
        location = frame[1]
        funcname = str(frame[2])
    else:
        filename = str(getattr(frame, "filename", ""))
        location = getattr(frame, "location", None)
        funcname = str(getattr(frame, "funcname", ""))
    return {
        "file": filename,
        "line": int(extract_lineno(location)),
        "func": funcname,
    }


def extract_threads(sync_dump: Any) -> list[dict[str, Any]]:
    """Normalize ``dump_stack(all_threads=True, async_aware=None)`` output."""
    threads_out: list[dict[str, Any]] = []
    if not sync_dump:
        return threads_out
    for interp in sync_dump:
        interp_id = int(getattr(interp, "interpreter_id", 0))
        for thread_info in getattr(interp, "threads", []):
            frames = [
                _frame_to_dict(f)
                for f in getattr(thread_info, "frame_info", [])
            ]
            threads_out.append(
                {
                    "interpreter_id": interp_id,
                    "thread_id": int(getattr(thread_info, "thread_id", 0)),
                    "status": int(getattr(thread_info, "status", 0)),
                    "frames": frames,
                }
            )
    return threads_out


def extract_tasks(async_dump: Any) -> list[dict[str, Any]]:
    """Normalize ``dump_stack(all_threads=True, async_aware='all')`` output."""
    tasks_out: list[dict[str, Any]] = []
    if not async_dump:
        return tasks_out
    for entry in async_dump:
        for task in getattr(entry, "awaited_by", []) or []:
            coro_chains: list[list[dict[str, Any]]] = []
            for coro in getattr(task, "coroutine_stack", []) or []:
                call_stack = getattr(coro, "call_stack", []) or []
                coro_chains.append([_frame_to_dict(f) for f in call_stack])
            awaited_by_ids = [
                int(getattr(parent, "task_name", 0))
                for parent in (getattr(task, "awaited_by", []) or [])
                if getattr(parent, "task_name", None) is not None
            ]
            tasks_out.append(
                {
                    "task_name": str(getattr(task, "task_name", "")),
                    "task_id": int(getattr(task, "task_id", 0)),
                    "coroutines": coro_chains,
                    "awaited_by_task_ids": awaited_by_ids,
                }
            )
    return tasks_out


def format_dump_text(payload: dict[str, Any]) -> str:
    """Render a human-readable dump text report."""
    lines: list[str] = [
        f"TachyonPulse Hung-Process Dump",
        f"Timestamp: {payload['ts']}",
        f"PID: {payload['pid']}",
        f"Reason: {payload['reason']}",
        f"Consecutive health failures: {payload['consecutive_failures']}",
        f"Threads: {len(payload['threads'])}",
        f"Async tasks: {len(payload['tasks'])}",
        "",
    ]
    if payload.get("async_error"):
        lines.append(f"Async capture note: {payload['async_error']}")
        lines.append("")

    for thread in payload["threads"]:
        lines.append(
            f"=== Thread {thread['thread_id']} (interpreter {thread['interpreter_id']}, status={thread['status']}) ==="
        )
        # Frames are innermost-first (most recent call at top).
        for idx, frame in enumerate(thread["frames"]):
            prefix = "  -> " if idx == 0 else "     "
            lines.append(f"{prefix}{frame['file']}:{frame['line']} in {frame['func']}")
        lines.append("")

    if payload["tasks"]:
        lines.append("=== Async Tasks & Coroutine Chains ===")
        for task in payload["tasks"]:
            lines.append(f"Task {task['task_name']} (id={task['task_id']})")
            for c_idx, chain in enumerate(task["coroutines"]):
                lines.append(f"  Coroutine chain #{c_idx + 1}:")
                for frame in chain:
                    lines.append(f"    {frame['file']}:{frame['line']} in {frame['func']}")
            if task["awaited_by_task_ids"]:
                lines.append(f"  Awaited by task IDs: {task['awaited_by_task_ids']}")
            lines.append("")

    return "\n".join(lines).rstrip() + "\n"


@dataclass(frozen=True)
class HangDumpResult:
    ts: str
    pid: int
    txt_path: Path
    json_path: Path
    threads: int
    tasks: int
    reason: str
    consecutive_failures: int


def capture_hang_dump(
    pid: int,
    dump_dir: str | Path = DEFAULT_DUMP_DIR,
    *,
    reason: str = "health_timeout",
    consecutive_failures: int = DEFAULT_HEALTH_FAILURES,
    dump_fn: Callable[..., Any] = dump_stack,
) -> HangDumpResult:
    """Capture thread + async task stacks for ``pid`` and write ``.txt`` and ``.json``.

    Read-only: never kills, signals, or modifies the target process.
    """
    now = datetime.now(timezone.utc)
    iso_ts = now.isoformat()
    file_ts = now.strftime("%Y%m%dT%H%M%S_%fZ")

    sync_dump = dump_fn(pid, all_threads=True, async_aware=None)
    threads = extract_threads(sync_dump)

    tasks: list[dict[str, Any]] = []
    async_error: str | None = None
    try:
        async_dump = dump_fn(pid, all_threads=True, async_aware="all")
        tasks = extract_tasks(async_dump)
    except Exception as exc:
        async_error = f"{type(exc).__name__}: {exc}"

    payload: dict[str, Any] = {
        "ts": iso_ts,
        "pid": pid,
        "reason": reason,
        "consecutive_failures": consecutive_failures,
        "threads": threads,
        "tasks": tasks,
    }
    if async_error is not None:
        payload["async_error"] = async_error

    out_dir = Path(dump_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = f"dump-{pid}-{file_ts}"
    txt_path = out_dir / f"{stem}.txt"
    json_path = out_dir / f"{stem}.json"

    txt_path.write_text(format_dump_text(payload), encoding="utf-8", newline="\n")
    json_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8", newline="\n")

    return HangDumpResult(
        ts=iso_ts,
        pid=pid,
        txt_path=txt_path,
        json_path=json_path,
        threads=len(threads),
        tasks=len(tasks),
        reason=reason,
        consecutive_failures=consecutive_failures,
    )


class HealthPollState:
    """One-shot consecutive-failure state machine for hang detection."""

    def __init__(self, *, required_failures: int = DEFAULT_HEALTH_FAILURES) -> None:
        if required_failures < 1:
            raise ValueError(f"required_failures must be >= 1, got {required_failures}")
        self.required_failures = required_failures
        self.consecutive_failures: int = 0
        self.armed: bool = True

    def record_result(self, *, healthy: bool, target_alive: bool) -> bool:
        """Record a single health probe outcome.

        Returns True exactly once per hang episode when ``required_failures``
        consecutive failures occur while ``target_alive`` is True. Re-arms only
        after a subsequent healthy probe.
        """
        if healthy:
            self.consecutive_failures = 0
            self.armed = True
            return False

        self.consecutive_failures += 1
        if self.armed and target_alive and self.consecutive_failures >= self.required_failures:
            self.armed = False
            return True
        return False
