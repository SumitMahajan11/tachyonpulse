import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import day8SampleText from "../public/samples/day8-raw.folded?raw";
import day16SelfText from "../public/samples/day16-diff.json?raw";
import day16CumText from "../public/samples/day16-diff-cumulative.json?raw";
import blockersSampleText from "../public/samples/mid-review-blockers-20ms.jsonl?raw";
import { App } from "./App";

describe("App", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const s = String(url);
        if (s.includes("day16-diff-cumulative.json")) {
          return { ok: true, status: 200, text: async () => day16CumText };
        }
        if (s.includes("day16-diff.json")) {
          return { ok: true, status: 200, text: async () => day16SelfText };
        }
        if (s.includes("blockers")) {
          return { ok: true, status: 200, text: async () => blockersSampleText };
        }
        return { ok: true, status: 200, text: async () => day8SampleText };
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  it("toggles between dark and light themes", async () => {
    render(<App />);
    await screen.findByRole("img", { name: /Flamegraph with/i });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    const toggle = screen.getByRole("button", { name: /Switch to light theme/i });
    fireEvent.click(toggle);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    const toggleBack = screen.getByRole("button", { name: /Switch to dark theme/i });
    fireEvent.click(toggleBack);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("switches across all four views with real data and opens shortcuts overlay", async () => {
    render(<App />);
    await screen.findByRole("img", { name: /Flamegraph with/i });

    // Top functions tab
    fireEvent.click(screen.getByRole("tab", { name: /Top functions/i }));
    await screen.findByRole("heading", { name: /Top functions/i });
    expect(screen.getByText("_cpu_burn")).toBeTruthy();

    // Blockers tab
    fireEvent.click(screen.getByRole("tab", { name: /Blockers/i }));
    await screen.findByRole("heading", { name: /Event-loop blocker events/i });
    await screen.findAllByText("main.py:90");

    // Compare tab
    fireEvent.click(screen.getByRole("tab", { name: /Compare/i }));
    await screen.findByRole("heading", { name: /Snapshot comparison/i });
    expect(screen.getAllByText("main.py:block").length).toBeGreaterThanOrEqual(1);

    // Keyboard shortcuts modal via "?" key
    fireEvent.keyDown(window, { key: "?" });
    await screen.findByRole("dialog");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
