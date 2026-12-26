# Snapshot Diff (`profiler.diff`)

Compare two profiling snapshots before and after a change to identify function-level shifts in CPU time share.

```powershell
python -m profiler.diff <before> <after> [options]
```

This command does not modify `python -m profiler <pid>` or `python -m profiler.aggregate`.

## Supported inputs

- Collapsed folded-stack files (`.folded`).
- Normalized `Capture` JSON Lines files (`.jsonl`), schema versions `1.0` and `1.1`.
- Raw Tachyon collector JSONL (`type` in `meta`, `string_table`, `frame_table`, `agg`, `end`) is rejected with the same error message as `profiler.aggregate` because it contains no full call stacks.

Input loading and validation reuse `profiler/aggregate.py` (with `drop_thread_ids=True, normalize_tasks=True`).

## Normalization rules

1. **Function key**: `<file basename>:<function>` by default (directory paths and line numbers dropped; both `/` and `\` separators handled). Pass `--by-line` to keep line numbers as `<file basename>:<function>:<line>`.
2. **Thread-root frames**: leading `tid:N` tokens are ignored.
3. **Async task frames**: `<task>:Task-N:0` tokens are normalized to `<task>:Task:0` (displayed as `<task>:Task` without `--by-line`, or `<task>:Task:0` with `--by-line`) so task numbering differences between runs do not create fake diffs.

## Metrics and time estimation

- **`self` (default)**: counts samples where the function is the leaf (last frame) of the stack. Shares sum to `100%` (within rounding) for each snapshot.
- **`cumulative`**: counts each distinct function appearing anywhere in a stack **at most once per stack**, even when recursive. Shares can sum to more than `100%`.
- **Share (%)**: `samples / total_samples * 100`, so snapshots with different durations or sample counts remain comparable.
- **Estimated CPU time (ms)**: computed **only** when both inputs are normalized `Capture` files with positive `rate_hz` and non-null `duration_s`:
  `estimated_ms = samples / rate_hz * 1000`
  For `.folded` inputs (or when either `Capture` lacks `rate_hz`/`duration_s`), only samples and shares are reported and the output explicitly states that time is not available.

## Columns and status rules

| Column | Meaning |
| --- | --- |
| `function` | Normalized function key (`<basename>:<function>` or with `:<line>`) |
| `before` | Sample count and share % in the baseline snapshot |
| `after` | Sample count and share % in the comparison snapshot |
| `delta` | `after - before` (samples) |
| `delta share` | `after_share_pct - before_share_pct` (percentage points, `pp`) |
| `rel change %` | `(delta_share_pp / before_share_pct) * 100`, or `n/a` when `before == 0` or `after == 0` |
| `status` | `new`, `removed`, `regressed`, `improved`, or `unchanged` |
| `before ms` / `after ms` / `delta ms` | Shown only when both inputs are `Capture` files with `rate_hz` and `duration_s` |

Status classification uses `--min-delta-pct` (default `1.0` percentage point):

- `before == 0` and `after > 0` → `new`
- `before > 0` and `after == 0` → `removed`
- `delta_share_pp >= min_delta_pct` → `regressed`
- `delta_share_pp <= -min_delta_pct` → `improved`
- otherwise → `unchanged`

## CLI options

- `--by self|cumulative` (default `self`)
- `--by-line` (keep line numbers in function keys)
- `--top N` (show only the top N rows; `0` shows all)
- `--format table|json|folded` (default `table`)
- `--min-delta-pct FLOAT` (default `1.0`)

The `folded` output is a differential folded file with one line per stack:

```text
<stack> <before_count> <after_count>
```

Lines are sorted ascending in Python `str` lexicographical (Unicode code-point) order (matching `profiler/aggregate.py`), UTF-8 encoded, with LF (`\n`) newlines only. All formats are byte-deterministic for identical inputs.

Exit codes: `0` on success, `1` for missing/unreadable/empty/unsupported/raw-JSONL inputs, `2` for invalid CLI argument values.

## Real Day 16 example

Two real 5 s captures at 100 Hz against `target_app`:

- **Before** (`benchmarks/results/day16-before.folded`, PID 4220, 34,626 bytes, 476 samples): loop hitting `/cpu?iterations=50000` (196 requests) and `/health` (195 requests).
- **After** (`benchmarks/results/day16-after.folded`, PID 25644, 10,836 bytes, 490 samples): loop hitting `/cpu?iterations=400000` (44 requests), `/health` (43 requests), and `/block` (43 requests, default 50 ms `time.sleep`).

```text
Snapshot diff (self, min-delta-pct=1.00 pp, by-line=False)
  before: benchmarks\results\day16-before.folded (476 samples, 31 stacks)
  after:  benchmarks\results\day16-after.folded (490 samples, 13 stacks)
  time:   Estimated CPU time (ms) is not available: both snapshots must be normalized Capture files with rate_hz and duration_s.

function                                                                                       before         after  delta  delta share  rel change %  status   
---------------------------------------------------------------------------------------  ------------  ------------  -----  -----------  ------------  ---------
main.py:block                                                                               0 (0.00%)  193 (39.39%)   +193    +39.39 pp           n/a  new      
windows_events.py:IocpProactor._poll                                                     254 (53.36%)  131 (26.73%)   -123    -26.63 pp        -49.9%  improved 
main.py:_cpu_burn                                                                        184 (38.66%)  154 (31.43%)    -30     -7.23 pp        -18.7%  improved 
windows_events.py:IocpProactor.send                                                         4 (0.84%)     1 (0.20%)     -3     -0.64 pp        -75.7%  unchanged
routing.py:request_response.<locals>.app.<locals>.app                                       3 (0.63%)     0 (0.00%)     -3     -0.63 pp           n/a  removed  
```

What this real data shows:

- `main.py:block` is **new** (`0 -> 193` samples, `+39.39 pp`).
- `windows_events.py:IocpProactor._poll` (idle event-loop wait) **fell** (`53.36% -> 26.73%`, `-26.63 pp`).
- `main.py:_cpu_burn` **fell in share** (`38.66% -> 31.43%`, `-7.23 pp`), even though each `/cpu` call ran 8× more iterations (`400000` vs `50000`). Because the sequential load generator spent ~39% of wall-clock time blocked in `/block`, total `/cpu` requests completed dropped from 196 to 44. This illustrates that shares measure relative distribution of samples, not absolute per-request speed.

## Limits

- **Shares compare relative cost, not absolute speed**: adding a large blocking or unrelated hotspot lowers every other function's share even if those functions got slower.
- **Sampling noise at small sample counts**: functions with 1–4 samples fluctuate heavily between runs (many appear as `new`/`removed` below `--min-delta-pct`).
- **No statistical significance test**: status labels use a fixed percentage-point threshold (`--min-delta-pct`), not a confidence interval or hypothesis test.
- **Wall-clock / blocking frames appear in self time**: in Python's sampling profiler, a synchronous `time.sleep` inside an async handler shows up as samples in `main.py:block`.
- **Line-number drift**: `--by-line` matches exact line numbers, so unrelated edits above a function can split it into `removed` + `new` entries.
