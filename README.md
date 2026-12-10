# TachyonPulse

### Zero-Overhead Production Async & Thread Profiler

TachyonPulse is a Python profiling and observability tool designed to investigate performance bottlenecks in running Python services, especially applications combining asyncio and multi-threading.

## Project Overview

The goal is to attach to running Python processes, collect thread and asynchronous task stack samples, detect event-loop blockers, compare profiling snapshots, and visualize performance through a live APM dashboard.

## Core Modules

1. **External Sampler Engine**
   - Attach to running Python processes using their PID.
   - Capture OS thread stacks and asyncio task information.

2. **Event-Loop Blocker Detector**
   - Use sys.monitoring.
   - Identify coroutines that block the event loop beyond a configurable threshold.

3. **Differential Flamegraph Compiler**
   - Aggregate stack samples.
   - Compare profiling snapshots.
   - Highlight performance regressions.

4. **Live APM Dashboard**
   - React-based dashboard with D3 flamegraphs.
   - Real-time updates through WebSockets.
   - Display profiling results and hung-process thread dumps.

## Technology Stack

- Python 3.15 and Tachyon profiler
- sys.monitoring
- FastAPI and asyncio
- Rust (for performance-critical components)
- React
- D3-Flamegraph
- WebSockets

## Development Status

Repository initialized. Implementation and testing are pending.

## Project Roadmap

- Week 1: PID attachment engine and target workload simulator.
- Week 2: Async-aware stack walking and flamegraph UI.
- Week 3: Differential profiling and live WebSocket streaming.
- Week 4: Hung-process snapshots, alerts, filtering and HTML reports.

---

**Project:** TachyonPulse  
**Organization:** Infotact Solutions
