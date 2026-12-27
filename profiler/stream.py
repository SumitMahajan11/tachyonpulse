"""Live streaming Collector for Python 3.15 Tachyon (`profiling.sampling`).

Accumulates cumulative folded stack counts under a lock with minimal work
inside ``collect()``. Stack strings match ``CollapsedStackCollector`` output:
``tid:<thread_id>;<file>:<func>:<line>;...`` (and ``<task>:Task-N:0`` when
``async_aware`` is enabled).
"""

from __future__ import annotations

from dataclasses import dataclass
import os
import threading
from typing import Any

from profiling.sampling import Collector
from profiling.sampling.collector import extract_lineno


def _format_frame(frame: Any) -> str:
    """Format a single Tachyon FrameInfo/tuple to ``basename:func:line``."""
    if isinstance(frame, tuple):
        filename = frame[0]
        location = frame[1]
        funcname = frame[2]
    else:
        filename = getattr(frame, "filename", "")
        location = getattr(frame, "location", None)
        funcname = getattr(frame, "funcname", "")

    lineno = extract_lineno(location)
    if filename == "~" and lineno == 0:
        return str(funcname)
    if filename == "<task>":
        return f"<task>:{funcname}:{lineno}"
    return f"{os.path.basename(filename)}:{funcname}:{lineno}"


def format_stack_string(frames: Any, thread_id: int) -> str:
    """Convert raw ``(frames, thread_id)`` into a folded stack string.

    ``frames`` are ordered innermost-first (matching Tachyon's
    ``ThreadInfo.frame_info`` / ``iter_async_frames``), so this reverses them
    to produce root-to-leaf order prefixed with ``tid:<thread_id>``.
    """
    parts = [f"tid:{thread_id}"]
    parts.extend(_format_frame(frame) for frame in reversed(frames))
    return ";".join(parts)


def cap_and_sort_stacks(
    counts: dict[str, int],
    max_stacks: int,
) -> tuple[list[list[Any]], bool, int]:
    """Sort stacks deterministically and optionally cap to ``max_stacks``.

    Matches the deterministic ranking in ``profiler.aggregate``'s ``--top``
    ordering: ``(-count, stack_str)`` (highest count first, ascending
    Unicode code-point tie-break).
    """
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    if max_stacks > 0 and len(ordered) > max_stacks:
        kept = ordered[:max_stacks]
        dropped_samples = sum(count for _, count in ordered[max_stacks:])
        return [[stack, count] for stack, count in kept], True, dropped_samples
    return [[stack, count] for stack, count in ordered], False, 0


@dataclass(frozen=True)
class CollectorSnapshot:
    """Thread-safe copy of cumulative counts from :class:`StreamCollector`."""

    total_samples: int
    stacks: list[list[Any]]
    truncated: bool
    dropped_samples: int
    failed_samples: int


class StreamCollector(Collector):
    """Tachyon ``Collector`` subclass that aggregates counts in memory safely.

    Designed to be passed to ``SampleProfiler.sample()`` running in a
    background thread while another thread periodically reads
    :meth:`get_snapshot`.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._counts: dict[str, int] = {}
        self._total_samples: int = 0
        self._failed_samples: int = 0

    def collect(self, stack_frames: Any, timestamps_us: Any = None) -> None:
        """Accumulate counts for each stack in ``stack_frames`` under a lock."""
        weight = len(timestamps_us) if timestamps_us else 1
        batch: list[str] = []
        for frames, thread_id in self._iter_stacks(stack_frames):
            batch.append(format_stack_string(frames, thread_id))
        if not batch:
            return
        with self._lock:
            counts = self._counts
            for stack_str in batch:
                counts[stack_str] = counts.get(stack_str, 0) + weight
            self._total_samples += weight * len(batch)

    def collect_failed_sample(self) -> None:
        """Track failed sample attempts reported by Tachyon."""
        with self._lock:
            self._failed_samples += 1

    def export(self, filename: str) -> bool:
        """Streaming collector does not write files directly."""
        return False

    def get_snapshot(self, *, max_stacks: int = 500) -> CollectorSnapshot:
        """Return a deterministic, optionally capped snapshot of counts."""
        with self._lock:
            counts_copy = dict(self._counts)
            total_samples = self._total_samples
            failed_samples = self._failed_samples

        stacks, truncated, dropped_samples = cap_and_sort_stacks(
            counts_copy, max_stacks=max_stacks
        )
        return CollectorSnapshot(
            total_samples=total_samples,
            stacks=stacks,
            truncated=truncated,
            dropped_samples=dropped_samples,
            failed_samples=failed_samples,
        )

    @property
    def total_samples(self) -> int:
        with self._lock:
            return self._total_samples
