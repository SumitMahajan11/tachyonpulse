import { describe, expect, it } from "vitest";
import { computeHeatLevel, getFlameFrameColors, HEAT_STEPS } from "./colors";

describe("colors", () => {
  it("maps self-time share monotonically to perceptual heat steps", () => {
    expect(computeHeatLevel(0)).toBe(0);
    expect(computeHeatLevel(0.001)).toBe(0);
    expect(computeHeatLevel(0.05)).toBeGreaterThanOrEqual(1);
    expect(computeHeatLevel(0.5)).toBeGreaterThanOrEqual(computeHeatLevel(0.05));
    expect(computeHeatLevel(1)).toBe(HEAT_STEPS - 1);
  });

  it("clamps out-of-range inputs safely", () => {
    expect(computeHeatLevel(-0.2)).toBe(0);
    expect(computeHeatLevel(Number.NaN)).toBe(0);
    expect(computeHeatLevel(5)).toBe(HEAT_STEPS - 1);
  });

  it("returns match highlight colors when search matches", () => {
    const colors = getFlameFrameColors("app", 0.5, true, false, false);
    expect(colors.fill).toBe("var(--match-fill)");
    expect(colors.text).toBe("var(--match-ink)");
  });

  it("returns distinct dim tokens for collapsed/de-emphasized framework frames", () => {
    const full = getFlameFrameColors("framework", 0, false, false, false);
    const dimmed = getFlameFrameColors("framework", 0, false, false, true);
    expect(full.fill).toBe("var(--cat-framework-fill)");
    expect(dimmed.fill).toBe("var(--cat-framework-dim-fill)");
  });
});
