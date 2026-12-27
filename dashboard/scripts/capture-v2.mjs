import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardDir = path.resolve(__dirname, "..");
const outDir = path.resolve(dashboardDir, "../reports/mid-review/screenshots-v2");
const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}`;

fs.mkdirSync(outDir, { recursive: true });

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

const server = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PORT)], {
  cwd: dashboardDir,
  shell: true,
  stdio: "ignore",
});

try {
  await waitForServer(BASE_URL);
  const browser = await chromium.launch({ headless: true });

  const setTheme = async (page, theme) => {
    await page.evaluate((t) => {
      document.documentElement.setAttribute("data-theme", t);
      localStorage.setItem("tachyonpulse-theme", t);
    }, theme);
    await page.waitForTimeout(200);
  };

  // Desktop 1440x900
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await desktop.newPage();
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("svg.flamegraph-svg");
  await page.waitForTimeout(350);

  // Flamegraph dark + light
  await setTheme(page, "dark");
  await page.screenshot({ path: path.join(outDir, "01-flamegraph-dark-1440x900.png") });
  await setTheme(page, "light");
  await page.screenshot({ path: path.join(outDir, "02-flamegraph-light-1440x900.png") });

  // Switch to async dataset for richer color demo
  await setTheme(page, "dark");
  await page.selectOption("#sample-selector", "day11-async");
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, "03-flamegraph-async-dark-1440x900.png") });

  // Back to day8 for zoomed + tooltip
  await page.selectOption("#sample-selector", "day8");
  await page.waitForTimeout(350);
  const blockNode = page.locator('g.flame-node[aria-label^="block,"]').first();
  const box = await blockNode.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, "04-flamegraph-tooltip-dark-1440x900.png") });
    await blockNode.click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, "05-flamegraph-zoomed-dark-1440x900.png") });
  }
  const resetBtn = page.getByRole("button", { name: "Reset zoom" });
  if (await resetBtn.isEnabled()) {
    await resetBtn.click();
    await page.waitForTimeout(150);
  }

  // Top functions dark + light
  await page.getByRole("tab", { name: /Top functions/i }).click();
  await page.waitForTimeout(250);
  await setTheme(page, "dark");
  await page.screenshot({ path: path.join(outDir, "06-top-functions-dark-1440x900.png") });
  await setTheme(page, "light");
  await page.screenshot({ path: path.join(outDir, "07-top-functions-light-1440x900.png") });

  // Blockers dark + light
  await page.getByRole("tab", { name: /Blockers/i }).click();
  await page.waitForTimeout(250);
  await setTheme(page, "dark");
  await page.screenshot({ path: path.join(outDir, "08-blockers-dark-1440x900.png") });
  await setTheme(page, "light");
  await page.screenshot({ path: path.join(outDir, "09-blockers-light-1440x900.png") });

  // Compare dark + light
  await page.getByRole("tab", { name: /Compare/i }).click();
  await page.waitForTimeout(250);
  await setTheme(page, "dark");
  await page.screenshot({ path: path.join(outDir, "10-compare-dark-1440x900.png") });
  await setTheme(page, "light");
  await page.screenshot({ path: path.join(outDir, "11-compare-light-1440x900.png") });

  // Mobile 390x844 (resize existing page for reliable Windows headless capture)
  await page.setViewportSize({ width: 390, height: 844 });
  await setTheme(page, "dark");
  await page.getByRole("tab", { name: /Flamegraph/i }).click();
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, "12-flamegraph-mobile-390x844.png") });

  await page.getByRole("tab", { name: /Compare/i }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, "13-compare-mobile-390x844.png") });

  await desktop.close();
  await browser.close();
  console.log("Captured all screenshots to", outDir);
} finally {
  if (server.pid) {
    spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
  }
}
