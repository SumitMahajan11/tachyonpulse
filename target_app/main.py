import asyncio
import time

from fastapi import FastAPI

app = FastAPI(title="TachyonPulse Target Workload")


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
