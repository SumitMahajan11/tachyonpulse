import asyncio
import os
import time

from fastapi import FastAPI, Query

app = FastAPI(title="TachyonPulse Target Workload")

MAX_CPU_ITERATIONS = 5_000_000
MAX_BLOCK_MS = 1_000.0


def _read_default_int(env_name: str, fallback: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(env_name)
    if raw is None:
        return fallback
    try:
        value = int(raw)
    except ValueError:
        return fallback
    return max(minimum, min(maximum, value))


def _read_default_float(env_name: str, fallback: float, minimum: float, maximum: float) -> float:
    raw = os.getenv(env_name)
    if raw is None:
        return fallback
    try:
        value = float(raw)
    except ValueError:
        return fallback
    return max(minimum, min(maximum, value))


DEFAULT_CPU_ITERATIONS = _read_default_int("TARGET_CPU_ITERATIONS", 200_000, 1, MAX_CPU_ITERATIONS)
DEFAULT_BLOCK_MS = _read_default_float("TARGET_BLOCK_MS", 50.0, 1.0, MAX_BLOCK_MS)


def _cpu_burn(iterations: int) -> int:
    """Run a deterministic CPU-bound loop with bounded memory."""
    acc = 0
    for i in range(iterations):
        acc = (acc + (i * i + 3 * i)) % 1_000_003
    return acc


async def _transform_items(count: int = 100) -> dict[str, int | float]:
    """Simulate non-blocking async I/O followed by a lightweight data transform."""
    await asyncio.sleep(0.05)
    values = [i * i for i in range(count)]
    return {
        "count": len(values),
        "checksum": sum(values),
    }


@app.get("/health")
async def health() -> dict[str, str]:
    """Return service health status."""
    return {"status": "ok"}


@app.get("/work")
async def work() -> dict[str, object]:
    """Run non-blocking async work and return the result with elapsed time."""
    start = time.perf_counter()
    result = await _transform_items()
    elapsed_ms = round((time.perf_counter() - start) * 1000, 2)
    return {
        "result": result,
        "elapsed_ms": elapsed_ms,
    }


@app.get("/cpu")
async def cpu(
    iterations: int = Query(default=DEFAULT_CPU_ITERATIONS, ge=1, le=MAX_CPU_ITERATIONS),
) -> dict[str, int | float]:
    """Run a controlled CPU-bound loop and return checksum with elapsed time."""
    start = time.perf_counter()
    checksum = _cpu_burn(iterations)
    elapsed_ms = round((time.perf_counter() - start) * 1000, 2)
    return {
        "iterations": iterations,
        "checksum": checksum,
        "elapsed_ms": elapsed_ms,
    }


@app.get("/block")
async def block(
    duration_ms: float = Query(default=DEFAULT_BLOCK_MS, ge=1.0, le=MAX_BLOCK_MS),
) -> dict[str, float]:
    """Intentionally block the asyncio event loop using time.sleep()."""
    start = time.perf_counter()
    time.sleep(duration_ms / 1000.0)
    elapsed_ms = round((time.perf_counter() - start) * 1000, 2)
    return {
        "blocked_ms": duration_ms,
        "elapsed_ms": elapsed_ms,
    }
