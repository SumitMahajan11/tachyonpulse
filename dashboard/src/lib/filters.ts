/**
 * Live flamegraph filtering helpers (reuses the existing classifier).
 */

import { classifyFrame } from "./classify";
import type { FlameNode } from "./folded";

export interface LiveFilterOptions {
  /** Hide frames whose inclusive value is strictly below this percentage of total. */
  minSharePct: number;
  /** Hide framework / third-party frames, promoting their visible children. */
  hideFramework: boolean;
}

/**
 * Return a filtered copy of `root`. Keeps `root.value` unchanged so displayed
 * percentages remain relative to the full snapshot total.
 */
export function filterFlameTree(
  root: FlameNode,
  options: LiveFilterOptions,
): FlameNode {
  const { minSharePct, hideFramework } = options;
  if (minSharePct <= 0 && !hideFramework) {
    return root;
  }

  const total = root.value;
  const minValue = minSharePct > 0 && total > 0 ? (minSharePct / 100) * total : 0;

  function transformChildren(children: FlameNode[]): FlameNode[] {
    const out: FlameNode[] = [];
    for (const child of children) {
      if (child.value < minValue) {
        continue;
      }

      if (hideFramework && child.kind === "sync") {
        const category = classifyFrame({
          raw: child.raw,
          name: child.name,
          file: child.file,
          kind: child.kind,
        });
        if (category === "framework") {
          out.push(...transformChildren(child.children));
          continue;
        }
      }

      out.push({
        ...child,
        children: transformChildren(child.children),
      });
    }
    return out;
  }

  return {
    ...root,
    children: transformChildren(root.children),
  };
}
