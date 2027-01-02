# TachyonPulse — 5-Minute Review Demo Workflow

Step-by-step live demo script for Windows 11 (`Python 3.15.3`, `.venv`, `Node v22.19.0`). Every command below was executed and verified in the Day 20 packaging session.

## Pre-flight (~15 s)

Confirm ports `8000` and `8765` are free and create a temp folder outside the repo (so generated captures and dumps never pollute git status):

```powershell
cd D:\Projects\TachyonPulse-repo
py -3.15 --version
Get-NetTCPConnection -LocalPort 8000,8765 -State Listen -ErrorAction SilentlyContinue
$demoDir = Join-Path $env:TEMP "tp_demo"
New-Item -ItemType Directory -Force -Path "$demoDir\dumps" | Out-Null
```

**What the reviewer should see:** `Python 3.15.3` and empty output from `Get-NetTCPConnection` (both ports free).

---

## Step 1 (~30 s) — Start `target_app` and note the real child PID

**Terminal 1:**

```powershell
cd D:\Projects\TachyonPulse-repo
.\.venv\Scripts\python.exe -m target_app.run
```

**What the reviewer should see:**

```text
Starting target_app (PID: <PID>)
INFO:     Started server process [<PID>]
INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)
```

Verify `/health` from **Terminal 2**:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" | ConvertTo-Json -Compress
```

Expected: `{"status":"ok"}`.

> **PID warning:** Always copy the `<PID>` printed by `target_app` itself (`Starting target_app (PID: <PID>)`), never the Windows `.venv` launcher wrapper PID.

---

## Step 2 (~45 s) — Profile via CLI (async-aware) while driving load

Replace `<PID>` with the real PID from Step 1.

**Terminal 2:**

```powershell
$demoDir = Join-Path $env:TEMP "tp_demo"
$job = Start-Job -ScriptBlock {
    param($out, $rpid)
    Set-Location "D:\Projects\TachyonPulse-repo"
    & .\.venv\Scripts\python.exe -m profiler $rpid --duration 3 --rate 100 --async-aware --output $out
} -ArgumentList "$demoDir\demo.folded", <PID>
1..6 | ForEach-Object {
    Invoke-RestMethod -Uri "http://127.0.0.1:8000/cpu?iterations=200000" | Out-Null
    Invoke-RestMethod -Uri "http://127.0.0.1:8000/block?duration_ms=50" | Out-Null
}
Wait-Job $job | Out-Null
Receive-Job $job
Remove-Job $job
Get-Content "$demoDir\demo.folded" -TotalCount 3
```

**What the reviewer should see:** Sample count near `300` (~`100 samples/sec`, `Error rate: 0.00`), collapsed stack output written to `$demoDir\demo.folded`, and folded lines containing `tid:<thread_id>;<task>:Task-N:0;...`.

---

## Step 3 (~45 s) — Aggregate and diff real folded snapshots

**Terminal 2:**

```powershell
.\.venv\Scripts\python.exe -m profiler.aggregate benchmarks\results\day16-before.folded -o "$demoDir\agg.folded" --top 5
.\.venv\Scripts\python.exe -m profiler.diff benchmarks\results\day16-before.folded benchmarks\results\day16-after.folded --top 10
```

**What the reviewer should see:**
- `aggregate`: `top 5 stacks (output total=476)` with deterministic counts (`253`, `164`, `20`, `4`, `3`).
- `diff`: `main.py:block` marked **`new`** (`0 (0.00%)` -> `193 (39.39%)`, `+39.39 pp`), `windows_events.py:IocpProactor._poll` marked **`improved`** (`53.36%` -> `26.73%`), and `main.py:_cpu_burn` marked **`improved`** in share (`38.66%` -> `31.43%`) even though each `/cpu` call ran 8x more iterations. Mention the relative-share caveat.

---

## Step 4 (~60 s) — Start live WebSocket server with blocker alerts and hang detection

**Terminal 2:**

```powershell
.\.venv\Scripts\python.exe -m profiler.server <PID> --port 8765 --interval 2.0 --rate 100 --detect-blockers --block-threshold-ms 20 --health-url http://127.0.0.1:8000/health --health-interval 1.0 --health-timeout 0.5 --health-failures 2 --dump-dir "$demoDir\dumps"
```

**What the reviewer should see:**

```text
Starting TachyonPulse stream server on ws://127.0.0.1:8765/ws for PID <PID> (rate=100Hz, interval=2.0s, async_aware=False, max_stacks=500)
```

> Note: `--health-failures 2` overrides the server default (`3`) so a 5-second `/hang` triggers quickly during the live demo.

---

## Step 5 (~60 s) — Open dashboard, connect live stream, and show Alerts

**Terminal 4:**

```powershell
cd D:\Projects\TachyonPulse-repo\dashboard
npm run dev
```

Open `http://127.0.0.1:5173`:
1. Click **Live stream** in the left sidebar.
2. Confirm URL is `ws://127.0.0.1:8765/ws` and click **Connect**.
3. Show the **Flamegraph** refreshing every `2.0 s` (`next refresh in Ns`), plus **Pause / Resume** and **Refresh now**.

**Terminal 3** — drive `/cpu` and `/block` load (press Ctrl+C to stop when done):

```powershell
while ($true) {
    Invoke-RestMethod -Uri "http://127.0.0.1:8000/cpu?iterations=250000" | Out-Null
    Invoke-RestMethod -Uri "http://127.0.0.1:8000/block?duration_ms=50" | Out-Null
}
```

**What the reviewer should see:** Unread badge incrementing on the **Alerts** tab. Click **Alerts** to show `ELEVATED` `block` (`main.py:93`) alerts (~`50–60 ms`). Note that `/cpu` may also appear if it exceeds `20 ms`.

---

## Step 6 (~45 s) — Trigger a one-shot hung-process stack dump

Stop the load loop in Terminal 3 (Ctrl+C), then run:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8000/hang?duration_ms=5000"
```

**What the reviewer should see:** Within ~2 seconds (2 consecutive failed health probes), a red **Hung process detected** banner and a **`HUNG DUMP`** row appear in the **Alerts** tab showing the PID, thread count, async task count, and saved `.txt` dump path (with **Copy path**). The target process is never killed, paused, or signaled; `/hang` returns cleanly after ~5 seconds.

Fallback screenshot: `reports/final/screenshots/alerts-tab.png`.

---

## Step 7 (~15 s) — Teardown

1. Stop Terminal 4 (Vite), Terminal 3 (load loop), Terminal 2 (`profiler.server`), and Terminal 1 (`target_app`) with `Ctrl+C`.
2. Confirm both ports are free:

```powershell
Get-NetTCPConnection -LocalPort 8000,8765 -State Listen -ErrorAction SilentlyContinue
```

---

## Recovery (If Something Goes Wrong)

- **Port `8000` or `8765` already in use:**
  ```powershell
  Get-NetTCPConnection -LocalPort 8000,8765 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalPort,OwningProcess
  # Stop only the PID you recognize from this session:
  Stop-Process -Id <PID> -Force
  ```
- **Wrong PID (`Failed to find the PyRuntime section`):** You passed the Windows `.venv` launcher wrapper PID instead of the child Python PID. Check Terminal 1 for `Starting target_app (PID: <PID>)` and re-run `profiler` or `profiler.server` with that exact PID.
- **Dashboard stuck on `disconnected` / `error` / origin rejected:**
  1. Confirm `profiler.server` is running via `Invoke-RestMethod http://127.0.0.1:8765/health`.
  2. Confirm the browser URL is an allowlisted origin (`http://127.0.0.1:5173`, `http://localhost:5173`, or `http://127.0.0.1:4173`). Any other origin is closed with code `1008`.
  3. Confirm the Live stream input matches `ws://127.0.0.1:8765/ws` and click **Connect**.
- **No blocker alerts appearing:** Verify `--detect-blockers` was passed to `profiler.server`, check that `--block-threshold-ms 20` is below the `/block` duration (`50 ms`), and inspect the JSONL log created under `benchmarks/results/blockers-live-<PID>-*.jsonl`.
- **No `hung_dump` after `/hang`:** With default `--health-failures 3` and `--health-interval 2.0`, a 5-second `/hang` may recover before 3 failures finish. Pass `--health-failures 2 --health-interval 1.0 --health-timeout 0.5` or increase `?duration_ms=8000` (max `15000`).
