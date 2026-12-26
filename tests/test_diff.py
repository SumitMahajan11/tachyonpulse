"""Tests for profiler.diff snapshot comparison CLI and library."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import sys

import pytest

from profiler.convert import convert_folded
from profiler.diff import (
    DiffError,
    classify_status,
    compute_function_metrics,
    diff_snapshots,
    format_diff,
    format_diff_folded,
    format_json,
    format_table,
)
from profiler.schema import Capture, Frame, Sample, save_capture

REPO_ROOT = Path(__file__).resolve().parent.parent
DAY16_BEFORE = REPO_ROOT / "benchmarks" / "results" / "day16-before.folded"
DAY16_AFTER = REPO_ROOT / "benchmarks" / "results" / "day16-after.folded"

_MISSING_REAL_REASON = (
    "Real Day 16 snapshots not found at benchmarks/results/day16-{before,after}.folded"
)
_require_day16 = pytest.mark.skipif(
    not (DAY16_BEFORE.exists() and DAY16_AFTER.exists()),
    reason=_MISSING_REAL_REASON,
)


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _run_cli(*args: str) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        [sys.executable, "-m", "profiler.diff", *args],
        cwd=REPO_ROOT,
        capture_output=True,
    )


@_require_day16
def test_self_diff_zero_deltas_and_all_unchanged() -> None:
    result = diff_snapshots(DAY16_BEFORE, DAY16_BEFORE)
    assert result.rows
    for row in result.rows:
        assert row.before == row.after
        assert row.delta == 0
        assert row.delta_share_pp == 0.0
        assert row.rel_change_pct == 0.0
        assert row.status == "unchanged"


@_require_day16
def test_swap_negates_deltas_and_swaps_statuses() -> None:
    ab = diff_snapshots(DAY16_BEFORE, DAY16_AFTER)
    ba = diff_snapshots(DAY16_AFTER, DAY16_BEFORE)

    map_ab = {r.function: r for r in ab.rows}
    map_ba = {r.function: r for r in ba.rows}
    assert set(map_ab.keys()) == set(map_ba.keys())

    swap_status = {
        "new": "removed",
        "removed": "new",
        "regressed": "improved",
        "improved": "regressed",
        "unchanged": "unchanged",
    }
    for fn, r_ab in map_ab.items():
        r_ba = map_ba[fn]
        assert r_ba.before == r_ab.after
        assert r_ba.after == r_ab.before
        assert r_ba.delta == -r_ab.delta
        assert r_ba.delta_share_pp == pytest.approx(-r_ab.delta_share_pp, abs=1e-12)
        assert r_ba.status == swap_status[r_ab.status]


@_require_day16
def test_self_shares_sum_to_100() -> None:
    result = diff_snapshots(DAY16_BEFORE, DAY16_AFTER, by="self")
    before_sum = sum(r.before_share_pct for r in result.rows)
    after_sum = sum(r.after_share_pct for r in result.rows)
    assert before_sum == pytest.approx(100.0, abs=1e-9)
    assert after_sum == pytest.approx(100.0, abs=1e-9)
    assert not result.time_available
    assert "not available" in result.time_note.lower()


@_require_day16
@pytest.mark.parametrize("fmt", ["table", "json", "folded"])
def test_cli_deterministic_bytes_sha256(fmt: str) -> None:
    run1 = _run_cli(str(DAY16_BEFORE), str(DAY16_AFTER), "--format", fmt)
    run2 = _run_cli(str(DAY16_BEFORE), str(DAY16_AFTER), "--format", fmt)
    assert run1.returncode == 0
    assert run2.returncode == 0
    assert _sha256(run1.stdout) == _sha256(run2.stdout)
    assert b"\r" not in run1.stdout


@_require_day16
def test_real_day16_folded_output_format_and_ordering() -> None:
    result = diff_snapshots(DAY16_BEFORE, DAY16_AFTER)
    text = format_diff_folded(result)
    assert "\r" not in text
    assert text.endswith("\n")
    lines = text.splitlines()
    stacks: list[str] = []
    for line in lines:
        parts = line.rsplit(None, 2)
        assert len(parts) == 3
        stack, b_str, a_str = parts
        assert b_str.isdigit()
        assert a_str.isdigit()
        stacks.append(stack)
    assert stacks == sorted(stacks)


@_require_day16
def test_folded_and_capture_match_numbers(tmp_path: Path) -> None:
    cap_before = convert_folded(DAY16_BEFORE, rate_hz=100, duration_s=5.0)
    cap_after = convert_folded(DAY16_AFTER, rate_hz=100, duration_s=5.0)
    p_before = save_capture(tmp_path / "before.jsonl", cap_before)
    p_after = save_capture(tmp_path / "after.jsonl", cap_after)

    res_folded = diff_snapshots(DAY16_BEFORE, DAY16_AFTER)
    res_capture = diff_snapshots(p_before, p_after)

    assert not res_folded.time_available
    assert res_capture.time_available
    assert "samples / rate_hz * 1000" in res_capture.time_note

    assert len(res_folded.rows) == len(res_capture.rows)
    for rf, rc in zip(res_folded.rows, res_capture.rows):
        assert rf.function == rc.function
        assert rf.before == rc.before
        assert rf.after == rc.after
        assert rf.delta == rc.delta
        assert rf.delta_share_pp == pytest.approx(rc.delta_share_pp, abs=1e-12)
        assert rf.status == rc.status
        assert rc.before_ms == pytest.approx(rc.before / 100 * 1000.0, abs=1e-9)
        assert rc.after_ms == pytest.approx(rc.after / 100 * 1000.0, abs=1e-9)


@_require_day16
def test_real_day16_json_and_table_content() -> None:
    res = diff_snapshots(DAY16_BEFORE, DAY16_AFTER)
    table = format_table(res, top=10)
    assert "main.py:block" in table
    assert "windows_events.py:IocpProactor._poll" in table

    payload = json.loads(format_json(res))
    assert payload["time_available"] is False
    assert payload["before"]["total_samples"] == res.before_meta.total_samples
    assert payload["after"]["total_samples"] == res.after_meta.total_samples
    by_fn = {r["function"]: r for r in payload["rows"]}
    assert by_fn["main.py:block"]["status"] == "new"


# ---------------------------------------------------------------------------
# SYNTHETIC fixtures for edge cases only
# ---------------------------------------------------------------------------


def test_synthetic_cumulative_counts_recursion_once_per_stack() -> None:
    """SYNTHETIC: recursive function appearing 3 times in one stack counts once."""
    counts = {
        "a.py:main;r.py:recurse;r.py:recurse;r.py:recurse;b.py:leaf": 10,
        "a.py:main;b.py:leaf": 5,
    }
    cum = compute_function_metrics(counts, by="cumulative")
    assert cum["r.py:recurse"] == 10
    assert cum["a.py:main"] == 15
    assert cum["b.py:leaf"] == 15

    self_m = compute_function_metrics(counts, by="self")
    assert self_m == {"b.py:leaf": 15}


def test_synthetic_thresholds_change_statuses(tmp_path: Path) -> None:
    """SYNTHETIC: --min-delta-pct toggles regressed/improved vs unchanged."""
    before = tmp_path / "before.folded"
    after = tmp_path / "after.folded"
    before.write_text("app.py:a:1 50\napp.py:b:1 50\n", encoding="utf-8")
    after.write_text("app.py:a:1 52\napp.py:b:1 48\n", encoding="utf-8")

    strict = diff_snapshots(before, after, min_delta_pct=1.0)
    by_fn_strict = {r.function: r for r in strict.rows}
    assert by_fn_strict["app.py:a"].status == "regressed"
    assert by_fn_strict["app.py:b"].status == "improved"

    relaxed = diff_snapshots(before, after, min_delta_pct=3.0)
    by_fn_relaxed = {r.function: r for r in relaxed.rows}
    assert by_fn_relaxed["app.py:a"].status == "unchanged"
    assert by_fn_relaxed["app.py:b"].status == "unchanged"

    assert classify_status(0, 5, 100.0, 50.0) == "new"
    assert classify_status(5, 0, -100.0, 50.0) == "removed"


def test_synthetic_async_task_and_tid_normalization(tmp_path: Path) -> None:
    """SYNTHETIC: tid:N ignored and <task>:Task-N:0 normalized so task numbers do not diff."""
    before = tmp_path / "before.folded"
    after = tmp_path / "after.folded"
    before.write_text(
        "tid:101;<task>:Task-1:0;C:\\src\\app.py:work:10 10\n",
        encoding="utf-8",
    )
    after.write_text(
        "tid:202;<task>:Task-99:0;/opt/src/app.py:work:42 10\n",
        encoding="utf-8",
    )

    res = diff_snapshots(before, after, by="cumulative", by_line=False)
    for row in res.rows:
        assert row.status == "unchanged"
        assert row.delta == 0
    fns = {r.function for r in res.rows}
    assert "<task>:Task" in fns
    assert "app.py:work" in fns

    res_line = diff_snapshots(before, after, by="self", by_line=True)
    line_fns = {r.function for r in res_line.rows}
    assert line_fns == {"app.py:work:10", "app.py:work:42"}


def test_synthetic_schema_1_0_capture_supported(tmp_path: Path) -> None:
    """SYNTHETIC: normalized Capture schema 1.0 and 1.1 both load cleanly."""
    cap10 = Capture(
        schema_version="1.0",
        rate_hz=50,
        duration_s=2.0,
        samples=[Sample(frames=(Frame(file="x.py", function="fn", line=1),), weight=10)],
    )
    cap11 = Capture(
        schema_version="1.1",
        rate_hz=50,
        duration_s=2.0,
        samples=[Sample(frames=(Frame(file="x.py", function="fn", line=2),), weight=10)],
    )
    p10 = save_capture(tmp_path / "c10.jsonl", cap10)
    p11 = save_capture(tmp_path / "c11.jsonl", cap11)

    res = diff_snapshots(p10, p11)
    assert res.time_available
    assert res.rows[0].status == "unchanged"
    assert res.rows[0].before_ms == pytest.approx(200.0)


def test_synthetic_error_cases(tmp_path: Path) -> None:
    """SYNTHETIC: missing file, empty file, and raw Tachyon JSONL are rejected."""
    missing = tmp_path / "does-not-exist.folded"
    empty = tmp_path / "empty.folded"
    empty.write_text("", encoding="utf-8")
    valid = tmp_path / "valid.folded"
    valid.write_text("a.py:f:1 5\n", encoding="utf-8")
    raw_jsonl = tmp_path / "raw.jsonl"
    raw_jsonl.write_text(
        json.dumps({"type": "meta", "sample_interval_usec": 10000}) + "\n",
        encoding="utf-8",
    )

    with pytest.raises(FileNotFoundError):
        diff_snapshots(missing, valid)
    with pytest.raises(DiffError, match="empty"):
        diff_snapshots(empty, valid)
    with pytest.raises(DiffError, match="Raw Tachyon JSONL"):
        diff_snapshots(raw_jsonl, valid)

    proc_missing = _run_cli(str(missing), str(valid))
    assert proc_missing.returncode != 0
    assert b"error:" in proc_missing.stderr

    proc_raw = _run_cli(str(raw_jsonl), str(valid))
    assert proc_raw.returncode != 0
    assert b"Raw Tachyon JSONL" in proc_raw.stderr


def test_format_diff_invalid_format_raises() -> None:
    """SYNTHETIC: helper rejects unknown format strings."""
    with pytest.raises(ValueError, match="Unsupported format"):
        format_diff(None, fmt="xml")  # type: ignore[arg-type]
