import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(dashboardDir, "..");
const pythonExe = path.join(repoRoot, ".venv", "Scripts", "python.exe");
const outDir = path.resolve(repoRoot, "reports", "mid-review", "screenshots-v2");

const PREVIEW_PORT = 4173;
const TARGET_PORT = 8000;
const STREAM_PORT = 8765;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const TARGET_URL = `http://127.0.0.1:${TARGET_PORT}`;
const STREAM_HEALTH_URL = `http://127.0.0.1:${STREAM_PORT}/health`;

fs.mkdirSync(outDir, { recursive: true });

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function killPidTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // ignore
    }
  }
}

let preview = null;
let target = null;
let streamServer = null;
let targetRealPid = null;
let stopLoad = false;
let loadPromise = null;
let browser = null;
let blockMessages = false;

try {
  preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PREVIEW_PORT)], {
    cwd: dashboardDir,
    shell: true,
    stdio: "ignore",
  });
  await waitForHttp(PREVIEW_URL);

  target = spawn(pythonExe, ["-m", "target_app.run"], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });

  targetRealPid = await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("Timed out reading target_app PID")), 10000);
    target.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf-8");
      const match = buffer.match(/PID:\s*(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number.parseInt(match[1], 10));
      }
    });
    target.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`target_app exited early with code ${code}: ${buffer}`));
    });
  });
  await waitForHttp(`${TARGET_URL}/health`);

  // Start profiler.server at the DEFAULT interval (2.0 s).
  streamServer = spawn(
    pythonExe,
    ["-m", "profiler.server", String(targetRealPid), "--port", String(STREAM_PORT), "--rate", "100"],
    { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
  );
  await waitForHttp(STREAM_HEALTH_URL);

  loadPromise = (async () => {
    while (!stopLoad) {
      for (const route of ["/cpu?iterations=250000", "/block?duration_ms=50"]) {
        if (stopLoad) break;
        try {
          await fetch(`${TARGET_URL}${route}`);
        } catch {
          // ignore during teardown
        }
      }
    }
  })();

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  // Optional WS message drop gate to exercise the real stale state while keeping the socket open.
  await page.routeWebSocket(`ws://127.0.0.1:${STREAM_PORT}/ws`, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (!blockMessages) {
        ws.send(msg);
      }
    });
    server.onClose((code, reason) => {
      ws.close({ code, reason });
    });
    ws.onMessage((msg) => {
      server.send(msg);
    });
    ws.onClose(() => {
      server.close();
    });
  });

  await page.goto(PREVIEW_URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("svg.flamegraph-svg");
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-theme", "dark");
    localStorage.setItem("tachyonpulse-theme", "dark");
  });

  await page.getByRole("button", { name: "Live stream" }).click();
  await page.getByRole("button", { name: "Connect" }).click();

  // Wait for first live snapshot.
  await page.waitForFunction(() => {
    const pill = document.querySelector(".live-pill");
    const stats = document.querySelector(".live-stats");
    if (!pill || !stats) return false;
    return pill.textContent?.includes("live") && /[\d,]+\s+samples/.test(stats.textContent ?? "") && !stats.textContent?.startsWith("0 ");
  }, { timeout: 12000 });

  // 30-second real cadence measurement: observe sample-count changes in .live-stats.
  const measureResult = await page.evaluate(async () => {
    const samplesEl = document.querySelector(".live-stats");
    const events = [];
    const readCount = () => {
      const m = (samplesEl?.textContent ?? "").match(/([\d,]+)\s+samples/);
      return m ? Number.parseInt(m[1].replace(/,/g, ""), 10) : null;
    };
    let lastCount = readCount();
    if (lastCount !== null) {
      events.push({ t: performance.now(), count: lastCount });
    }
    const start = performance.now();
    await new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        const cur = readCount();
        if (cur !== null && cur !== lastCount) {
          lastCount = cur;
          events.push({ t: performance.now(), count: cur });
        }
      });
      if (samplesEl) {
        observer.observe(samplesEl, { childList: true, subtree: true, characterData: true });
      }
      setTimeout(() => {
        observer.disconnect();
        resolve();
      }, 30000);
    });
    const intervals = [];
    for (let i = 1; i < events.length; i += 1) {
      intervals.push(Number(((events[i].t - events[i - 1].t) / 1000).toFixed(3)));
    }
    const sum = intervals.reduce((a, b) => a + b, 0);
    return {
      duration_s: Number(((performance.now() - start) / 1000).toFixed(2)),
      update_count: events.length,
      interval_count: intervals.length,
      intervals_s: intervals,
      mean_s: intervals.length ? Number((sum / intervals.length).toFixed(3)) : null,
      min_s: intervals.length ? Math.min(...intervals) : null,
      max_s: intervals.length ? Math.max(...intervals) : null,
      first_samples: events[0]?.count ?? null,
      last_samples: events[events.length - 1]?.count ?? null,
    };
  });
  console.log("CADENCE_MEASUREMENT:", JSON.stringify(measureResult));

  // 1. live-refresh-running.png
  await page.screenshot({ path: path.join(outDir, "live-refresh-running.png") });
  console.log("Captured live-refresh-running.png");

  // 2. live-paused.png (pause and wait for a buffered snapshot to arrive)
  await page.getByRole("button", { name: "Pause" }).click();
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(outDir, "live-paused.png") });
  console.log("Captured live-paused.png");

  // Resume so view updates again.
  await page.getByRole("button", { name: "Resume" }).click();
  await page.waitForTimeout(400);

  // 3. live-search-filter.png (search "block", min share >= 1%, hide framework frames)
  await page.fill("#frame-search", "block");
  await page.selectOption("#live-min-share", "1");
  await page.getByLabel("Hide framework frames").check();
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, "live-search-filter.png") });
  console.log("Captured live-search-filter.png");

  // 4. live-stale.png (block incoming messages while keeping socket open for > 2.5x 2s = 5s)
  blockMessages = true;
  await page.waitForFunction(() => {
    const pill = document.querySelector(".live-pill");
    return pill?.textContent?.includes("stale");
  }, { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, "live-stale.png") });
  console.log("Captured live-stale.png");

  // 5. live-reconnecting.png (kill stream server to trigger auto-reconnect backoff)
  blockMessages = false;
  killPidTree(streamServer?.pid);
  streamServer = null;
  await page.waitForFunction(() => {
    const pill = document.querySelector(".live-pill");
    return pill?.textContent?.includes("reconnecting");
  }, { timeout: 10000 });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, "live-reconnecting.png") });
  console.log("Captured live-reconnecting.png");

  await context.close();
} finally {
  stopLoad = true;
  if (browser) {
    await browser.close().catch(() => {});
  }
  if (streamServer) {
    killPidTree(streamServer.pid);
  }
  if (targetRealPid) {
    killPidTree(targetRealPid);
  }
  if (target) {
    killPidTree(target.pid);
  }
  if (preview) {
    killPidTree(preview.pid);
  }
}
