import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(dashboardDir, "..");
const pythonExe = path.join(repoRoot, ".venv", "Scripts", "python.exe");
const outDir = path.resolve(repoRoot, "reports", "final", "screenshots");
const outPath = path.join(outDir, "alerts-tab.png");
const dumpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp_alerts_dump_"));
const blockerLog = path.join(dumpDir, "blockers-live.jsonl");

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
let browser = null;

try {
  // 1. Start Vite preview server on 127.0.0.1:4173 (allowed Origin)
  preview = spawn(
    "npx",
    ["vite", "preview", "--host", "127.0.0.1", "--port", String(PREVIEW_PORT)],
    { cwd: dashboardDir, shell: true, stdio: "ignore" },
  );
  await waitForHttp(PREVIEW_URL);

  // 2. Start target_app and read its real child Python PID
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

  // 3. Start profiler.server with blocker alerts + fast hang detection (writes dumps to temp dir)
  streamServer = spawn(
    pythonExe,
    [
      "-m",
      "profiler.server",
      String(targetRealPid),
      "--port",
      String(STREAM_PORT),
      "--interval",
      "1.0",
      "--rate",
      "100",
      "--detect-blockers",
      "--block-threshold-ms",
      "20",
      "--health-url",
      `${TARGET_URL}/health`,
      "--health-interval",
      "0.8",
      "--health-timeout",
      "0.4",
      "--health-failures",
      "2",
      "--dump-dir",
      dumpDir,
    ],
    { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
  );
  await waitForHttp(STREAM_HEALTH_URL);

  // 4. Launch browser, connect to live stream, open Alerts tab
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  await page.goto(PREVIEW_URL, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Live stream/i }).click();
  await page.getByRole("button", { name: /^Connect$/i }).click();

  // Allow WebSocket connection + blocker detector injection to settle
  await page.waitForTimeout(1500);

  // 5. Trigger real /block events (55ms each) so blocker alerts arrive live
  for (let i = 0; i < 3; i += 1) {
    await fetch(`${TARGET_URL}/block?duration_ms=55`);
  }
  await page.waitForTimeout(600);

  // 6. Trigger real /hang (4500ms) so health check fails twice and captures a real hung dump
  const hangPromise = fetch(`${TARGET_URL}/hang?duration_ms=4500`).catch(() => null);

  // Navigate to Alerts tab and wait for both blocker and hung dump rows
  await page.getByRole("tab", { name: /Alerts/i }).click();
  await page.waitForSelector(".alert-row-hung", { timeout: 15000 });
  await page.waitForSelector(".alert-callback", { timeout: 10000 });

  await page.screenshot({ path: outPath, fullPage: false });

  const blockerCount = await page.locator(".alert-callback").count();
  const hungCount = await page.locator(".alert-row-hung").count();
  const dumpPathText = await page.locator(".alert-row-hung .alert-path").first().textContent();
  console.log(
    JSON.stringify({
      screenshot: outPath,
      targetRealPid,
      blockerCount,
      hungCount,
      dumpPath: dumpPathText,
      dumpDir,
    }),
  );

  await hangPromise;
} finally {
  if (browser) await browser.close();
  killPidTree(streamServer?.pid);
  killPidTree(target?.pid);
  killPidTree(targetRealPid);
  killPidTree(preview?.pid);
}
