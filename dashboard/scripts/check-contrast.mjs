import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tokensPath = path.resolve(__dirname, "../src/styles/tokens.css");
const css = fs.readFileSync(tokensPath, "utf8");

function parseVars(block) {
  const map = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(block)) !== null) {
    map[m[1]] = m[2].trim();
  }
  return map;
}

const darkMatch = css.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
const lightMatch = css.match(/:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);

if (!darkMatch || !lightMatch) {
  console.error("Failed to parse dark or light token blocks.");
  process.exit(1);
}

const themes = {
  dark: parseVars(darkMatch[1]),
  light: parseVars(lightMatch[1]),
};

function hexToRgb(hex) {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS = [
  ["--ink-primary", "--bg-canvas", 4.5, "primary ink on canvas"],
  ["--ink-primary", "--bg-surface", 4.5, "primary ink on surface"],
  ["--ink-secondary", "--bg-surface", 4.5, "secondary ink on surface"],
  ["--ink-muted", "--bg-surface", 4.5, "muted ink on surface"],
  ["--ink-muted", "--bg-surface-elevated", 4.5, "muted ink on elevated"],
  ["--accent-primary-ink", "--accent-primary", 4.5, "accent button text"],
  ["--match-ink", "--match-fill", 4.5, "search match box text"],
  ["--cat-root-ink", "--cat-root-fill", 4.5, "flame root text"],
  ["--cat-thread-ink", "--cat-thread-fill", 4.5, "thread root text"],
  ["--cat-async-ink", "--heat-async-0", 4.5, "async heat 0 text"],
  ["--cat-async-ink", "--heat-async-1", 4.5, "async heat 1 text"],
  ["--cat-async-ink", "--heat-async-2", 4.5, "async heat 2 text"],
  ["--heat-app-ink-low", "--heat-app-0", 4.5, "app heat 0 text"],
  ["--heat-app-ink-low", "--heat-app-1", 4.5, "app heat 1 text"],
  ["--heat-app-ink-low", "--heat-app-2", 4.5, "app heat 2 text"],
  ["--heat-app-ink-high", "--heat-app-3", 4.5, "app heat 3 text"],
  ["--heat-app-ink-high", "--heat-app-4", 4.5, "app heat 4 text"],
  ["--cat-stdlib-ink", "--cat-stdlib-fill", 4.5, "stdlib text"],
  ["--cat-stdlib-dim-ink", "--cat-stdlib-dim-fill", 4.5, "stdlib dimmed text"],
  ["--cat-framework-ink", "--cat-framework-fill", 4.5, "framework text"],
  ["--cat-framework-dim-ink", "--cat-framework-dim-fill", 4.5, "framework dimmed text"],
];

let failed = 0;
for (const [mode, vars] of Object.entries(themes)) {
  console.log(`\n=== ${mode.toUpperCase()} THEME CONTRAST CHECK ===`);
  for (const [fgKey, bgKey, min, label] of PAIRS) {
    const fg = vars[fgKey];
    const bg = vars[bgKey];
    if (!fg || !bg || !fg.startsWith("#") || !bg.startsWith("#")) {
      console.log(`  SKIP  ${label} (${fgKey}=${fg}, ${bgKey}=${bg})`);
      continue;
    }
    const ratio = contrast(fg, bg);
    const ok = ratio >= min;
    if (!ok) failed += 1;
    const tag = ok ? "PASS" : "FAIL";
    console.log(
      `  ${tag}  ${ratio.toFixed(2)}:1  (min ${min}:1)  ${label} [${fg} on ${bg}]`,
    );
  }
}

console.log(`\nResult: ${failed === 0 ? "ALL PAIRS PASS WCAG AA" : `${failed} FAILING PAIR(S)`}`);
process.exit(failed === 0 ? 0 : 1);
