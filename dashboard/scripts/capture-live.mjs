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

try {
  // 1. Start Vite preview server on 127.0.0.1:4173 (allowed Origin)
  preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PREVIEW_PORT)], {
    cwd: dashboardDir,
    shell: true,
    stdio: "ignore",
  });
  await waitForHttp(PREVIEW_URL);

  // 2. Start target_app and capture its real child Python PID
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

  // 3. Start profiler.server against the real child PID
  streamServer = spawn(
    pythonExe,
    ["-m", "profiler.server", String(targetRealPid), "--port", String(STREAM_PORT), "--interval", "0.6", "--rate", "100"],
    { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
  );
  await waitForHttp(STREAM_HEALTH_URL);

  // 4. Drive reproducible /cpu and /block load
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
  await page.goto(PREVIEW_URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("svg.flamegraph-svg");

  // Switch to dark theme and Live stream mode
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-theme", "dark");
    localStorage.setItem("tachyonpulse-theme", "dark");
  });
  await page.getByRole("button", { name: "Live stream" }).click();
  await page.getByRole("button", { name: "Connect" }).click();

  // Wait for pill to read "live" and at least 200 samples to fill in
  await page.waitForFunction(() => {
    const pill = document.querySelector(".live-pill");
    const stats = document.querySelector(".live-stats");
    if (!pill || !stats) return false;
    const isLive = pill.textContent?.trim() === "live";
    const match = stats.textContent?.match(/([\d,]+)\s+samples/);
    const count = match ? Number.parseInt(match[1].replace(/,/g, ""), 10) : 0;
    return isLive && count >= 150;
  }, { timeout: 12000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, "live-connected.png") });
  console.log("Captured live-connected.png");

  // Kill the target process and wait for "ended" state
  stopLoad = true;
  if (loadPromise) {
    await loadPromise.catch(() => {});
  }
  killPidTree(targetRealPid);
  killPidTree(target?.pid);
  target = null;

  await page.waitForFunction(() => {
    const pill = document.querySelector(".live-pill");
    return pill?.textContent?.trim() === "ended";
  }, { timeout: 10000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, "live-ended.png") });
  console.log("Captured live-ended.png");

  // Stop the streaming server, disconnect, and try reconnecting to capture live-error.png
  killPidTree(streamServer?.pid);
  streamServer = null;
  await new Promise((r) => setTimeout(r, 600));

  await page.getByRole("button", { name: "Connect" }).click();
  await page.waitForFunction(() => {
    const pill = document.querySelector(".live-pill");
    return pill?.textContent?.trim() === "error";
  }, { timeout: 10000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, "live-error.png") });
  console.log("Captured live-error.png");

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
