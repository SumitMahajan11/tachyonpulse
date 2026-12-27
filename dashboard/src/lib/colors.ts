/**
 * Semantic color and perceptual self-time heat helpers for TachyonPulse.
 *
 * Every foreground/background pair is calibrated for WCAG AA (>= 4.5:1 for
 * normal text) in both dark and light themes. CSS variables in `tokens.css`
 * remain the single source of truth for rendered colors.
 */

import type { FrameCategory } from "./classify";

export type ThemeMode = "dark" | "light";

export interface FrameColorPair {
  fill: string;
  text: string;
  stroke: string;
  heatLevel: number;
}

/**
 * Number of discrete perceptual heat steps mapped from self-time share (0..1).
 * 0 = negligible self time (cool/quiet), 4 = dominant hotspot (vivid/intense).
 */
export const HEAT_STEPS = 5;

/**
 * Map a frame's self-time share (0 to 1) to a discrete perceptual heat level (0..4).
 * Uses a mild power curve (sqrt) so moderate hotspots (5–20% self time) remain
 * visually distinct from 0% wrapper frames without flattening 50%+ hotspots.
 */
export function computeHeatLevel(selfShare: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(selfShare) ? selfShare : 0));
  if (clamped <= 0.002) {
    return 0;
  }
  const curved = Math.pow(clamped, 0.55);
  return Math.min(HEAT_STEPS - 1, Math.max(1, Math.floor(curved * (HEAT_STEPS - 1)) + 1));
}

/**
 * Resolve CSS token references for a flamegraph box based on semantic category,
 * self-time share (heat), and search highlight state.
 */
export function getFlameFrameColors(
  category: FrameCategory,
  selfShare: number,
  isSearchMatch: boolean,
  isPinned: boolean,
  isDimmed: boolean,
): FrameColorPair {
  const heatLevel = computeHeatLevel(selfShare);

  if (isSearchMatch) {
    return {
      fill: "var(--match-fill)",
      text: "var(--match-ink)",
      stroke: "var(--match-stroke)",
      heatLevel,
    };
  }

  if (category === "root") {
    return {
      fill: "var(--cat-root-fill)",
      text: "var(--cat-root-ink)",
      stroke: "var(--cat-root-stroke)",
      heatLevel: 0,
    };
  }

  if (category === "thread") {
    return {
      fill: "var(--cat-thread-fill)",
      text: "var(--cat-thread-ink)",
      stroke: "var(--cat-thread-stroke)",
      heatLevel: 0,
    };
  }

  if (category === "async") {
    return {
      fill: `var(--heat-async-${Math.min(2, Math.floor(heatLevel / 2))})`,
      text: "var(--cat-async-ink)",
      stroke: isPinned ? "var(--pin-stroke)" : "var(--cat-async-stroke)",
      heatLevel,
    };
  }

  if (category === "app") {
    return {
      fill: `var(--heat-app-${heatLevel})`,
      text: heatLevel >= 3 ? "var(--heat-app-ink-high)" : "var(--heat-app-ink-low)",
      stroke: isPinned ? "var(--pin-stroke)" : "var(--cat-app-stroke)",
      heatLevel,
    };
  }

  if (category === "stdlib") {
    return {
      fill: isDimmed ? "var(--cat-stdlib-dim-fill)" : "var(--cat-stdlib-fill)",
      text: isDimmed ? "var(--cat-stdlib-dim-ink)" : "var(--cat-stdlib-ink)",
      stroke: isPinned ? "var(--pin-stroke)" : "var(--cat-stdlib-stroke)",
      heatLevel,
    };
  }

  // framework / third-party (intentionally de-emphasized so user code pops)
  return {
    fill: isDimmed ? "var(--cat-framework-dim-fill)" : "var(--cat-framework-fill)",
    text: isDimmed ? "var(--cat-framework-dim-ink)" : "var(--cat-framework-ink)",
    stroke: isPinned ? "var(--pin-stroke)" : "var(--cat-framework-stroke)",
    heatLevel,
  };
}
