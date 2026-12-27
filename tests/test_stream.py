"""Unit tests for profiler.stream.StreamCollector."""

from __future__ import annotations

from types import SimpleNamespace

from profiler.stream import StreamCollector, cap_and_sort_stacks, format_stack_string


def _make_sync_sample(thread_id: int, frames: list[tuple[str, int | None, str]]):
    """Build a Collector-shaped InterpreterInfo list modeled on the real Python 3.15
    `_remote_debugging` dump recorded in docs/e2e-verification.md (SYNTHETIC values).
    """
    frame_infos = [
        SimpleNamespace(
            filename=filename,
            location=(lineno, lineno, 0, 0) if lineno is not None else None,
            funcname=funcname,
            opcode=None,
        )
        for filename, lineno, funcname in frames
    ]
    thread_info = SimpleNamespace(
        thread_id=thread_id,
        status=37,
        frame_info=frame_infos,
    )
    return [SimpleNamespace(interpreter_id=0, threads=[thread_info])]


def test_stream_collector_accumulates_sync_stacks_from_collector_shape() -> None:
    """SYNTHETIC frames shaped like real _remote_debugging InterpreterInfo/ThreadInfo/FrameInfo."""
    collector = StreamCollector()
    sample_a = _make_sync_sample(
        thread_id=28228,
        frames=[
            (r"D:\Projects\TachyonPulse-repo\target_app\main.py", 43, "_cpu_burn"),
            (r"D:\Projects\TachyonPulse-repo\target_app\main.py", 75, "cpu"),
        ],
    )
    sample_b = _make_sync_sample(
        thread_id=28228,
        frames=[
            (r"D:\Projects\TachyonPulse-repo\target_app\main.py", 90, "block"),
        ],
    )

    collector.collect(sample_a)
    collector.collect(sample_a)
    collector.collect(sample_b)

    snap = collector.get_snapshot(max_stacks=10)
    assert snap.total_samples == 3
    assert snap.truncated is False
    assert snap.dropped_samples == 0
    assert snap.stacks == [
        ["tid:28228;main.py:cpu:75;main.py:_cpu_burn:43", 2],
        ["tid:28228;main.py:block:90", 1],
    ]


def test_stream_collector_handles_timestamps_weight_and_failed_samples() -> None:
    """SYNTHETIC batched timestamps_us and failed sample accounting."""
    collector = StreamCollector()
    sample = _make_sync_sample(
        thread_id=100,
        frames=[("~", 0, "<built-in method time.sleep>")],
    )
    collector.collect(sample, timestamps_us=[1000, 2000, 3000])
    collector.collect_failed_sample()

    snap = collector.get_snapshot()
    assert snap.total_samples == 3
    assert snap.failed_samples == 1
    assert snap.stacks == [["tid:100;<built-in method time.sleep>", 3]]


def test_stream_collector_formats_async_task_token() -> None:
    """SYNTHETIC frame tuple verifying <task>:Task-N:0 formatting."""
    frames = [
        (r"D:\Projects\TachyonPulse-repo\target_app\main.py", (75, 75, 0, 0), "cpu", None),
        ("<task>", None, "Task-1", None),
    ]
    assert format_stack_string(frames, 23124) == "tid:23124;<task>:Task-1:0;main.py:cpu:75"


def test_cap_and_sort_stacks_deterministic_and_truncation_fields() -> None:
    """SYNTHETIC counts checking (-count, stack) order and dropped_samples."""
    counts = {
        "tid:1;b.py:fn:1": 5,
        "tid:1;a.py:fn:1": 5,
        "tid:1;c.py:fn:1": 10,
        "tid:1;d.py:fn:1": 2,
    }
    stacks, truncated, dropped = cap_and_sort_stacks(counts, max_stacks=2)
    assert truncated is True
    assert dropped == 7  # b(5) + d(2)
    assert stacks == [
        ["tid:1;c.py:fn:1", 10],
        ["tid:1;a.py:fn:1", 5],
    ]

    full_stacks, full_truncated, full_dropped = cap_and_sort_stacks(counts, max_stacks=10)
    assert full_truncated is False
    assert full_dropped == 0
    assert full_stacks == [
        ["tid:1;c.py:fn:1", 10],
        ["tid:1;a.py:fn:1", 5],
        ["tid:1;b.py:fn:1", 5],
        ["tid:1;d.py:fn:1", 2],
    ]


def test_stream_collector_export_returns_false() -> None:
    collector = StreamCollector()
    assert collector.export("ignored.folded") is False
