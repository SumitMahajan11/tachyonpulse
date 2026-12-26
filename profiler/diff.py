"""Compare two profiling snapshots and report function-level CPU-time changes.

Runnable as ``python -m profiler.diff <before> <after>``.
Does not modify ``python -m profiler <pid>`` or ``python -m profiler.aggregate``.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import math
from pathlib import Path, PureWindowsPath
import sys
from typing import Literal, Sequence

from profiler.aggregate import (
    NORMALIZED_TASK_TOKEN,
    TASK_TOKEN_RE,
    THREAD_TOKEN_RE,
    AggregationError,
    aggregate,
)
from profiler.schema import Capture

DiffMode = Literal["self", "cumulative"]
DiffFormat = Literal["table", "json", "folded"]
DiffStatus = Literal["new", "removed", "regressed", "improved", "unchanged"]

DEFAULT_MIN_DELTA_PCT = 1.0


class DiffError(ValueError):
    """Raised when a snapshot cannot be loaded or diffed."""


@dataclass(frozen=True)
class SnapshotMeta:
    """Metadata extracted from a snapshot input."""

    source: str
    kind: Literal["folded", "capture"]
    total_samples: int
    unique_stacks: int
    rate_hz: int | None = None
    duration_s: float | None = None
    schema_version: str | None = None

    @property
    def has_time(self) -> bool:
        return self.kind == "capture" and self.rate_hz is not None and self.rate_hz > 0 and self.duration_s is not None


@dataclass(frozen=True)
class LoadedSnapshot:
    """Normalized stack counts and metadata for one snapshot."""

    meta: SnapshotMeta
    stack_counts: dict[str, int]


@dataclass(frozen=True)
class DiffRow:
    """Function-level comparison row between before and after snapshots."""

    function: str
    before: int
    after: int
    delta: int
    before_share_pct: float
    after_share_pct: float
    delta_share_pp: float
    rel_change_pct: float | None
    status: DiffStatus
    before_ms: float | None = None
    after_ms: float | None = None
    delta_ms: float | None = None

    def to_dict(self, *, include_time: bool) -> dict[str, object]:
        payload: dict[str, object] = {
            "function": self.function,
            "before": self.before,
            "after": self.after,
            "delta": self.delta,
            "before_share_pct": round(self.before_share_pct, 4),
            "after_share_pct": round(self.after_share_pct, 4),
            "delta_share_pp": round(self.delta_share_pp, 4),
            "rel_change_pct": round(self.rel_change_pct, 4) if self.rel_change_pct is not None else None,
            "status": self.status,
        }
        if include_time:
            payload["before_ms"] = round(self.before_ms, 4) if self.before_ms is not None else None
            payload["after_ms"] = round(self.after_ms, 4) if self.after_ms is not None else None
            payload["delta_ms"] = round(self.delta_ms, 4) if self.delta_ms is not None else None
        return payload


@dataclass(frozen=True)
class DiffResult:
    """Complete result of comparing two profiling snapshots."""

    before_meta: SnapshotMeta
    after_meta: SnapshotMeta
    by: DiffMode
    by_line: bool
    min_delta_pct: float
    time_available: bool
    time_note: str
    rows: tuple[DiffRow, ...]
    stack_diffs: tuple[tuple[str, int, int], ...]


def _basename(file_path: str) -> str:
    """Extract file basename handling both Windows and POSIX separators."""
    # PureWindowsPath treats both '/' and '\\' as separators.
    name = PureWindowsPath(file_path).name
    return name if name else file_path


def normalize_frame_token(token: str, *, by_line: bool = False) -> str | None:
    """Normalize a single stack frame token to ``<basename>:<function>`` (or with ``:<line>``).

    - Thread-root tokens (``tid:N``) return ``None`` and are ignored.
    - Async task tokens (``<task>:Task-N:0``) are normalized to ``<task>:Task:0``
      (or ``<task>:Task`` when ``by_line=False``).
    """
    stripped = token.strip()
    if not stripped or THREAD_TOKEN_RE.match(stripped):
        return None
    if TASK_TOKEN_RE.match(stripped):
        stripped = NORMALIZED_TASK_TOKEN

    parts = stripped.rsplit(":", 2)
    if len(parts) == 3:
        file_part, func_part, line_part = parts
        base = _basename(file_part)
        if by_line:
            return f"{base}:{func_part}:{line_part}"
        return f"{base}:{func_part}"
    if len(parts) == 2:
        file_part, func_part = parts
        return f"{_basename(file_part)}:{func_part}"
    return stripped


def normalize_stack_for_diff(stack: str, *, by_line: bool = False) -> str | None:
    """Normalize a semicolon-delimited stack string for deterministic diffing."""
    normalized_frames: list[str] = []
    for raw_token in stack.split(";"):
        norm = normalize_frame_token(raw_token, by_line=by_line)
        if norm is not None:
            normalized_frames.append(norm)
    if not normalized_frames:
        return None
    return ";".join(normalized_frames)


def _read_capture_header(path: Path) -> tuple[str | None, int | None, float | None]:
    """Read schema_version, rate_hz, and duration_s from a normalized Capture header line."""
    with path.open("r", encoding="utf-8") as fh:
        for raw_line in fh:
            stripped = raw_line.strip()
            if not stripped:
                continue
            obj = json.loads(stripped)
            if isinstance(obj, dict) and obj.get("type") == "header":
                schema_version = obj.get("schema_version")
                rate_hz = obj.get("rate_hz")
                duration_s = obj.get("duration_s")
                return (
                    schema_version if isinstance(schema_version, str) else None,
                    rate_hz if isinstance(rate_hz, int) and not isinstance(rate_hz, bool) else None,
                    float(duration_s) if isinstance(duration_s, (int, float)) and not isinstance(duration_s, bool) else None,
                )
            break
    return None, None, None


def load_snapshot(source: str | Path | Capture, *, by_line: bool = False) -> LoadedSnapshot:
    """Load a ``.folded`` file, normalized Capture ``.jsonl`` file, or ``Capture`` object.

    Reuses ``profiler.aggregate.aggregate`` so raw Tachyon JSONL rejection and
    schema validation match ``python -m profiler.aggregate``.
    """
    if isinstance(source, Capture):
        result = aggregate([source], drop_thread_ids=True, normalize_tasks=True)
        label = "<capture>"
        kind: Literal["folded", "capture"] = "capture"
        schema_version = source.schema_version
        rate_hz = source.rate_hz
        duration_s = source.duration_s
    else:
        path = Path(source)
        if not path.exists():
            raise FileNotFoundError(f"Snapshot file does not exist: {path}")
        if not path.is_file():
            raise DiffError(f"Snapshot path is not a file: {path}")
        label = str(path)
        try:
            result = aggregate([path], drop_thread_ids=True, normalize_tasks=True)
        except OSError as exc:
            raise DiffError(f"Failed to read snapshot {path}: {exc}") from exc
        except AggregationError as exc:
            raise DiffError(str(exc)) from exc

        suffix = path.suffix.lower()
        if suffix == ".jsonl":
            kind = "capture"
            schema_version, rate_hz, duration_s = _read_capture_header(path)
        else:
            kind = "folded"
            schema_version = None
            rate_hz = None
            duration_s = None

    if result.stats.output_total == 0:
        raise DiffError(f"Snapshot file is empty (0 samples): {label}")

    normalized_counts: dict[str, int] = {}
    for stack, count in result.counts.items():
        norm_stack = normalize_stack_for_diff(stack, by_line=by_line)
        if norm_stack is None:
            continue
        normalized_counts[norm_stack] = normalized_counts.get(norm_stack, 0) + count

    total = sum(normalized_counts.values())
    if total == 0:
        raise DiffError(f"Snapshot file has no usable stack frames after normalization: {label}")

    meta = SnapshotMeta(
        source=label,
        kind=kind,
        total_samples=total,
        unique_stacks=len(normalized_counts),
        rate_hz=rate_hz,
        duration_s=duration_s,
        schema_version=schema_version,
    )
    return LoadedSnapshot(meta=meta, stack_counts=normalized_counts)


def compute_function_metrics(
    stack_counts: dict[str, int],
    *,
    by: DiffMode = "self",
) -> dict[str, int]:
    """Aggregate normalized stack counts to per-function sample counts.

    - ``self``: counts the leaf (last) frame of each stack.
    - ``cumulative``: counts each distinct function appearing anywhere in a stack
      at most ONCE per stack (handles recursion without double-counting).
    """
    fn_counts: dict[str, int] = {}
    for stack, count in stack_counts.items():
        frames = [f for f in stack.split(";") if f]
        if not frames:
            continue
        if by == "self":
            leaf = frames[-1]
            fn_counts[leaf] = fn_counts.get(leaf, 0) + count
        else:
            for fn in set(frames):
                fn_counts[fn] = fn_counts.get(fn, 0) + count
    return fn_counts


def classify_status(
    before: int,
    after: int,
    delta_share_pp: float,
    min_delta_pct: float,
) -> DiffStatus:
    """Classify a function's change status using percentage-point threshold."""
    if before == 0 and after > 0:
        return "new"
    if before > 0 and after == 0:
        return "removed"
    if delta_share_pp >= min_delta_pct:
        return "regressed"
    if delta_share_pp <= -min_delta_pct:
        return "improved"
    return "unchanged"


def diff_snapshots(
    before: str | Path | Capture,
    after: str | Path | Capture,
    *,
    by: DiffMode = "self",
    by_line: bool = False,
    min_delta_pct: float = DEFAULT_MIN_DELTA_PCT,
) -> DiffResult:
    """Compute a deterministic function-level and stack-level diff of two snapshots."""
    if by not in ("self", "cumulative"):
        raise ValueError(f"by must be 'self' or 'cumulative', got {by!r}")
    if not math.isfinite(min_delta_pct) or min_delta_pct < 0.0:
        raise ValueError(f"min_delta_pct must be a finite number >= 0, got {min_delta_pct!r}")

    snap_before = load_snapshot(before, by_line=by_line)
    snap_after = load_snapshot(after, by_line=by_line)

    fn_before = compute_function_metrics(snap_before.stack_counts, by=by)
    fn_after = compute_function_metrics(snap_after.stack_counts, by=by)

    total_before = snap_before.meta.total_samples
    total_after = snap_after.meta.total_samples

    time_available = snap_before.meta.has_time and snap_after.meta.has_time
    if time_available:
        time_note = "Estimated CPU time (ms) = samples / rate_hz * 1000"
    else:
        time_note = (
            "Estimated CPU time (ms) is not available: both snapshots must be "
            "normalized Capture files with rate_hz and duration_s."
        )

    all_fns = sorted(set(fn_before.keys()) | set(fn_after.keys()))
    rows: list[DiffRow] = []
    for fn in all_fns:
        b = fn_before.get(fn, 0)
        a = fn_after.get(fn, 0)
        delta = a - b
        b_share = (b / total_before) * 100.0
        a_share = (a / total_after) * 100.0
        delta_share_pp = a_share - b_share
        if b > 0 and a > 0 and b_share > 0.0:
            rel_change_pct: float | None = (delta_share_pp / b_share) * 100.0
        else:
            rel_change_pct = None
        status = classify_status(b, a, delta_share_pp, min_delta_pct)

        if time_available:
            assert snap_before.meta.rate_hz is not None
            assert snap_after.meta.rate_hz is not None
            b_ms: float | None = (b / snap_before.meta.rate_hz) * 1000.0
            a_ms: float | None = (a / snap_after.meta.rate_hz) * 1000.0
            d_ms: float | None = a_ms - b_ms
        else:
            b_ms = None
            a_ms = None
            d_ms = None

        rows.append(
            DiffRow(
                function=fn,
                before=b,
                after=a,
                delta=delta,
                before_share_pct=b_share,
                after_share_pct=a_share,
                delta_share_pp=delta_share_pp,
                rel_change_pct=rel_change_pct,
                status=status,
                before_ms=b_ms,
                after_ms=a_ms,
                delta_ms=d_ms,
            )
        )

    rows.sort(key=lambda r: (-abs(r.delta_share_pp), r.function))

    all_stacks = sorted(set(snap_before.stack_counts.keys()) | set(snap_after.stack_counts.keys()))
    stack_diffs = tuple(
        (stack, snap_before.stack_counts.get(stack, 0), snap_after.stack_counts.get(stack, 0))
        for stack in all_stacks
    )

    return DiffResult(
        before_meta=snap_before.meta,
        after_meta=snap_after.meta,
        by=by,
        by_line=by_line,
        min_delta_pct=min_delta_pct,
        time_available=time_available,
        time_note=time_note,
        rows=tuple(rows),
        stack_diffs=stack_diffs,
    )


def format_table(result: DiffResult, *, top: int = 0) -> str:
    """Render diff result as a deterministic aligned text table with LF newlines."""
    display_rows = result.rows[:top] if top > 0 else result.rows
    lines: list[str] = [
        f"Snapshot diff ({result.by}, min-delta-pct={result.min_delta_pct:.2f} pp, by-line={result.by_line})",
        f"  before: {result.before_meta.source} ({result.before_meta.total_samples} samples, {result.before_meta.unique_stacks} stacks)",
        f"  after:  {result.after_meta.source} ({result.after_meta.total_samples} samples, {result.after_meta.unique_stacks} stacks)",
        f"  time:   {result.time_note}",
        "",
    ]

    headers = ["function", "before", "after", "delta", "delta share", "rel change %", "status"]
    if result.time_available:
        headers.extend(["before ms", "after ms", "delta ms"])

    formatted_rows: list[list[str]] = []
    for row in display_rows:
        rel_str = "n/a" if row.rel_change_pct is None else f"{row.rel_change_pct:+.1f}%"
        cols = [
            row.function,
            f"{row.before} ({row.before_share_pct:.2f}%)",
            f"{row.after} ({row.after_share_pct:.2f}%)",
            f"{row.delta:+d}",
            f"{row.delta_share_pp:+.2f} pp",
            rel_str,
            row.status,
        ]
        if result.time_available:
            cols.extend(
                [
                    f"{row.before_ms:.1f}" if row.before_ms is not None else "n/a",
                    f"{row.after_ms:.1f}" if row.after_ms is not None else "n/a",
                    f"{row.delta_ms:+.1f}" if row.delta_ms is not None else "n/a",
                ]
            )
        formatted_rows.append(cols)

    widths = [len(h) for h in headers]
    for cols in formatted_rows:
        for idx, cell in enumerate(cols):
            if len(cell) > widths[idx]:
                widths[idx] = len(cell)

    def _fmt(cols: Sequence[str]) -> str:
        parts = [cols[0].ljust(widths[0])]
        for idx in range(1, len(cols)):
            if headers[idx] == "status":
                parts.append(cols[idx].ljust(widths[idx]))
            else:
                parts.append(cols[idx].rjust(widths[idx]))
        return "  ".join(parts)

    lines.append(_fmt(headers))
    lines.append("  ".join("-" * w for w in widths))
    for cols in formatted_rows:
        lines.append(_fmt(cols))

    if top > 0 and len(result.rows) > top:
        lines.append(f"\nShowing top {top} of {len(result.rows)} functions.")

    return "\n".join(lines) + "\n"


def format_json(result: DiffResult, *, top: int = 0) -> str:
    """Render diff result as deterministic UTF-8 JSON with LF newlines."""
    display_rows = result.rows[:top] if top > 0 else result.rows
    payload = {
        "by": result.by,
        "by_line": result.by_line,
        "min_delta_pct": result.min_delta_pct,
        "time_available": result.time_available,
        "time_note": result.time_note,
        "before": {
            "source": result.before_meta.source,
            "kind": result.before_meta.kind,
            "total_samples": result.before_meta.total_samples,
            "unique_stacks": result.before_meta.unique_stacks,
            "rate_hz": result.before_meta.rate_hz,
            "duration_s": result.before_meta.duration_s,
            "schema_version": result.before_meta.schema_version,
        },
        "after": {
            "source": result.after_meta.source,
            "kind": result.after_meta.kind,
            "total_samples": result.after_meta.total_samples,
            "unique_stacks": result.after_meta.unique_stacks,
            "rate_hz": result.after_meta.rate_hz,
            "duration_s": result.after_meta.duration_s,
            "schema_version": result.after_meta.schema_version,
        },
        "total_functions": len(result.rows),
        "rows": [row.to_dict(include_time=result.time_available) for row in display_rows],
    }
    return json.dumps(payload, indent=2, sort_keys=False) + "\n"


def format_diff_folded(result: DiffResult, *, top: int = 0) -> str:
    """Render differential folded stacks: ``<stack> <before_count> <after_count>``.

    Ordering rule matches ``profiler.aggregate.format_folded``: ascending Python
    ``str`` lexicographical (Unicode code-point) order, LF-only newlines, single
    trailing ``\\n`` for non-empty output.
    """
    items = list(result.stack_diffs)
    if top > 0 and len(items) > top:
        items.sort(key=lambda item: (-abs(item[2] - item[1]), item[0]))
        items = items[:top]
        items.sort(key=lambda item: item[0])
    if not items:
        return ""
    lines = [f"{stack} {b} {a}" for stack, b, a in items]
    return "\n".join(lines) + "\n"


def format_diff(result: DiffResult, *, fmt: DiffFormat = "table", top: int = 0) -> str:
    """Dispatch diff formatting to table, json, or folded."""
    if fmt == "table":
        return format_table(result, top=top)
    if fmt == "json":
        return format_json(result, top=top)
    if fmt == "folded":
        return format_diff_folded(result, top=top)
    raise ValueError(f"Unsupported format {fmt!r}; expected table, json, or folded")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m profiler.diff",
        description="Compare two profiling snapshots (.folded or normalized Capture .jsonl).",
    )
    parser.add_argument("before", type=Path, help="Baseline snapshot (.folded or normalized Capture .jsonl).")
    parser.add_argument("after", type=Path, help="Comparison snapshot (.folded or normalized Capture .jsonl).")
    parser.add_argument(
        "--by",
        choices=("self", "cumulative"),
        default="self",
        help="Attribution metric: 'self' (leaf frame) or 'cumulative' (anywhere in stack, once per stack). Default: self.",
    )
    parser.add_argument(
        "--by-line",
        action="store_true",
        help="Keep line numbers in function keys (<basename>:<function>:<line>).",
    )
    parser.add_argument(
        "--top",
        type=int,
        default=0,
        help="Show only the top N rows (0 = all).",
    )
    parser.add_argument(
        "--format",
        dest="output_format",
        choices=("table", "json", "folded"),
        default="table",
        help="Output format: table, json, or folded (default: table).",
    )
    parser.add_argument(
        "--min-delta-pct",
        type=float,
        default=DEFAULT_MIN_DELTA_PCT,
        help=f"Percentage-point threshold for regressed/improved vs unchanged (default: {DEFAULT_MIN_DELTA_PCT}).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.top < 0:
        print(f"error: --top must be >= 0, got {args.top}", file=sys.stderr)
        return 2
    if not math.isfinite(args.min_delta_pct) or args.min_delta_pct < 0.0:
        print(f"error: --min-delta-pct must be a finite number >= 0, got {args.min_delta_pct}", file=sys.stderr)
        return 2

    try:
        result = diff_snapshots(
            args.before,
            args.after,
            by=args.by,
            by_line=args.by_line,
            min_delta_pct=args.min_delta_pct,
        )
    except (DiffError, FileNotFoundError, ValueError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    rendered = format_diff(result, fmt=args.output_format, top=args.top)
    sys.stdout.buffer.write(rendered.encode("utf-8"))
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
