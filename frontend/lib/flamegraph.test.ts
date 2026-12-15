import { describe, it, expect } from "vitest";
import {
  filterFlamegraphData,
  pruneHiddenFrames,
  shortenSymbolName,
  extractPackageName,
  runtimeColors,
  runtimeColorsDark,
  legendItems,
  allRuntimeKeys,
  buildFlamegraphLayout,
  buildSandwichData,
  computeSearchStats,
  aggregateTopFunctions,
  aggregateTopGroups,
  getBreadcrumbChain,
  getRuntimeDistribution,
  getFrameFillColor
} from "./flamegraph";
import type { FlamegraphNode } from "../types";

describe("runtimeColors", () => {
  it("has a color for every runtime key", () => {
    for (const key of allRuntimeKeys) {
      expect(runtimeColors[key]).toBeTruthy();
    }
  });
});

describe("legendItems", () => {
  it("has one item per runtime key", () => {
    expect(legendItems).toHaveLength(allRuntimeKeys.length);
    const keys = legendItems.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length); // no duplicates
  });

  it("every item has a label and color", () => {
    for (const item of legendItems) {
      expect(item.label).toBeTruthy();
      expect(item.color).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});

describe("filterFlamegraphData", () => {
  const tree: FlamegraphNode = {
    name: "root",
    children: [
      {
        name: "com.example.Main",
        value: 100,
        language: "Java",
        children: [
          { name: "com.example.Main.run", value: 60, language: "Java" },
          { name: "libc.so.malloc", value: 40, language: "C++" },
        ],
      },
      {
        name: "app.handler",
        value: 50,
        language: "Python",
      },
      {
        name: "net/http.ListenAndServe",
        value: 30,
        language: "Go",
      },
    ],
  };

  it("returns all data when all runtimes enabled, renames root to All", () => {
    const result = filterFlamegraphData(tree, [...allRuntimeKeys]);
    expect(result).not.toBeNull();
    expect(result!.name).toBe("All");
    // Root value should be sum of children
    expect(result!.value).toBe(180); // 100 + 50 + 30
  });

  it("filters to only Java runtime", () => {
    const result = filterFlamegraphData(tree, ["java"]);
    expect(result).not.toBeNull();
    expect(result!.name).toBe("All");
    // Should keep Java branch and C++ child is pruned (leaf with wrong runtime)
    const children = result!.children ?? [];
    // Java node is kept; Python and Go are leaf-only so pruned
    const names = children.map((c) => c.name);
    expect(names).toContain("com.example.Main");
    expect(names).not.toContain("app.handler");
    expect(names).not.toContain("net/http.ListenAndServe");
  });

  it("filters to only Python runtime", () => {
    const result = filterFlamegraphData(tree, ["python"]);
    expect(result).not.toBeNull();
    const children = result!.children ?? [];
    const names = children.map((c) => c.name);
    expect(names).toContain("app.handler");
    expect(names).not.toContain("com.example.Main");
  });

  it("keeps parent nodes that have matching descendants", () => {
    const result = filterFlamegraphData(tree, ["cpp"]);
    expect(result).not.toBeNull();
    const children = result!.children ?? [];
    // com.example.Main (Java) should be kept as a parent because it has a C++ child
    const javaNode = children.find((c) => c.name === "com.example.Main");
    expect(javaNode).toBeTruthy();
    const cppChild = javaNode!.children?.find(
      (c) => c.name === "libc.so.malloc"
    );
    expect(cppChild).toBeTruthy();
  });

  it("returns null when no runtimes match", () => {
    const result = filterFlamegraphData(tree, ["dotnet"]);
    // Root should still exist but with no children, value 0
    expect(result).not.toBeNull();
    expect(result!.children).toHaveLength(0);
    expect(result!.value).toBe(0);
  });

  it("recalculates parent values from filtered children", () => {
    const result = filterFlamegraphData(tree, ["java"]);
    expect(result).not.toBeNull();
    const javaNode = result!.children?.find(
      (c) => c.name === "com.example.Main"
    );
    expect(javaNode).toBeTruthy();
    // Only the Java child (60) should remain, C++ (40) pruned
    expect(javaNode!.value).toBe(60);
  });

  it("handles tree with no children", () => {
    const leaf: FlamegraphNode = { name: "root", value: 10 };
    const result = filterFlamegraphData(leaf, [...allRuntimeKeys]);
    expect(result).not.toBeNull();
    expect(result!.value).toBe(10);
  });

  it("handles multiple runtimes filter", () => {
    const result = filterFlamegraphData(tree, ["java", "go"]);
    expect(result).not.toBeNull();
    const names = (result!.children ?? []).map((c) => c.name);
    expect(names).toContain("com.example.Main");
    expect(names).toContain("net/http.ListenAndServe");
    expect(names).not.toContain("app.handler");
  });
});

describe("buildFlamegraphLayout & search stats", () => {
  const sampleTree: FlamegraphNode = {
    name: "root",
    value: 100,
    children: [
      {
        name: "api-server",
        value: 70,
        children: [
          {
            name: "net/http.ServeHTTP",
            value: 50,
            language: "Go",
            children: [
              {
                name: "net/http.readRequest",
                value: 20,
                language: "Go"
              }
            ]
          },
          {
            name: "runtime.gcBgMarkWorker",
            value: 20,
            language: "Go"
          }
        ]
      },
      {
        name: "worker",
        value: 30,
        children: [
          {
            name: "encoding/json.Unmarshal",
            value: 30,
            language: "Go"
          }
        ]
      }
    ]
  };

  it("builds normalized layout frames with accurate self values and coordinates", () => {
    const layout = buildFlamegraphLayout(sampleTree);
    expect(layout.totalValue).toBe(100);
    expect(layout.maxDepth).toBe(3);

    const root = layout.frames[0];
    expect(root.name).toBe("All");
    expect(root.isRoot).toBe(true);
    expect(root.xStart).toBe(0);
    expect(root.xEnd).toBe(1);

    const serveHttp = layout.frames.find((f) => f.name === "net/http.ServeHTTP")!;
    expect(serveHttp).toBeDefined();
    expect(serveHttp.value).toBe(50);
    expect(serveHttp.selfValue).toBe(30); // 50 - 20 child
    expect(serveHttp.xStart).toBeCloseTo(0);
    expect(serveHttp.xEnd).toBeCloseTo(0.5);
  });

  it("deduplicates overlapping parent+child search matches", () => {
    const layout = buildFlamegraphLayout(sampleTree);
    // Both net/http.ServeHTTP (50) and its child net/http.readRequest (20) match "net/http"
    // Merged coverage must be 50%, NOT 70%!
    const stats = computeSearchStats(layout, "net/http", null);
    expect(stats.matchCount).toBe(2);
    expect(stats.matchedSamples).toBe(50);
    expect(stats.matchedPercent).toBeCloseTo(50);
  });

  it("returns breadcrumb chain from root to focused frame", () => {
    const layout = buildFlamegraphLayout(sampleTree);
    const leaf = layout.frames.find((f) => f.name === "net/http.readRequest")!;
    const chain = getBreadcrumbChain(layout.frames, leaf.id);
    expect(chain.map((f) => f.name)).toEqual([
      "All",
      "api-server",
      "net/http.ServeHTTP",
      "net/http.readRequest"
    ]);
  });

  it("provides dark palette colors and fill colors across color modes", () => {
    const layout = buildFlamegraphLayout(sampleTree);
    const frame = layout.frames.find((f) => f.name === "net/http.ServeHTTP")!;
    for (const key of allRuntimeKeys) {
      expect(runtimeColorsDark[key]).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
    expect(getFrameFillColor(frame, "runtime", false, 30)).toBe(runtimeColors.go);
    expect(getFrameFillColor(frame, "runtime", true, 30)).toBe(runtimeColorsDark.go);
    expect(getFrameFillColor(frame, "heat", true, 30)).toMatch(/^hsl\(/);
    expect(getFrameFillColor(frame, "package", false, 30)).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it("computes runtime distribution across leaf self samples", () => {
    const dist = getRuntimeDistribution(sampleTree);
    expect(dist.go).toBe(100);
  });
});

describe("aggregateTopFunctions", () => {
  it("aggregates self and deduplicated total time across recursive and duplicate frames", () => {
    const recursiveTree: FlamegraphNode = {
      name: "root",
      value: 100,
      children: [
        {
          name: "app",
          value: 100,
          children: [
            {
              name: "fib",
              value: 60,
              language: "Go",
              children: [
                {
                  name: "fib",
                  value: 40,
                  language: "Go"
                }
              ]
            },
            {
              name: "fib",
              value: 40,
              language: "Go"
            }
          ]
        }
      ]
    };

    const rows = aggregateTopFunctions(recursiveTree);
    const fib = rows.find((r) => r.name === "fib")!;
    expect(fib).toBeDefined();
    // Self: (60 - 40) + 40 + 40 = 100
    expect(fib.selfValue).toBe(100);
    // Total: outer 60 (inner 40 deduplicated as recursion) + sibling 40 = 100
    expect(fib.totalValue).toBe(100);
    expect(fib.occurrences).toBe(3);
  });
});

describe("pruneHiddenFrames", () => {
  const tree: FlamegraphNode = {
    name: "All",
    value: 100,
    children: [
      {
        name: "app",
        value: 100,
        children: [
          { name: "ep_poll", value: 70, language: "Kernel" },
          { name: "handleReq", value: 20, language: "Go" }
          // app has 10 self samples (100 - 70 - 20)
        ]
      }
    ]
  };

  it("prunes hidden frame and subtracts its weight while preserving parent self time", () => {
    const pruned = pruneHiddenFrames(tree, ["ep_poll"]);
    expect(pruned).not.toBeNull();
    expect(pruned!.value).toBe(30); // 100 - 70
    const app = pruned!.children![0];
    expect(app.value).toBe(30); // 10 self + 20 handleReq
    expect(app.children!.map((c) => c.name)).toEqual(["handleReq"]);
  });
});

describe("buildSandwichData", () => {
  const tree: FlamegraphNode = {
    name: "All",
    value: 100,
    children: [
      {
        name: "api",
        value: 100,
        children: [
          {
            name: "handlerA",
            value: 60,
            language: "Go",
            children: [
              {
                name: "json.Marshal",
                value: 60,
                language: "Go",
                children: [{ name: "mallocgc", value: 40, language: "Go" }]
              }
            ]
          },
          {
            name: "handlerB",
            value: 40,
            language: "Go",
            children: [
              {
                name: "json.Marshal",
                value: 30,
                language: "Go",
                children: [{ name: "reflect.Value", value: 15, language: "Go" }]
              }
            ]
          }
        ]
      }
    ]
  };

  it("merges callers, callees, and stats across all occurrences", () => {
    const sw = buildSandwichData(tree, "json.Marshal");
    expect(sw).not.toBeNull();
    expect(sw!.occurrences).toBe(2);
    expect(sw!.totalValue).toBe(90);
    expect(sw!.selfValue).toBe(35); // (60-40) + (30-15)
    expect(sw!.totalPercent).toBeCloseTo(90);
    expect(sw!.directCallers.map((c) => [c.name, c.value])).toEqual([
      ["handlerA", 60],
      ["handlerB", 30]
    ]);
    expect(sw!.directCallees.map((c) => [c.name, c.value])).toEqual([
      ["mallocgc", 40],
      ["reflect.Value", 15]
    ]);
  });
});

describe("left-heavy sort, regex search, symbol shortening & package rollup", () => {
  const tree: FlamegraphNode = {
    name: "All",
    value: 100,
    children: [
      { name: "alpha", value: 20, language: "Go" },
      { name: "zeta", value: 80, language: "Go" }
    ]
  };

  it("sorts hottest first in left-heavy mode and alphabetically in alphabetical mode", () => {
    const leftHeavy = buildFlamegraphLayout(tree, "left-heavy");
    expect(leftHeavy.byDepth[1].map((f) => f.name)).toEqual(["zeta", "alpha"]);

    const alpha = buildFlamegraphLayout(tree, "alphabetical");
    expect(alpha.byDepth[1].map((f) => f.name)).toEqual(["alpha", "zeta"]);
  });

  it("supports regex search and reports invalid regex errors cleanly", () => {
    const layout = buildFlamegraphLayout(tree);
    const ok = computeSearchStats(layout, "^(alpha|zeta)$", null, true);
    expect(ok.regexError).toBeNull();
    expect(ok.matchCount).toBe(2);
    expect(ok.matchedPercent).toBeCloseTo(100);

    const bad = computeSearchStats(layout, "[unclosed", null, true);
    expect(bad.regexError).toBeTruthy();
    expect(bad.matchCount).toBe(0);
  });

  it("shortens long symbols across Go, Rust, Python, and Java", () => {
    expect(
      shortenSymbolName("github.com/grafana/grafana/pkg/api.(*HTTPServer).QueryData")
    ).toBe("api.(*HTTPServer).QueryData");
    expect(
      shortenSymbolName("tokio::runtime::scheduler::multi_thread::worker::run")
    ).toBe("worker::run");
    expect(
      shortenSymbolName("py::run_worker:/app/services/worker.py:42")
    ).toBe("run_worker (worker.py:42)");
    expect(
      shortenSymbolName("com.company.billing.OrderProcessor.charge")
    ).toBe("OrderProcessor.charge");
  });

  it("extracts package names and rolls up top packages", () => {
    expect(
      extractPackageName("github.com/org/app/pkg/api.(*Server).Serve", "go")
    ).toBe("github.com/org/app/pkg/api");
    expect(extractPackageName("tokio::runtime::task::poll", "rust")).toBe(
      "tokio::runtime"
    );

    const pkgTree: FlamegraphNode = {
      name: "All",
      value: 100,
      children: [
        {
          name: "app",
          value: 100,
          children: [
            { name: "net/http.(*conn).serve", value: 60, language: "Go" },
            { name: "net/http.readRequest", value: 40, language: "Go" }
          ]
        }
      ]
    };
    const pkgs = aggregateTopGroups(pkgTree, "package");
    const httpPkg = pkgs.find((p) => p.name === "net/http");
    expect(httpPkg?.selfValue).toBe(100);
  });
});
