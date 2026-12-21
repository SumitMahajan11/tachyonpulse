"""Tests for profiler.cli argument parsing, PID validation, and error handling."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from profiler.cli import main


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    """Run `python -m profiler ...` in a subprocess and capture output."""
    return subprocess.run(
        [sys.executable, "-m", "profiler", *args],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )


def test_help_displays_usage_and_options() -> None:
    proc = _run_cli("--help")
    assert proc.returncode == 0
    assert "usage: python -m profiler" in proc.stdout
    for expected in ("pid", "--duration", "--rate", "--async-aware", "--output"):
        assert expected in proc.stdout


@pytest.mark.parametrize("bad_pid", ["abc", "12.5", "1a"])
def test_non_integer_pid_rejected(bad_pid: str) -> None:
    proc = _run_cli(bad_pid)
    assert proc.returncode != 0
    assert "must be a positive integer" in proc.stderr
    assert "Traceback" not in proc.stderr


@pytest.mark.parametrize("bad_pid", ["0", "-1", "-42"])
def test_zero_or_negative_pid_rejected(bad_pid: str) -> None:
    proc = _run_cli(bad_pid)
    assert proc.returncode != 0
    assert "must be a positive integer greater than 0" in proc.stderr
    assert "Traceback" not in proc.stderr


def test_nonexistent_pid_rejected_without_traceback() -> None:
    proc = _run_cli("99999999")
    assert proc.returncode != 0
    assert "does not exist or has already exited" in proc.stderr
    assert "Traceback" not in proc.stderr


def test_exited_subprocess_pid_rejected_without_traceback() -> None:
    short_lived = subprocess.Popen([sys.executable, "-c", "pass"])
    short_lived.wait(timeout=5)
    exited_pid = short_lived.pid

    proc = _run_cli(str(exited_pid))
    assert proc.returncode != 0
    assert "does not exist or has already exited" in proc.stderr
    assert "Traceback" not in proc.stderr


def test_own_pid_rejected(capsys: pytest.CaptureFixture[str]) -> None:
    own_pid = os.getpid()
    exit_code = main([str(own_pid)])
    captured = capsys.readouterr()

    assert exit_code != 0
    assert "cannot profile the profiler CLI's own process" in captured.err
    assert "Traceback" not in captured.err


@pytest.mark.parametrize(
    "bad_args",
    [
        ["--duration", "0"],
        ["--duration", "-5"],
        ["--duration", "9999"],
        ["--duration", "nan"],
        ["--rate", "0"],
        ["--rate", "-1"],
        ["--rate", "50000"],
        ["--output", "   "],
    ],
)
def test_invalid_options_rejected(bad_args: list[str]) -> None:
    proc = _run_cli("12345", *bad_args)
    assert proc.returncode != 0
    assert "Traceback" not in proc.stderr


def test_output_directory_rejected(tmp_path: Path) -> None:
    proc = _run_cli("12345", "--output", str(tmp_path))
    assert proc.returncode != 0
    assert "existing directory" in proc.stderr
    assert "Traceback" not in proc.stderr


def test_valid_pid_with_live_subprocess(tmp_path: Path) -> None:
    target = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import asyncio; print('ready', flush=True); asyncio.run(asyncio.sleep(30))",
        ],
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert target.stdout is not None
        assert target.stdout.readline().strip() == "ready"
        out_file = tmp_path / "profile.folded"
        proc = _run_cli(
            str(target.pid),
            "--duration",
            "0.5",
            "--rate",
            "100",
            "--async-aware",
            "--output",
            str(out_file),
        )
        assert proc.returncode == 0
        assert f"Saved raw samples for PID {target.pid}" in proc.stdout
        assert proc.stderr == ""
        assert out_file.exists()
        assert out_file.stat().st_size > 0
    finally:
        target.terminate()
        target.wait(timeout=5)
