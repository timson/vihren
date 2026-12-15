import { describe, it, expect } from "vitest";
import {
  buildDiffFlamegraphLayout,
  buildDiffFunctionTable,
  classifyDiff,
  getDiffFrameColor
} from "./diff";
import type { FlamegraphNode } from "../types";

const baseline: FlamegraphNode = {
  name: "All",
  value: 100,
  children: [
    {
      name: "api",
      value: 100,
      children: [
        { name: "json.Marshal", value: 20, language: "Go" },
        { name: "oldCache", value: 30, language: "Go" },
        { name: "stableWork", value: 50, language: "Go" }
      ]
    }
  ]
};

// Total doubled (200) to verify normalized % diff rather than raw sample diff!
const comparison: FlamegraphNode = {
  name: "All",
  value: 200,
  children: [
    {
      name: "api",
      value: 200,
      children: [
        { name: "json.Marshal", value: 80, language: "Go" }, // 40% vs 20% => +20pp regression
        { name: "newAuth", value: 20, language: "Go" }, // 10% vs 0% => NEW
        { name: "stableWork", value: 100, language: "Go" } // 50% vs 50% => unchanged
        // oldCache removed => 0% vs 30% => -30pp REMOVED
      ]
    }
  ]
};

describe("buildDiffFlamegraphLayout", () => {
  it("computes normalized percentage-point deltas and statuses across differing totals", () => {
    const layout = buildDiffFlamegraphLayout(baseline, comparison);
    expect(layout).not.toBeNull();
    expect(layout!.baseTotal).toBe(100);
    expect(layout!.compTotal).toBe(200);

    const byName = new Map(layout!.frames.map((f) => [f.name, f]));

    const json = byName.get("json.Marshal")!;
    expect(json.basePct).toBeCloseTo(20);
    expect(json.compPct).toBeCloseTo(40);
    expect(json.deltaPct).toBeCloseTo(20);
    expect(json.status).toBe("regression");

    const newAuth = byName.get("newAuth")!;
    expect(newAuth.status).toBe("new");
    expect(newAuth.deltaPct).toBeCloseTo(10);

    const oldCache = byName.get("oldCache")!;
    expect(oldCache.status).toBe("removed");
    expect(oldCache.deltaPct).toBeCloseTo(-30);

    const stable = byName.get("stableWork")!;
    expect(stable.status).toBe("unchanged");
    expect(stable.deltaPct).toBeCloseTo(0);
  });

  it("produces diverging colors for regressions, improvements, and unchanged frames", () => {
    const layout = buildDiffFlamegraphLayout(baseline, comparison)!;
    const byName = new Map(layout.frames.map((f) => [f.name, f]));

    const regColor = getDiffFrameColor(byName.get("json.Marshal")!, true);
    const impColor = getDiffFrameColor(byName.get("oldCache")!, true);
    const flatColor = getDiffFrameColor(byName.get("stableWork")!, true);

    expect(regColor).toMatch(/^hsl\(354,/);
    expect(impColor).toMatch(/^hsl\(166,/);
    expect(flatColor).toBe("#232b3e");
  });
});

describe("buildDiffFunctionTable & classifyDiff", () => {
  it("builds regression table sorted by largest absolute self delta", () => {
    const rows = buildDiffFunctionTable(baseline, comparison);
    const oldCache = rows.find((r) => r.name === "oldCache")!;
    const json = rows.find((r) => r.name === "json.Marshal")!;
    const newAuth = rows.find((r) => r.name === "newAuth")!;

    expect(oldCache.selfDeltaPct).toBeCloseTo(-30);
    expect(json.selfDeltaPct).toBeCloseTo(20);
    expect(newAuth.status).toBe("new");
    expect(rows[0].name).toBe("oldCache"); // |−30| > |+20|
  });

  it("classifies statuses accurately", () => {
    expect(classifyDiff(0, 10, 5)).toBe("new");
    expect(classifyDiff(10, 0, -5)).toBe("removed");
    expect(classifyDiff(10, 20, 2.5)).toBe("regression");
    expect(classifyDiff(20, 10, -2.5)).toBe("improvement");
    expect(classifyDiff(10, 10, 0.01)).toBe("unchanged");
  });
});
