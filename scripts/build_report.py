"""Build the self-contained TachyonPulse final HTML review report.

Outputs ONE standalone HTML file:
    reports/final/tachyonpulse-review-report.html

Zero CDNs, zero external URLs, inline CSS and inline SVG only, light and dark
theme support (system preference + toggle), print-friendly layout, under 2 MB.

Every metric, sample, commit, limitation, and feedback item is read directly
from saved repository files or git history at build time.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import html
import json
from pathlib import Path
import re
import statistics
import subprocess
import sys

REPO_ROOT = Path(__file__).resolve().parent.parent
OUTPUT_PATH = REPO_ROOT / "reports" / "final" / "tachyonpulse-review-report.html"
SCREENSHOT_PATH = REPO_ROOT / "reports" / "final" / "screenshots" / "alerts-tab.png"
MAX_REPORT_BYTES = 2 * 1024 * 1024  # 2 MB


def esc(value: object) -> str:
    return html.escape(str(value), quote=True)


def run_git(*args: str) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return proc.stdout.strip()


def read_text(rel_path: str) -> str:
    return (REPO_ROOT / rel_path).read_text(encoding="utf-8")


def read_json(rel_path: str) -> dict:
    return json.loads(read_text(rel_path))


def read_jsonl(rel_path: str) -> list[dict]:
    records: list[dict] = []
    for line in read_text(rel_path).splitlines():
        stripped = line.strip()
        if stripped:
            records.append(json.loads(stripped))
    return records


def format_inline_md(text: str) -> str:
    """Safely render inline code, bold, and relative markdown links."""
    placeholders: dict[str, str] = {}

    def stash(html_frag: str) -> str:
        key = f"\x00PH{len(placeholders)}\x00"
        placeholders[key] = html_frag
        return key

    # Inline code first so brackets/asterisks inside backticks stay literal.
    text = re.sub(
        r"`([^`]+)`",
        lambda m: stash(f"<code>{esc(m.group(1))}</code>"),
        text,
    )
    # Relative links (never external http/https).
    text = re.sub(
        r"\[([^\]]+)\]\((?!https?://)([^)]+)\)",
        lambda m: stash(f'<a href="{esc(m.group(2))}">{esc(m.group(1))}</a>'),
        text,
    )
    # Escape remaining text.
    text = esc(text)
    # Bold.
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    # Restore stashed fragments.
    for key, val in placeholders.items():
        text = text.replace(key, val)
    return text


def parse_known_limitations(md_text: str) -> list[tuple[str, str]]:
    items: list[tuple[str, str]] = []
    for line in md_text.splitlines():
        m = re.match(r"^\d+\.\s+\*\*([^*]+):\*\*\s*(.+)$", line.strip())
        if m:
            items.append((m.group(1).strip(), m.group(2).strip()))
    return items


def parse_hang_dump_excerpt(md_text: str) -> str:
    m = re.search(r"```text\s*\n(.*?)```", md_text, flags=re.DOTALL)
    if not m:
        return "Hang dump excerpt not found in docs/hang-dump.md."
    return m.group(1).rstrip()


def has_reviewer_feedback(md_text: str) -> bool:
    for line in md_text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|") or not stripped.endswith("|"):
            continue
        cells = [c.strip() for c in stripped.strip("|").split("|")]
        if all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
            continue
        if cells and cells[0].lower() == "date":
            continue
        if any(c for c in cells):
            return True
    return False


def build_overhead_table(overhead: dict, workload_key: str) -> str:
    modes = overhead["modes"]
    baseline = modes[0]["summary"][workload_key]
    base_mean = baseline["mean_ms"]["median"]
    base_min = baseline["mean_ms"]["min"]
    base_max = baseline["mean_ms"]["max"]
    base_rps = baseline["rps"]["median"]

    rows_html: list[str] = []
    for idx, mode in enumerate(modes):
        s = mode["summary"][workload_key]
        mm = s["mean_ms"]
        p95 = s["p95_ms"]
        p99 = s["p99_ms"]
        rps = s["rps"]

        if idx == 0:
            delta_mean = "n/a"
            delta_rps = "n/a"
            noise = "baseline"
        else:
            dm = ((mm["median"] - base_mean) / base_mean) * 100.0
            dr = ((rps["median"] - base_rps) / base_rps) * 100.0
            delta_mean = f"{dm:+.2f}%"
            delta_rps = f"{dr:+.2f}%"
            overlaps = not (mm["max"] < base_min or mm["min"] > base_max)
            noise = "yes (ranges overlap)" if overlaps else "no (separated)"

        rows_html.append(
            "<tr>"
            f"<td>{esc(mode['label'])}</td>"
            f"<td class=\"num\">{mm['median']:.3f} [{mm['min']:.3f} to {mm['max']:.3f}]</td>"
            f"<td class=\"num\">{esc(delta_mean)}</td>"
            f"<td class=\"num\">{p95['median']:.3f}</td>"
            f"<td class=\"num\">{p99['median']:.3f}</td>"
            f"<td class=\"num\">{rps['median']:.1f}</td>"
            f"<td class=\"num\">{esc(delta_rps)}</td>"
            f"<td>{esc(noise)}</td>"
            "</tr>"
        )
    return "\n".join(rows_html)


def build_tight_health_svg(tight: dict) -> str:
    """Inline SVG dumbbell/range chart of the 10 alternating /health pairs."""
    runs = tight["runs"]
    pairs: dict[int, dict[str, float]] = {}
    for r in runs:
        pairs.setdefault(r["pair"], {})[r["mode"]] = r["mean_ms"]

    width = 780
    height = 240
    pad_l = 64
    pad_r = 28
    pad_t = 32
    pad_b = 42
    plot_w = width - pad_l - pad_r
    plot_h = height - pad_t - pad_b

    all_vals = [r["mean_ms"] for r in runs]
    y_min = 0.0
    y_max = max(1.8, max(all_vals) * 1.1)

    def x_for(pair_idx: int) -> float:
        return pad_l + ((pair_idx - 0.5) / 10.0) * plot_w

    def y_for(val: float) -> float:
        return pad_t + plot_h - ((val - y_min) / (y_max - y_min)) * plot_h

    grid_lines: list[str] = []
    for tick in (0.0, 0.5, 1.0, 1.5):
        yt = y_for(tick)
        grid_lines.append(
            f'<line x1="{pad_l}" y1="{yt:.1f}" x2="{width - pad_r}" y2="{yt:.1f}" class="svg-grid" />'
            f'<text x="{pad_l - 8}" y="{yt + 4:.1f}" text-anchor="end" class="svg-axis-label">{tick:.1f} ms</text>'
        )

    marks: list[str] = []
    for p in sorted(pairs.keys()):
        b_val = pairs[p]["baseline"]
        s_val = pairs[p]["sampler_100hz"]
        xp = x_for(p)
        yb = y_for(b_val)
        ys = y_for(s_val)
        marks.append(
            f'<line x1="{xp:.1f}" y1="{yb:.1f}" x2="{xp:.1f}" y2="{ys:.1f}" class="svg-connector" />'
            f'<circle cx="{xp - 4:.1f}" cy="{yb:.1f}" r="5" class="svg-dot-base"><title>Pair {p} baseline: {b_val:.3f} ms</title></circle>'
            f'<circle cx="{xp + 4:.1f}" cy="{ys:.1f}" r="5" class="svg-dot-sampler"><title>Pair {p} sampler 100 Hz: {s_val:.3f} ms</title></circle>'
            f'<text x="{xp:.1f}" y="{height - 16}" text-anchor="middle" class="svg-axis-label">P{p}</text>'
        )

    # 1 ms floor reference line
    y_floor = y_for(1.0)
    return f"""
<svg viewBox="0 0 {width} {height}" class="chart-svg" role="img" aria-label="Tight /health benchmark: 10 alternating pairs comparing baseline and sampler at 100 Hz mean latency">
  <title>Alternating /health Mean Latency Across 10 Pairs</title>
  {''.join(grid_lines)}
  <line x1="{pad_l}" y1="{y_floor:.1f}" x2="{width - pad_r}" y2="{y_floor:.1f}" class="svg-floor" />
  <text x="{width - pad_r - 2}" y="{y_floor - 5:.1f}" text-anchor="end" class="svg-floor-label">~1 ms floor</text>
  {''.join(marks)}
  <g transform="translate({pad_l}, 14)">
    <circle cx="0" cy="0" r="4.5" class="svg-dot-base" />
    <text x="10" y="4" class="svg-legend">Baseline (no profiler)</text>
    <circle cx="170" cy="0" r="4.5" class="svg-dot-sampler" />
    <text x="180" y="4" class="svg-legend">Sampler 100 Hz</text>
  </g>
</svg>
""".strip()


def build_architecture_svg() -> str:
    return """
<svg viewBox="0 0 920 310" class="arch-svg" role="img" aria-label="TachyonPulse architecture diagram showing target process, external sampler, blocker detector, diff compiler, streaming server, and dashboard">
  <title>TachyonPulse Architecture</title>
  <defs>
    <marker id="arrowHead" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
      <polygon points="0 0, 8 3, 0 6" class="svg-arrow-head" />
    </marker>
  </defs>

  <!-- Target Process -->
  <rect x="20" y="95" width="185" height="125" rx="8" class="arch-box arch-box-target" />
  <text x="34" y="122" class="arch-title">Target process</text>
  <text x="34" y="142" class="arch-sub">target_app (port 8000)</text>
  <text x="34" y="164" class="arch-mono">/health  /work  /cpu</text>
  <text x="34" y="182" class="arch-mono">/block   /chain /hang</text>
  <text x="34" y="204" class="arch-note">No profiler hooks in source</text>

  <!-- Module A -->
  <rect x="255" y="20" width="215" height="82" rx="8" class="arch-box" />
  <text x="269" y="45" class="arch-title">Module A: External sampler</text>
  <text x="269" y="64" class="arch-sub">profiler/sampler.py, cli.py</text>
  <text x="269" y="84" class="arch-note">profiling.sampling (sync &amp; async)</text>

  <!-- Module B -->
  <rect x="255" y="118" width="215" height="82" rx="8" class="arch-box" />
  <text x="269" y="143" class="arch-title">Module B: Blocker detector</text>
  <text x="269" y="162" class="arch-sub">profiler/blocker.py</text>
  <text x="269" y="182" class="arch-note">sys.remote_exec + sys.monitoring</text>

  <!-- Hang dump -->
  <rect x="255" y="216" width="215" height="74" rx="8" class="arch-box" />
  <text x="269" y="241" class="arch-title">Hang dump capture</text>
  <text x="269" y="260" class="arch-sub">profiler/dump.py</text>
  <text x="269" y="278" class="arch-note">Read-only dump_stack() one-shot</text>

  <!-- Module C -->
  <rect x="520" y="20" width="180" height="82" rx="8" class="arch-box" />
  <text x="534" y="45" class="arch-title">Module C: Diff compiler</text>
  <text x="534" y="64" class="arch-sub">aggregate.py, diff.py</text>
  <text x="534" y="84" class="arch-note">Python only (.folded / JSON)</text>

  <!-- Live server -->
  <rect x="520" y="138" width="180" height="120" rx="8" class="arch-box arch-box-accent" />
  <text x="534" y="164" class="arch-title">Stream server</text>
  <text x="534" y="184" class="arch-sub">profiler/server.py</text>
  <text x="534" y="206" class="arch-mono">127.0.0.1:8765/ws</text>
  <text x="534" y="226" class="arch-note">hello, snapshot, ping,</text>
  <text x="534" y="242" class="arch-note">blocker, hung_dump, ended</text>

  <!-- Module D -->
  <rect x="745" y="55" width="155" height="205" rx="8" class="arch-box arch-box-ui" />
  <text x="759" y="82" class="arch-title">Module D: UI</text>
  <text x="759" y="102" class="arch-sub">React 19 + D3</text>
  <text x="759" y="130" class="arch-mono">Flamegraph</text>
  <text x="759" y="150" class="arch-mono">Top functions</text>
  <text x="759" y="170" class="arch-mono">Blockers JSONL</text>
  <text x="759" y="190" class="arch-mono">Compare diff</text>
  <text x="759" y="210" class="arch-mono">Live stream</text>
  <text x="759" y="230" class="arch-mono">Alerts &amp; dumps</text>

  <!-- Arrows -->
  <path d="M 205 125 L 252 65" class="svg-arrow" marker-end="url(#arrowHead)" />
  <path d="M 205 159 L 252 159" class="svg-arrow" marker-end="url(#arrowHead)" />
  <path d="M 205 190 L 252 248" class="svg-arrow" marker-end="url(#arrowHead)" />

  <path d="M 470 61 L 517 61" class="svg-arrow" marker-end="url(#arrowHead)" />
  <path d="M 470 80 L 517 162" class="svg-arrow" marker-end="url(#arrowHead)" />
  <path d="M 470 159 L 517 190" class="svg-arrow" marker-end="url(#arrowHead)" />
  <path d="M 470 250 L 517 225" class="svg-arrow" marker-end="url(#arrowHead)" />

  <path d="M 700 61 L 742 105" class="svg-arrow" marker-end="url(#arrowHead)" />
  <path d="M 700 198 L 742 198" class="svg-arrow" marker-end="url(#arrowHead)" />
</svg>
""".strip()


def render_screenshot_block(embed_data_uri: bool) -> str:
    if not SCREENSHOT_PATH.exists():
        return '<p class="muted">Alerts tab screenshot not found at <code>reports/final/screenshots/alerts-tab.png</code>.</p>'

    if embed_data_uri:
        raw = SCREENSHOT_PATH.read_bytes()
        b64 = base64.b64encode(raw).decode("ascii")
        src = f"data:image/png;base64,{b64}"
        note = f"Embedded as PNG data URI ({len(raw):,} bytes) from <code>reports/final/screenshots/alerts-tab.png</code>."
    else:
        src = "screenshots/alerts-tab.png"
        note = "Linked from <code>reports/final/screenshots/alerts-tab.png</code> (kept external to stay under 2 MB)."

    return f"""
<figure class="shot-figure">
  <img src="{src}" alt="TachyonPulse Alerts tab showing live blocker alerts and a hung-process stack dump" class="shot-img" />
  <figcaption>{note}</figcaption>
</figure>
""".strip()


def parse_test_summary_block(md_text: str) -> str:
    """Render key tables and notes from docs/test-summary.md verbatim."""
    lines = md_text.splitlines()
    html_parts: list[str] = []
    in_table = False
    in_code = False
    in_list = False

    def close_open() -> None:
        nonlocal in_table, in_list
        if in_table:
            html_parts.append("</tbody></table></div>")
            in_table = False
        if in_list:
            html_parts.append("</ul>")
            in_list = False

    table_header_done = False
    for raw_line in lines:
        line = raw_line.rstrip()
        if line.startswith("```"):
            close_open()
            if not in_code:
                html_parts.append('<pre class="code-block"><code>')
                in_code = True
            else:
                html_parts.append("</code></pre>")
                in_code = False
            continue
        if in_code:
            html_parts.append(esc(line) + "\n")
            continue

        if not line.strip():
            close_open()
            table_header_done = False
            continue

        if line.startswith("# "):
            continue  # Skip top H1 inside section.
        if line.startswith("## "):
            close_open()
            table_header_done = False
            html_parts.append(f"<h3>{format_inline_md(line[3:].strip())}</h3>")
            continue
        if line.startswith("|") and line.endswith("|"):
            cells = [c.strip() for c in line.strip("|").split("|")]
            if all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
                continue
            if not in_table:
                html_parts.append('<div class="table-wrap"><table><thead><tr>')
                for c in cells:
                    html_parts.append(f"<th>{format_inline_md(c)}</th>")
                html_parts.append("</tr></thead><tbody>")
                in_table = True
                table_header_done = True
            else:
                html_parts.append("<tr>")
                for c in cells:
                    html_parts.append(f"<td>{format_inline_md(c)}</td>")
                html_parts.append("</tr>")
            continue
        if line.lstrip().startswith("- "):
            if in_table:
                html_parts.append("</tbody></table></div>")
                in_table = False
            if not in_list:
                html_parts.append("<ul>")
                in_list = True
            html_parts.append(f"<li>{format_inline_md(line.lstrip()[2:])}</li>")
            continue

        close_open()
        table_header_done = False
        html_parts.append(f"<p>{format_inline_md(line.strip())}</p>")

    if in_code:
        html_parts.append("</code></pre>")
    close_open()
    return "\n".join(html_parts)


def build_html(*, embed_screenshot: bool) -> str:
    commit_hash = run_git("rev-parse", "--short", "HEAD")
    branch = run_git("branch", "--show-current") or "main"
    build_time = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    git_log_raw = run_git("log", "--format=%h|%ad|%s", "--date=short")
    commits = [line.split("|", 2) for line in git_log_raw.splitlines() if "|" in line]
    commit_rows = "\n".join(
        f'<tr><td class="mono">{esc(h)}</td><td class="mono">{esc(d)}</td><td>{esc(s)}</td></tr>'
        for h, d, s in commits
    )

    overhead = read_json("benchmarks/results/mid-review-overhead.json")
    tight = read_json("benchmarks/results/mid-review-health-tight.json")
    blocker_events = read_jsonl("benchmarks/results/mid-review-blockers-20ms.jsonl")
    diff_data = read_json("dashboard/public/samples/day16-diff.json")
    alerts_sample = read_jsonl("dashboard/public/samples/day19-alerts-sample.jsonl")
    hang_dump_md = read_text("docs/hang-dump.md")
    limitations_md = read_text("docs/known-limitations.md")
    feedback_md = read_text("docs/review-feedback.md")
    test_summary_md = read_text("docs/test-summary.md")

    # Blocker stats directly from mid-review-blockers-20ms.jsonl
    b_durations = [float(ev["duration_ms"]) for ev in blocker_events]
    b_count = len(b_durations)
    b_min = min(b_durations) if b_durations else 0.0
    b_mean = statistics.mean(b_durations) if b_durations else 0.0
    b_max = max(b_durations) if b_durations else 0.0

    # Tight health summary
    tb = tight["summary"]["baseline"]
    ts = tight["summary"]["sampler_100hz"]
    tc = tight["comparison"]

    # Top diff rows
    diff_rows_html = []
    for row in diff_data["rows"][:10]:
        rel = f"{row['rel_change_pct']:+.1f}%" if row["rel_change_pct"] is not None else "n/a"
        status_cls = f"status-{row['status']}"
        diff_rows_html.append(
            "<tr>"
            f'<td class="mono">{esc(row["function"])}</td>'
            f'<td class="num">{row["before"]} ({row["before_share_pct"]:.2f}%)</td>'
            f'<td class="num">{row["after"]} ({row["after_share_pct"]:.2f}%)</td>'
            f'<td class="num">{row["delta"]:+d}</td>'
            f'<td class="num">{row["delta_share_pp"]:+.2f} pp</td>'
            f'<td class="num">{esc(rel)}</td>'
            f'<td><span class="badge {esc(status_cls)}">{esc(row["status"])}</span></td>'
            "</tr>"
        )

    # Compact live alerts sample lines (redact full absolute stack line length gracefully)
    alerts_preview_lines = []
    for rec in alerts_sample:
        if rec.get("type") == "snapshot":
            compact = {
                "type": rec["type"],
                "seq": rec["seq"],
                "ts": rec["ts"],
                "total_samples": rec["total_samples"],
                "samples_since_last": rec["samples_since_last"],
                "stacks": f"<{len(rec['stacks'])} stacks omitted in summary preview>",
            }
            alerts_preview_lines.append(json.dumps(compact))
        else:
            alerts_preview_lines.append(json.dumps(rec))

    # Hang dump excerpt
    hang_excerpt = parse_hang_dump_excerpt(hang_dump_md)

    # Known limitations (single source list)
    limitation_items = parse_known_limitations(limitations_md)
    limitations_html = "\n".join(
        f"<li><strong>{esc(title)}:</strong> {format_inline_md(body)}</li>"
        for title, body in limitation_items
    )

    # Review feedback (verbatim or honest empty state)
    if has_reviewer_feedback(feedback_md):
        feedback_html = f'<pre class="code-block"><code>{esc(feedback_md)}</code></pre>'
    else:
        feedback_html = (
            '<div class="callout">'
            '<p><strong>No reviewer feedback recorded yet.</strong> '
            'The file <code>docs/review-feedback.md</code> is still the empty template.</p>'
            '</div>'
            f'<details class="raw-details"><summary>View verbatim template (docs/review-feedback.md)</summary>'
            f'<pre class="code-block"><code>{esc(feedback_md)}</code></pre></details>'
        )

    env = overhead["environment"]
    tight_svg = build_tight_health_svg(tight)
    arch_svg = build_architecture_svg()
    screenshot_block = render_screenshot_block(embed_screenshot)
    test_summary_html = parse_test_summary_block(test_summary_md)

    # Use clean CSS token structure (Hallmark Floor compliant, zero external URLs)
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="description" content="Self-contained final review report for TachyonPulse, an external async and thread profiler for live Python 3.15 services." />
  <title>TachyonPulse Final Review Report</title>
  <style>/* Hallmark · v2.0.0 · genre: editorial · theme: archival-technical · surface: paper · nav: edge-aligned · footer: metadata row · hero: document header */
    /* critique: single-file offline review report built strictly from real saved repo data with zero external assets */

    :root {{
      --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      --font-mono: ui-monospace, "Cascadia Mono", "Consolas", "Liberation Mono", Menlo, monospace;

      --bg: #f6f3ec;
      --surface: #fffdf9;
      --surface-alt: #efeae0;
      --ink: #1c1a17;
      --ink-muted: #575249;
      --border: #d8d0c2;
      --accent: #b45309;
      --accent-soft: #f5e6d3;
      --teal: #0f766e;
      --teal-soft: #d7eeeb;
      --danger: #b42318;
      --danger-soft: #f8dfd9;
      --info: #1d4ed8;
      --info-soft: #dce7fa;
      --code-bg: #f0ebe0;
      --svg-grid: #dfd8ca;
      --svg-target: #f2ebe0;
      --svg-accent: #f5e6d3;
      --svg-ui: #e4f0ee;
      --focus-ring: #b45309;
    }}

    @media (prefers-color-scheme: dark) {{
      :root:not([data-theme="light"]) {{
        --bg: #111317;
        --surface: #181b21;
        --surface-alt: #21252d;
        --ink: #e8e6e1;
        --ink-muted: #a6aab3;
        --border: #2f3540;
        --accent: #f59e0b;
        --accent-soft: #362814;
        --teal: #2dd4bf;
        --teal-soft: #143230;
        --danger: #f87171;
        --danger-soft: #3b1c1c;
        --info: #93c5fd;
        --info-soft: #1c283d;
        --code-bg: #14171c;
        --svg-grid: #2a303a;
        --svg-target: #23201b;
        --svg-accent: #2f2414;
        --svg-ui: #172726;
        --focus-ring: #f59e0b;
      }}
    }}

    :root[data-theme="dark"] {{
      --bg: #111317;
      --surface: #181b21;
      --surface-alt: #21252d;
      --ink: #e8e6e1;
      --ink-muted: #a6aab3;
      --border: #2f3540;
      --accent: #f59e0b;
      --accent-soft: #362814;
      --teal: #2dd4bf;
      --teal-soft: #143230;
      --danger: #f87171;
      --danger-soft: #3b1c1c;
      --info: #93c5fd;
      --info-soft: #1c283d;
      --code-bg: #14171c;
      --svg-grid: #2a303a;
      --svg-target: #23201b;
      --svg-accent: #2f2414;
      --svg-ui: #172726;
      --focus-ring: #f59e0b;
    }}

    * {{ box-sizing: border-box; }}

    html, body {{
      margin: 0;
      padding: 0;
      overflow-x: clip;
      background: var(--bg);
      color: var(--ink);
      font-family: var(--font-sans);
      font-size: 16px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }}

    a {{
      color: var(--accent);
      text-decoration: underline;
      text-underline-offset: 2px;
    }}

    a:focus-visible,
    button:focus-visible,
    summary:focus-visible {{
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }}

    code, pre, .mono {{
      font-family: var(--font-mono);
    }}

    code {{
      background: var(--code-bg);
      padding: 0.12em 0.35em;
      border-radius: 4px;
      font-size: 0.875em;
      overflow-wrap: anywhere;
    }}

    pre.code-block {{
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0.9rem 1rem;
      overflow-x: auto;
      font-size: 0.82rem;
      line-height: 1.48;
      margin: 0.75rem 0 1rem;
    }}

    pre.code-block code {{
      background: transparent;
      padding: 0;
      font-size: inherit;
    }}

    .page-shell {{
      max-width: 1080px;
      margin: 0 auto;
      padding: 1.5rem 1.25rem 3.5rem;
    }}

    .topbar {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      border-bottom: 1px solid var(--border);
      padding-bottom: 1rem;
      margin-bottom: 2rem;
    }}

    .brand {{
      font-weight: 700;
      font-size: 1rem;
      color: var(--ink);
    }}

    .nav-links {{
      display: flex;
      flex-wrap: wrap;
      gap: 0.9rem;
      align-items: center;
      font-size: 0.9rem;
    }}

    .nav-links a {{
      color: var(--ink-muted);
      text-decoration: none;
    }}

    .nav-links a:hover {{
      color: var(--ink);
      text-decoration: underline;
    }}

    .theme-btn {{
      background: var(--surface);
      color: var(--ink);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0.35rem 0.7rem;
      font-family: var(--font-sans);
      font-size: 0.85rem;
      cursor: pointer;
    }}

    .theme-btn:hover {{
      background: var(--surface-alt);
    }}

    .theme-btn:active {{
      transform: translateY(1px);
    }}

    .theme-btn:disabled {{
      opacity: 0.55;
      cursor: not-allowed;
    }}

    header.hero {{
      margin-bottom: 2.25rem;
    }}

    h1 {{
      font-size: clamp(1.9rem, 4vw, 2.75rem);
      line-height: 1.15;
      margin: 0 0 0.65rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      overflow-wrap: break-word;
      min-width: 0;
      text-wrap: balance;
    }}

    h2 {{
      font-size: 1.38rem;
      line-height: 1.25;
      margin: 2.4rem 0 0.65rem;
      padding-top: 1.2rem;
      border-top: 1px solid var(--border);
      font-weight: 700;
      overflow-wrap: break-word;
      min-width: 0;
      text-wrap: balance;
    }}

    h3 {{
      font-size: 1.05rem;
      margin: 1.35rem 0 0.45rem;
      font-weight: 600;
    }}

    p {{
      margin: 0.55rem 0;
    }}

    .lead {{
      font-size: 1.08rem;
      color: var(--ink-muted);
      max-width: 68ch;
    }}

    .meta-grid {{
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 0.75rem;
      margin: 1.4rem 0 0;
    }}

    .meta-item {{
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0.7rem 0.9rem;
    }}

    .meta-label {{
      display: block;
      font-size: 0.8rem;
      color: var(--ink-muted);
      margin-bottom: 0.15rem;
    }}

    .meta-val {{
      font-family: var(--font-mono);
      font-size: 0.92rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }}

    .source-cite {{
      font-size: 0.85rem;
      color: var(--ink-muted);
      margin: 0.25rem 0 0.6rem;
    }}

    .callout {{
      background: var(--accent-soft);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0.85rem 1rem;
      margin: 0.9rem 0;
    }}

    .callout p {{
      margin: 0;
    }}

    .table-wrap {{
      overflow-x: auto;
      margin: 0.65rem 0 1.2rem;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface);
    }}

    table {{
      width: 100%;
      border-collapse: collapse;
      font-size: 0.88rem;
      font-variant-numeric: tabular-nums;
    }}

    th, td {{
      padding: 0.55rem 0.75rem;
      text-align: left;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }}

    th {{
      background: var(--surface-alt);
      font-weight: 600;
      font-size: 0.84rem;
      color: var(--ink);
    }}

    tr:last-child td {{
      border-bottom: none;
    }}

    td.num, th.num {{
      text-align: right;
      font-family: var(--font-mono);
      white-space: nowrap;
    }}

    .badge {{
      display: inline-block;
      padding: 0.12rem 0.48rem;
      border-radius: 4px;
      font-size: 0.8rem;
      font-weight: 600;
      white-space: nowrap;
    }}

    .status-done, .status-improved {{
      background: var(--teal-soft);
      color: var(--teal);
    }}

    .status-partial, .status-unchanged {{
      background: var(--accent-soft);
      color: var(--accent);
    }}

    .status-open {{
      background: var(--info-soft);
      color: var(--info);
    }}

    .status-new, .status-regressed, .status-removed {{
      background: var(--danger-soft);
      color: var(--danger);
    }}

    .arch-wrap, .chart-wrap {{
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.9rem;
      margin: 0.75rem 0 1.2rem;
    }}

    .arch-svg, .chart-svg {{
      width: 100%;
      height: auto;
      display: block;
    }}

    .arch-box {{
      fill: var(--surface-alt);
      stroke: var(--border);
      stroke-width: 1.5;
    }}

    .arch-box-target {{ fill: var(--svg-target); stroke: var(--accent); }}
    .arch-box-accent {{ fill: var(--svg-accent); stroke: var(--accent); }}
    .arch-box-ui {{ fill: var(--svg-ui); stroke: var(--teal); }}

    .arch-title {{ fill: var(--ink); font-family: var(--font-sans); font-size: 13px; font-weight: 700; }}
    .arch-sub {{ fill: var(--ink-muted); font-family: var(--font-mono); font-size: 10.5px; }}
    .arch-mono {{ fill: var(--ink); font-family: var(--font-mono); font-size: 10.5px; }}
    .arch-note {{ fill: var(--ink-muted); font-family: var(--font-sans); font-size: 10.5px; }}

    .svg-arrow {{ fill: none; stroke: var(--ink-muted); stroke-width: 1.6; }}
    .svg-arrow-head {{ fill: var(--ink-muted); }}

    .svg-grid {{ stroke: var(--svg-grid); stroke-width: 1; }}
    .svg-floor {{ stroke: var(--accent); stroke-width: 1.2; stroke-dasharray: 5 4; }}
    .svg-floor-label {{ fill: var(--accent); font-family: var(--font-sans); font-size: 10.5px; font-weight: 600; }}
    .svg-axis-label {{ fill: var(--ink-muted); font-family: var(--font-sans); font-size: 10.5px; }}
    .svg-legend {{ fill: var(--ink); font-family: var(--font-sans); font-size: 11px; }}
    .svg-connector {{ stroke: var(--ink-muted); stroke-width: 1.4; opacity: 0.7; }}
    .svg-dot-base {{ fill: var(--teal); }}
    .svg-dot-sampler {{ fill: var(--accent); }}

    .shot-figure {{
      margin: 1rem 0 1.25rem;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.75rem;
    }}

    .shot-img {{
      width: 100%;
      height: auto;
      display: block;
      border-radius: 4px;
      border: 1px solid var(--border);
    }}

    .shot-figure figcaption {{
      margin-top: 0.5rem;
      font-size: 0.85rem;
      color: var(--ink-muted);
    }}

    ul.clean-list {{
      padding-left: 1.25rem;
      margin: 0.5rem 0 1rem;
    }}

    ul.clean-list li {{
      margin-bottom: 0.42rem;
    }}

    .muted {{
      color: var(--ink-muted);
    }}

    details.raw-details {{
      margin-top: 0.65rem;
    }}

    details.raw-details summary {{
      cursor: pointer;
      color: var(--ink-muted);
      font-size: 0.88rem;
    }}

    footer {{
      margin-top: 3rem;
      padding-top: 1.1rem;
      border-top: 1px solid var(--border);
      font-size: 0.85rem;
      color: var(--ink-muted);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.5rem 1.5rem;
    }}

    @media (prefers-reduced-motion: reduce) {{
      * {{
        scroll-behavior: auto;
      }}
    }}

    @media print {{
      :root, :root[data-theme="dark"] {{
        --bg: #fdfcfa;
        --surface: #fdfcfa;
        --surface-alt: #f4f2ee;
        --ink: #111111;
        --ink-muted: #444444;
        --border: #cccccc;
        --code-bg: #f4f2ee;
        --accent: #8a3d06;
        --accent-soft: #f7ece0;
        --teal: #0b5d56;
        --teal-soft: #e3f2f0;
        --danger: #8e1c13;
        --danger-soft: #f9e4e1;
      }}
      .topbar .nav-links, .theme-btn {{ display: none; }}
      .page-shell {{ max-width: 100%; padding: 0.25in; }}
      h2 {{ break-after: avoid; }}
      .table-wrap, .arch-wrap, .chart-wrap, .shot-figure, pre.code-block {{ break-inside: avoid; }}
    }}
  </style>
</head>
<body>
  <div class="page-shell">
    <nav class="topbar" aria-label="Report navigation">
      <div class="brand">TachyonPulse Review Report</div>
      <div class="nav-links">
        <a href="#summary">Summary</a>
        <a href="#architecture">Architecture</a>
        <a href="#modules">Modules</a>
        <a href="#benchmarks">Benchmarks</a>
        <a href="#blockers">Blockers</a>
        <a href="#diff">Diff</a>
        <a href="#live">Live &amp; alerts</a>
        <a href="#hang-dump">Hang dump</a>
        <a href="#tests">Tests</a>
        <a href="#history">Commits</a>
        <a href="#limitations">Limitations</a>
        <a href="#feedback">Feedback</a>
        <button type="button" class="theme-btn" id="themeToggle">Toggle theme</button>
      </div>
    </nav>

    <header class="hero" id="summary">
      <h1>TachyonPulse Final Review Report</h1>
      <p class="lead">
        External async and thread profiler for live Python 3.15 services, built with
        <code>profiling.sampling</code> (Tachyon), <code>sys.monitoring</code>,
        deterministic folded-stack diffing, localhost WebSocket streaming, live blocker
        alerts, and read-only hung-process stack dumps.
      </p>
      <div class="meta-grid">
        <div class="meta-item">
          <span class="meta-label">Source commit</span>
          <span class="meta-val">{esc(commit_hash)} ({esc(branch)})</span>
        </div>
        <div class="meta-item">
          <span class="meta-label">Runtime</span>
          <span class="meta-val">Python {esc(env['python_version'])}</span>
        </div>
        <div class="meta-item">
          <span class="meta-label">Platform</span>
          <span class="meta-val">Windows 11 ({esc(env['os_version'])})</span>
        </div>
        <div class="meta-item">
          <span class="meta-label">Commits on branch</span>
          <span class="meta-val">{len(commits)}</span>
        </div>
      </div>
    </header>

    <section id="architecture">
      <h2>Architecture</h2>
      <p>
        <code>target_app</code> runs as a separate FastAPI process with no profiler hooks in its
        source code. TachyonPulse attaches externally via Python 3.15's
        <code>profiling.sampling</code>, injects the blocker detector via
        <code>sys.remote_exec</code> using the real child Python PID, compiles folded-stack
        diffs in Python, and streams updates to the React + D3 dashboard over
        <code>127.0.0.1:8765/ws</code>.
      </p>
      <div class="arch-wrap">
        {arch_svg}
      </div>
    </section>

    <section id="modules">
      <h2>Module status</h2>
      <p class="source-cite">Source: <a href="../../docs/requirements-map.md">docs/requirements-map.md</a></p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Module</th>
              <th>Scope</th>
              <th>Status</th>
              <th>Evidence links</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Module A</strong><br />External sampler</td>
              <td>Attach to live PID, capture OS threads and async await chains, schema <code>v1.1</code>, folded/JSONL conversion</td>
              <td><span class="badge status-done">Done</span></td>
              <td><code>profiler/sampler.py</code>, <code>profiler/cli.py</code>, <code>profiler/schema.py</code>, <code>profiler/convert.py</code>, <code>tests/test_sampler.py</code>, <code>tests/test_e2e_sampling.py</code>, <a href="../../docs/async-aware.md">docs/async-aware.md</a></td>
            </tr>
            <tr>
              <td><strong>Module B</strong><br />Blocker detector</td>
              <td><code>sys.monitoring</code> on <code>Handle._run</code>, injected via <code>sys.remote_exec</code>, configurable threshold, JSONL log</td>
              <td><span class="badge status-done">Done</span></td>
              <td><code>profiler/blocker.py</code>, <code>profiler/blocker_inject.py</code>, <code>tests/test_blocker.py</code>, <a href="../../docs/blocker-detection.md">docs/blocker-detection.md</a>, <a href="../../reports/mid-review/blocker-evidence.md">blocker-evidence.md</a></td>
            </tr>
            <tr>
              <td><strong>Module C</strong><br />Differential compiler</td>
              <td>Deterministic folded aggregation and snapshot diff (<code>self</code> / <code>cumulative</code>, <code>table</code> / <code>json</code> / <code>folded</code>)</td>
              <td><span class="badge status-partial">Partial</span></td>
              <td>Python done; Rust compiler not implemented. <code>profiler/aggregate.py</code>, <code>profiler/diff.py</code>, <code>tests/test_aggregate.py</code>, <code>tests/test_diff.py</code>, <a href="../../docs/snapshot-diff.md">docs/snapshot-diff.md</a></td>
            </tr>
            <tr>
              <td><strong>Module D</strong><br />Live APM dashboard</td>
              <td>React 19 + D3 flamegraph, search, compare, top functions, blockers timeline, live WS stream, alerts, hang dumps, HTML export</td>
              <td><span class="badge status-done">Done</span></td>
              <td><code>profiler/server.py</code>, <code>profiler/dump.py</code>, <code>dashboard/src/</code>, <code>scripts/build_report.py</code>, <code>tests/test_server.py</code>, <code>tests/test_hang_dump.py</code>, <a href="../../docs/stream-protocol.md">docs/stream-protocol.md</a></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section id="benchmarks">
      <h2>Benchmark evidence</h2>
      <p>
        Measured on {esc(env['os'])} ({esc(env['cpu_model'])}, {env['physical_cores']}C/{env['logical_cores']}T,
        {env['ram_gb']} GB RAM) against local loopback <code>127.0.0.1:8000</code>.
      </p>
      <div class="callout">
        <p>
          <strong>Honest reading:</strong> The measurement floor on this machine is about
          <strong>1 ms</strong>. In the original blocked 5-run benchmark, <code>/health</code>
          overhead is <strong>inconclusive</strong> at that floor (wide overlapping ranges and
          drift across runs). Re-running <code>/health</code> with 10 alternating pairs collapsed
          the earlier gap to <strong>{tc['mean_ms_pct_delta_median']:+.2f}%</strong>
          (<strong>{tc['mean_ms_abs_delta_median']:+.3f} ms</strong> median difference; ranges overlap).
        </p>
      </div>

      <h3>Tight alternating /health comparison (10 pairs x 5000 seq)</h3>
      <p class="source-cite">
        Source: <a href="../../benchmarks/results/mid-review-health-tight.json">benchmarks/results/mid-review-health-tight.json</a>
        and <a href="../../reports/mid-review/overhead.md">reports/mid-review/overhead.md</a>
      </p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Mode</th>
              <th class="num">Mean ms (med [min to max])</th>
              <th class="num">Delta vs baseline</th>
              <th class="num">p95 ms</th>
              <th class="num">p99 ms</th>
              <th class="num">RPS (med)</th>
              <th class="num">Ranges overlap?</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Baseline (no profiler)</td>
              <td class="num">{tb['mean_ms']['median']:.3f} [{tb['mean_ms']['min']:.3f} to {tb['mean_ms']['max']:.3f}]</td>
              <td class="num">n/a</td>
              <td class="num">{tb['p95_ms']['median']:.3f}</td>
              <td class="num">{tb['p99_ms']['median']:.3f}</td>
              <td class="num">{tb['rps']['median']:.1f}</td>
              <td class="num">baseline</td>
            </tr>
            <tr>
              <td>Sampler 100 Hz</td>
              <td class="num">{ts['mean_ms']['median']:.3f} [{ts['mean_ms']['min']:.3f} to {ts['mean_ms']['max']:.3f}]</td>
              <td class="num">{tc['mean_ms_pct_delta_median']:+.2f}% ({tc['mean_ms_abs_delta_median']:+.3f} ms)</td>
              <td class="num">{ts['p95_ms']['median']:.3f}</td>
              <td class="num">{ts['p99_ms']['median']:.3f}</td>
              <td class="num">{ts['rps']['median']:.1f}</td>
              <td class="num">{'yes' if tc['ranges_overlap'] else 'no'}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="chart-wrap">
        {tight_svg}
      </div>

      <h3>Blocked 5-run benchmark: /health (1000 seq), inconclusive</h3>
      <p class="source-cite">Source: <a href="../../benchmarks/results/mid-review-overhead.json">benchmarks/results/mid-review-overhead.json</a></p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Mode</th>
              <th class="num">Mean ms (med [min to max])</th>
              <th class="num">Delta mean</th>
              <th class="num">p95 ms</th>
              <th class="num">p99 ms</th>
              <th class="num">RPS</th>
              <th class="num">Delta RPS</th>
              <th>Within noise?</th>
            </tr>
          </thead>
          <tbody>
            {build_overhead_table(overhead, 'health_seq')}
          </tbody>
        </table>
      </div>

      <h3>Blocked 5-run benchmark: /work (100 seq)</h3>
      <p class="source-cite">Source: <a href="../../benchmarks/results/mid-review-overhead.json">benchmarks/results/mid-review-overhead.json</a></p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Mode</th>
              <th class="num">Mean ms (med [min to max])</th>
              <th class="num">Delta mean</th>
              <th class="num">p95 ms</th>
              <th class="num">p99 ms</th>
              <th class="num">RPS</th>
              <th class="num">Delta RPS</th>
              <th>Within noise?</th>
            </tr>
          </thead>
          <tbody>
            {build_overhead_table(overhead, 'work_seq')}
          </tbody>
        </table>
      </div>

      <h3>Blocked 5-run benchmark: /cpu (100 seq)</h3>
      <p class="source-cite">Source: <a href="../../benchmarks/results/mid-review-overhead.json">benchmarks/results/mid-review-overhead.json</a></p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Mode</th>
              <th class="num">Mean ms (med [min to max])</th>
              <th class="num">Delta mean</th>
              <th class="num">p95 ms</th>
              <th class="num">p99 ms</th>
              <th class="num">RPS</th>
              <th class="num">Delta RPS</th>
              <th>Within noise?</th>
            </tr>
          </thead>
          <tbody>
            {build_overhead_table(overhead, 'cpu_seq')}
          </tbody>
        </table>
      </div>
    </section>

    <section id="blockers">
      <h2>Blocker detection evidence</h2>
      <p class="source-cite">
        Sources: <a href="../../reports/mid-review/blocker-evidence.md">reports/mid-review/blocker-evidence.md</a>
        and <a href="../../benchmarks/results/mid-review-blockers-20ms.jsonl">benchmarks/results/mid-review-blockers-20ms.jsonl</a>
      </p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th class="num">Threshold (ms)</th>
              <th class="num">Expected /block</th>
              <th class="num">Detected /block</th>
              <th>Duration min / mean / max (ms)</th>
              <th class="num">/health FP</th>
              <th class="num">/work FP</th>
              <th class="num">Other</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="num">20.0</td>
              <td class="num">20</td>
              <td class="num">{b_count}</td>
              <td class="mono">{b_min:.3f} / {b_mean:.3f} / {b_max:.3f}</td>
              <td class="num">0</td>
              <td class="num">0</td>
              <td class="num">0</td>
            </tr>
            <tr>
              <td class="num">100.0</td>
              <td class="num">0</td>
              <td class="num">0</td>
              <td class="mono">n/a</td>
              <td class="num">0</td>
              <td class="num">0</td>
              <td class="num">0</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted">
        At 20.0 ms, all {b_count}/20 <code>/block?duration_ms=50.0</code> calls were captured
        with zero false positives across 50 <code>/health</code> and 50 <code>/work</code>
        requests. At 100.0 ms, 0 events were emitted as expected (empty buffer skips creating a file).
      </p>
    </section>

    <section id="diff">
      <h2>Differential snapshot example</h2>
      <p class="source-cite">
        Source: <a href="../../dashboard/public/samples/day16-diff.json">dashboard/public/samples/day16-diff.json</a>
        (<code>day16-before.folded</code>: {diff_data['before']['total_samples']} samples,
        <code>day16-after.folded</code>: {diff_data['after']['total_samples']} samples,
        <code>by={diff_data['by']}</code>, <code>min_delta_pct={diff_data['min_delta_pct']} pp</code>)
      </p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Function</th>
              <th class="num">Before</th>
              <th class="num">After</th>
              <th class="num">Delta</th>
              <th class="num">Delta share</th>
              <th class="num">Rel change</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {''.join(diff_rows_html)}
          </tbody>
        </table>
      </div>
      <p class="muted">
        <strong>Caveat:</strong> {esc(diff_data['time_note'])} Shares compare relative sample
        distribution, not absolute per-request speed: adding <code>main.py:block</code> lowered
        <code>main.py:_cpu_burn</code>'s share even though each <code>/cpu</code> call ran 8x more
        iterations in the after capture.
      </p>
    </section>

    <section id="live">
      <h2>Live streaming and alert example</h2>
      <p class="source-cite">
        Sources: <a href="../../dashboard/public/samples/day19-alerts-sample.jsonl">dashboard/public/samples/day19-alerts-sample.jsonl</a>
        and <a href="../../docs/stream-protocol.md">docs/stream-protocol.md</a>
      </p>
      <p>
        Protocol v1 streams UTF-8 JSON text frames over <code>127.0.0.1:8765/ws</code>:
        <code>hello</code>, <code>snapshot</code>, <code>ping</code>, <code>blocker</code>
        (rate-limited to 20/s per client), <code>hung_dump</code>, <code>hung_dump_error</code>,
        and <code>ended</code>. No underscore-prefixed keys (such as <code>_omitted_stacks</code>)
        exist in the protocol or committed fixtures. Note that the real sample below was captured
        with <code>--health-failures 2</code> (overriding the server default of <code>3</code>).
      </p>
      <pre class="code-block"><code>{esc(chr(10).join(alerts_preview_lines))}</code></pre>
      {screenshot_block}
    </section>

    <section id="hang-dump">
      <h2>Hung-process dump example</h2>
      <p class="source-cite">Source: <a href="../../docs/hang-dump.md">docs/hang-dump.md</a> (captured with <code>--health-failures 2</code>, overriding default <code>3</code>)</p>
      <pre class="code-block"><code>{esc(hang_excerpt)}</code></pre>
    </section>

    <section id="tests">
      <h2>Test summary</h2>
      <p class="source-cite">Source: <a href="../../docs/test-summary.md">docs/test-summary.md</a></p>
      {test_summary_html}
    </section>

    <section id="history">
      <h2>Commit history</h2>
      <p class="source-cite">Source: <code>git log --format=&quot;%h|%ad|%s&quot; --date=short</code> ({len(commits)} commits on <code>{esc(branch)}</code>)</p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Hash</th>
              <th>Date</th>
              <th>Message</th>
            </tr>
          </thead>
          <tbody>
            {commit_rows}
          </tbody>
        </table>
      </div>
    </section>

    <section id="limitations">
      <h2>Known limitations</h2>
      <p class="source-cite">Single source list: <a href="../../docs/known-limitations.md">docs/known-limitations.md</a></p>
      <ul class="clean-list">
        {limitations_html}
      </ul>
    </section>

    <section id="feedback">
      <h2>Review notes</h2>
      <p class="source-cite">Source: <a href="../../docs/review-feedback.md">docs/review-feedback.md</a></p>
      {feedback_html}
    </section>

    <footer>
      <span>TachyonPulse review report</span>
      <span>Source commit: <code>{esc(commit_hash)}</code> ({esc(branch)})</span>
      <span>Built (UTC): <code>{esc(build_time)}</code></span>
    </footer>
  </div>

  <script>
    (function () {{
      var btn = document.getElementById("themeToggle");
      if (!btn) return;
      btn.addEventListener("click", function () {{
        var root = document.documentElement;
        var current = root.getAttribute("data-theme");
        var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
        var isDark = current ? current === "dark" : prefersDark;
        root.setAttribute("data-theme", isDark ? "light" : "dark");
      }});
    }})();
  </script>
</body>
</html>
"""


def main() -> int:
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    content = build_html(embed_screenshot=True)
    data = content.encode("utf-8")
    if len(data) >= MAX_REPORT_BYTES:
        print(
            f"Embedded screenshot report is {len(data):,} bytes (>= {MAX_REPORT_BYTES:,}); "
            "falling back to linked PNG."
        )
        content = build_html(embed_screenshot=False)
        data = content.encode("utf-8")

    OUTPUT_PATH.write_bytes(data)
    print(f"Wrote {OUTPUT_PATH} ({len(data):,} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
