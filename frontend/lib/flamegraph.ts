import type {
  FlamegraphColorMode,
  FlamegraphNode,
  FlamegraphResponse,
  FlamegraphSortOrder,
  LegendItem,
  RuntimeKey
} from "../types";

export const runtimeColors: Record<RuntimeKey, string> = {
  appid: "#a5b4fc",
  java: "#fdba74",
  python: "#fde047",
  php: "#d8b4fe",
  ruby: "#fca5a5",
  node: "#6ee7b7",
  dotnet: "#93c5fd",
  cpp: "#7dd3fc",
  kernel: "#f9a8d4",
  go: "#67e8f9",
  rust: "#e6b89c",
  other: "#c4b5fd"
};

// Tuned slightly deeper/richer for crisp readability with light text in dark mode
export const runtimeColorsDark: Record<RuntimeKey, string> = {
  appid: "#4f46e5",
  java: "#c2571a",
  python: "#a67c10",
  php: "#7e3af2",
  ruby: "#be2e3d",
  node: "#0f8a62",
  dotnet: "#2563eb",
  cpp: "#0284c7",
  kernel: "#be3475",
  go: "#0891b2",
  rust: "#9e5c3b",
  other: "#6d48c7"
};

export const legendItems: LegendItem[] = [
  { key: "appid", label: "Appid", color: runtimeColors.appid },
  { key: "java", label: "Java", color: runtimeColors.java },
  { key: "python", label: "Python", color: runtimeColors.python },
  { key: "php", label: "PHP", color: runtimeColors.php },
  { key: "ruby", label: "Ruby", color: runtimeColors.ruby },
  { key: "node", label: "Node", color: runtimeColors.node },
  { key: "dotnet", label: ".NET", color: runtimeColors.dotnet },
  { key: "cpp", label: "C++", color: runtimeColors.cpp },
  { key: "kernel", label: "Kernel", color: runtimeColors.kernel },
  { key: "go", label: "Go", color: runtimeColors.go },
  { key: "rust", label: "Rust", color: runtimeColors.rust },
  { key: "other", label: "Other", color: runtimeColors.other }
];

export const allRuntimeKeys = legendItems.map((item) => item.key);

const runtimeKeyMap: Record<string, RuntimeKey> = {
  appid: "appid",
  java: "java",
  "java (inl)": "java",
  "java (c1)": "java",
  "java (interpreted)": "java",
  python: "python",
  "python (native)": "python",
  php: "php",
  ruby: "ruby",
  node: "node",
  ".net": "dotnet",
  "c++": "cpp",
  kernel: "kernel",
  go: "go",
  rust: "rust",
  other: "other"
};

export function resolveRuntimeKey(language?: string | null): RuntimeKey {
  if (!language) {
    return "other";
  }
  return runtimeKeyMap[String(language).toLowerCase()] ?? "other";
}

export function getRuntimeLabel(language?: string | null): string {
  if (!language) return "Other";
  return String(language);
}

const getNodeRuntimeKeyOrNull = (node: FlamegraphNode): RuntimeKey | null => {
  if (!node.language) {
    return null;
  }
  return runtimeKeyMap[String(node.language).toLowerCase()] ?? "other";
};

export const filterFlamegraphData = (
  data: FlamegraphResponse,
  enabledRuntimes: RuntimeKey[]
): FlamegraphResponse | null => {
  const normalizeRoot = (node: FlamegraphResponse) => {
    const children = node.children ?? [];
    if (children.length === 0) {
      return node;
    }
    const value = children.reduce((sum, child) => sum + (child.value ?? 0), 0);
    return { ...node, value };
  };

  if (enabledRuntimes.length === allRuntimeKeys.length) {
    const nodeName = data.name?.toLowerCase?.() ?? "";
    const normalized = normalizeRoot(data);
    return nodeName === "root" ? { ...normalized, name: "All" } : normalized;
  }

  const enabled = new Set(enabledRuntimes);
  const filterNode = (node: FlamegraphNode): FlamegraphNode | null => {
    const nodeName = node.name?.toLowerCase?.() ?? "";
    const isRoot = nodeName === "all" || nodeName === "root";
    const runtimeKey = getNodeRuntimeKeyOrNull(node);
    const children = node.children
      ?.map(filterNode)
      .filter((child): child is FlamegraphNode => Boolean(child));
    const hasChildren = Boolean(children && children.length > 0);
    const childrenValue = children?.reduce(
      (sum, child) => sum + (child.value ?? 0),
      0
    );
    const nodeValue =
      hasChildren && typeof childrenValue === "number"
        ? childrenValue
        : node.value ?? 0;

    if (isRoot) {
      return {
        ...node,
        name: node.name === "root" ? "All" : node.name,
        children,
        value: nodeValue
      };
    }
    if (runtimeKey && enabled.has(runtimeKey)) {
      return { ...node, children, value: nodeValue };
    }
    if (hasChildren) {
      return { ...node, children, value: nodeValue };
    }
    return null;
  };

  const filtered = filterNode(data);
  if (!filtered) {
    return null;
  }
  return normalizeRoot(filtered);
};

/**
 * Prunes any frame matching `hiddenFrames` (along with its subtree) and subtracts
 * pruned weights from ancestor nodes so remaining frames re-normalize cleanly to 100%.
 */
export function pruneHiddenFrames(
  data: FlamegraphNode,
  hiddenFrames: string[]
): FlamegraphNode | null {
  if (hiddenFrames.length === 0) return data;
  const hiddenSet = new Set(hiddenFrames);

  const visit = (
    node: FlamegraphNode,
    depth: number
  ): { node: FlamegraphNode | null; prunedWeight: number } => {
    const nameLower = node.name?.toLowerCase() ?? "";
    const isRoot = depth === 0 && (nameLower === "all" || nameLower === "root");
    const children = node.children ?? [];
    const childrenSum = children.reduce((sum, c) => sum + (c.value ?? 0), 0);
    const origVal = Math.max(node.value ?? 0, childrenSum);

    if (!isRoot && hiddenSet.has(node.name)) {
      return { node: null, prunedWeight: origVal };
    }

    let prunedFromChildren = 0;
    const nextChildren: FlamegraphNode[] = [];
    for (const child of children) {
      const res = visit(child, depth + 1);
      prunedFromChildren += res.prunedWeight;
      if (res.node) {
        nextChildren.push(res.node);
      }
    }

    const nextVal = Math.max(0, origVal - prunedFromChildren);
    if (!isRoot && nextVal <= 0) {
      return { node: null, prunedWeight: origVal };
    }

    return {
      node: {
        ...node,
        value: nextVal,
        children: nextChildren
      },
      prunedWeight: prunedFromChildren
    };
  };

  const res = visit(data, 0);
  if (!res.node) return null;
  return res.node;
}

/**
 * Produces a concise display symbol for narrow flamegraph cells while
 * keeping full symbol names for tooltips, copy, and search.
 */
export function shortenSymbolName(name: string): string {
  if (!name || name.length <= 24) return name;

  // Python 3.12+ perf trampoline: py::func:/app/dir/file.py:42
  if (name.startsWith("py::")) {
    const rest = name.slice(4);
    const colonIdx = rest.indexOf(":");
    if (colonIdx > 0) {
      const fn = rest.slice(0, colonIdx);
      const loc = rest.slice(colonIdx + 1);
      const slash = loc.lastIndexOf("/");
      const shortLoc = slash >= 0 ? loc.slice(slash + 1) : loc;
      return `${fn} (${shortLoc})`;
    }
  }

  // Go package paths: github.com/org/repo/pkg/api.(*Server).Serve -> api.(*Server).Serve
  const lastSlash = name.lastIndexOf("/");
  if (lastSlash >= 0 && lastSlash < name.length - 1 && !name.includes("::")) {
    return name.slice(lastSlash + 1);
  }

  // C++ / Rust namespaces: keep trailing 2 meaningful segments
  if (name.includes("::")) {
    const parts = name.split("::");
    if (parts.length > 2) {
      const last = parts[parts.length - 1];
      if (last.startsWith("{") && parts.length >= 3) {
        return parts.slice(-2).join("::");
      }
      return parts.slice(-2).join("::");
    }
  }

  // Java / dotted namespaces: com.company.service.OrderHandler.process -> OrderHandler.process
  if (!name.includes(" ") && !name.includes("/")) {
    const dotParts = name.split(".");
    if (dotParts.length >= 4) {
      return dotParts.slice(-2).join(".");
    }
  }

  return name;
}

/**
 * Extracts a high-level package / crate / module bucket for Top Table grouping.
 */
export function extractPackageName(
  name: string,
  runtimeKey: RuntimeKey
): string {
  if (!name) return "Other";
  if (runtimeKey === "kernel") return "Kernel";
  if (runtimeKey === "appid") return name;

  // Python perf trampoline
  if (name.startsWith("py::")) {
    const loc = name.slice(4).split(":")[1] ?? "";
    const file = loc.slice(loc.lastIndexOf("/") + 1);
    return file || "python";
  }

  // Go packages with path: github.com/a/b/pkg.(*T).M -> github.com/a/b/pkg
  if (name.includes("/") && !name.includes("::")) {
    const lastSlash = name.lastIndexOf("/");
    const afterSlash = name.slice(lastSlash + 1);
    const firstDot = afterSlash.indexOf(".");
    if (firstDot > 0) {
      return name.slice(0, lastSlash + 1 + firstDot);
    }
    return name.slice(0, lastSlash);
  }

  // Rust / C++ namespaces
  if (name.includes("::")) {
    const cleaned = name.startsWith("<") ? name.slice(1) : name;
    const parts = cleaned.split("::");
    if (parts.length >= 2) {
      return `${parts[0]}::${parts[1].split(/[<(]/)[0]}`;
    }
    return parts[0];
  }

  // Go stdlib or Java dotted
  const dotParts = name.split(".");
  if (dotParts.length >= 3) {
    return dotParts.slice(0, -1).join(".");
  }
  if (dotParts.length === 2) {
    return dotParts[0];
  }

  return getRuntimeLabel(
    legendItems.find((i) => i.key === runtimeKey)?.label ?? "Other"
  );
}

export type LayoutFrame = {
  id: number;
  parentId: number | null;
  name: string;
  nameLower: string;
  language: string;
  runtimeKey: RuntimeKey;
  depth: number;
  value: number;
  selfValue: number;
  xStart: number; // normalized [0, 1] relative to root
  xEnd: number; // normalized [0, 1] relative to root
  isRoot: boolean;
  isAppLevel: boolean;
};

export type FlamegraphLayout = {
  frames: LayoutFrame[];
  byDepth: LayoutFrame[][];
  maxDepth: number;
  totalValue: number;
};

function nodeEffectiveValue(node: FlamegraphNode): number {
  const children = node.children ?? [];
  const childrenSum = children.reduce((sum, c) => sum + (c.value ?? 0), 0);
  return Math.max(node.value ?? 0, childrenSum);
}

export function buildFlamegraphLayout(
  root: FlamegraphNode,
  sortOrder: FlamegraphSortOrder = "left-heavy"
): FlamegraphLayout {
  const normalizedRoot: FlamegraphNode =
    root.name?.toLowerCase() === "root" ? { ...root, name: "All" } : root;

  const totalValue = Math.max(nodeEffectiveValue(normalizedRoot), 1);

  const frames: LayoutFrame[] = [];
  const byDepth: LayoutFrame[][] = [];
  let maxDepth = 0;

  const visit = (
    node: FlamegraphNode,
    depth: number,
    parentId: number | null,
    xOffset: number,
    parentIsRoot: boolean
  ) => {
    const children = node.children ?? [];
    const childrenSum = children.reduce((sum, c) => sum + (c.value ?? 0), 0);
    const val = Math.max(node.value ?? 0, childrenSum);
    const selfValue = Math.max(0, val - childrenSum);
    const widthNorm = val / totalValue;
    const xStart = xOffset;
    const xEnd = xOffset + widthNorm;

    const name = node.name ?? "";
    const nameLower = name.toLowerCase();
    const isRoot = depth === 0 && (nameLower === "all" || nameLower === "root");
    const isAppLevel = parentIsRoot;
    const rawLang = node.language ?? "";
    const runtimeKey: RuntimeKey = isAppLevel
      ? "appid"
      : resolveRuntimeKey(rawLang);
    const language = isAppLevel ? "Appid" : getRuntimeLabel(rawLang);

    const id = frames.length;
    const frame: LayoutFrame = {
      id,
      parentId,
      name,
      nameLower,
      language,
      runtimeKey,
      depth,
      value: val,
      selfValue,
      xStart,
      xEnd,
      isRoot,
      isAppLevel
    };
    frames.push(frame);
    if (!byDepth[depth]) {
      byDepth[depth] = [];
    }
    byDepth[depth].push(frame);
    if (depth > maxDepth) {
      maxDepth = depth;
    }

    const orderedChildren = [...children]
      .map((child) => ({ child, val: nodeEffectiveValue(child) }))
      .filter((entry) => entry.val > 0);

    if (sortOrder === "left-heavy") {
      orderedChildren.sort(
        (a, b) =>
          b.val - a.val || (a.child.name ?? "").localeCompare(b.child.name ?? "")
      );
    } else {
      orderedChildren.sort((a, b) =>
        (a.child.name ?? "").localeCompare(b.child.name ?? "")
      );
    }

    let cursor = xStart;
    for (const { child, val: childVal } of orderedChildren) {
      visit(child, depth + 1, id, cursor, isRoot);
      cursor += childVal / totalValue;
    }
  };

  visit(normalizedRoot, 0, null, 0, false);

  return {
    frames,
    byDepth,
    maxDepth,
    totalValue
  };
}

export function getAncestorIds(
  frames: LayoutFrame[],
  focusId: number | null
): Set<number> {
  const set = new Set<number>();
  if (focusId === null) return set;
  let cur: LayoutFrame | undefined = frames[focusId];
  while (cur && cur.parentId !== null) {
    set.add(cur.parentId);
    cur = frames[cur.parentId];
  }
  return set;
}

export function getBreadcrumbChain(
  frames: LayoutFrame[],
  focusId: number | null
): LayoutFrame[] {
  if (focusId === null || !frames[focusId]) return [];
  const chain: LayoutFrame[] = [];
  let cur: LayoutFrame | undefined = frames[focusId];
  while (cur) {
    chain.push(cur);
    cur = cur.parentId !== null ? frames[cur.parentId] : undefined;
  }
  return chain.reverse();
}

export type SearchMatchStats = {
  matchCount: number;
  matchedSamples: number;
  matchedPercent: number;
  matchedIds: Set<number>;
  regexError: string | null;
};

export function createFrameMatcher(
  searchTerm: string,
  useRegex: boolean
): { matcher: ((name: string) => boolean) | null; regexError: string | null } {
  const trimmed = searchTerm.trim();
  if (!trimmed) {
    return { matcher: null, regexError: null };
  }
  if (!useRegex) {
    const lower = trimmed.toLowerCase();
    return {
      matcher: (name: string) => name.toLowerCase().includes(lower),
      regexError: null
    };
  }
  try {
    const re = new RegExp(trimmed, "i");
    return {
      matcher: (name: string) => re.test(name),
      regexError: null
    };
  } catch (err) {
    return {
      matcher: null,
      regexError: err instanceof Error ? err.message : "Invalid regex"
    };
  }
}

// Computes deduplicated matched samples across the active subtree so parent+child
// matches never double-count samples.
export function computeSearchStats(
  layout: FlamegraphLayout | null,
  searchTerm: string,
  focusFrameId: number | null,
  useRegex = false
): SearchMatchStats {
  const { matcher, regexError } = createFrameMatcher(searchTerm, useRegex);
  const empty: SearchMatchStats = {
    matchCount: 0,
    matchedSamples: 0,
    matchedPercent: 0,
    matchedIds: new Set(),
    regexError
  };
  if (!layout || !matcher) {
    return empty;
  }

  const focusFrame =
    focusFrameId !== null ? layout.frames[focusFrameId] : null;
  const minX = focusFrame ? focusFrame.xStart : 0;
  const maxX = focusFrame ? focusFrame.xEnd : 1;
  const minDepth = focusFrame ? focusFrame.depth : 0;
  const denom = focusFrame ? focusFrame.value : layout.totalValue;

  const matchedIds = new Set<number>();
  const intervals: [number, number][] = [];

  for (const frame of layout.frames) {
    if (frame.isRoot) continue;
    if (frame.depth < minDepth) continue;
    if (frame.xEnd <= minX || frame.xStart >= maxX) continue;
    if (matcher(frame.name)) {
      matchedIds.add(frame.id);
      intervals.push([
        Math.max(minX, frame.xStart),
        Math.min(maxX, frame.xEnd)
      ]);
    }
  }

  if (intervals.length === 0) {
    return empty;
  }

  intervals.sort((a, b) => a[0] - b[0]);
  let coveredNorm = 0;
  let curStart = intervals[0][0];
  let curEnd = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    const [s, e] = intervals[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      coveredNorm += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  coveredNorm += curEnd - curStart;

  const matchedSamples = Math.round(coveredNorm * layout.totalValue);
  const matchedPercent =
    denom > 0 ? Math.min(100, (matchedSamples / denom) * 100) : 0;

  return {
    matchCount: matchedIds.size,
    matchedSamples,
    matchedPercent,
    matchedIds,
    regexError: null
  };
}

export type TopFunctionRow = {
  name: string;
  language: string;
  runtimeKey: RuntimeKey;
  selfValue: number;
  totalValue: number;
  selfPercent: number;
  totalPercent: number;
  occurrences: number;
};

export function aggregateTopFunctions(
  root: FlamegraphNode | null
): TopFunctionRow[] {
  if (!root) return [];

  const totalSamples = Math.max(nodeEffectiveValue(root), 1);

  const map = new Map<
    string,
    {
      name: string;
      language: string;
      runtimeKey: RuntimeKey;
      selfValue: number;
      totalValue: number;
      occurrences: number;
    }
  >();

  const activeAncestors = new Set<string>();

  const visit = (node: FlamegraphNode, depth: number) => {
    const name = node.name ?? "";
    const nameLower = name.toLowerCase();
    const isRoot = depth === 0 && (nameLower === "all" || nameLower === "root");

    const children = node.children ?? [];
    const childrenSum = children.reduce((sum, c) => sum + (c.value ?? 0), 0);
    const val = Math.max(node.value ?? 0, childrenSum);
    const selfVal = Math.max(0, val - childrenSum);

    let addedToAncestors = false;
    if (!isRoot && name) {
      const isAppLevel = depth === 1;
      const runtimeKey: RuntimeKey = isAppLevel
        ? "appid"
        : resolveRuntimeKey(node.language);
      const language = isAppLevel ? "Appid" : getRuntimeLabel(node.language);

      let entry = map.get(name);
      if (!entry) {
        entry = {
          name,
          language,
          runtimeKey,
          selfValue: 0,
          totalValue: 0,
          occurrences: 0
        };
        map.set(name, entry);
      }
      entry.selfValue += selfVal;
      entry.occurrences += 1;
      if (!activeAncestors.has(name)) {
        entry.totalValue += val;
        activeAncestors.add(name);
        addedToAncestors = true;
      }
    }

    for (const child of children) {
      visit(child, depth + 1);
    }

    if (addedToAncestors) {
      activeAncestors.delete(name);
    }
  };

  visit(root, 0);

  return Array.from(map.values())
    .map((entry) => ({
      ...entry,
      selfPercent: (entry.selfValue / totalSamples) * 100,
      totalPercent: (entry.totalValue / totalSamples) * 100
    }))
    .sort((a, b) => b.selfValue - a.selfValue || b.totalValue - a.totalValue);
}

export function aggregateTopGroups(
  root: FlamegraphNode | null,
  groupBy: "package" | "runtime"
): TopFunctionRow[] {
  if (!root) return [];

  const totalSamples = Math.max(nodeEffectiveValue(root), 1);

  const map = new Map<
    string,
    {
      name: string;
      language: string;
      runtimeKey: RuntimeKey;
      selfValue: number;
      totalValue: number;
      occurrences: number;
    }
  >();

  const activeAncestors = new Set<string>();

  const visit = (node: FlamegraphNode, depth: number) => {
    const name = node.name ?? "";
    const nameLower = name.toLowerCase();
    const isRoot = depth === 0 && (nameLower === "all" || nameLower === "root");

    const children = node.children ?? [];
    const childrenSum = children.reduce((sum, c) => sum + (c.value ?? 0), 0);
    const val = Math.max(node.value ?? 0, childrenSum);
    const selfVal = Math.max(0, val - childrenSum);

    let key = "";
    let added = false;
    if (!isRoot && name) {
      const isAppLevel = depth === 1;
      const runtimeKey: RuntimeKey = isAppLevel
        ? "appid"
        : resolveRuntimeKey(node.language);
      const language = isAppLevel ? "Appid" : getRuntimeLabel(node.language);
      key =
        groupBy === "runtime"
          ? legendItems.find((i) => i.key === runtimeKey)?.label ?? language
          : extractPackageName(name, runtimeKey);

      let entry = map.get(key);
      if (!entry) {
        entry = {
          name: key,
          language,
          runtimeKey,
          selfValue: 0,
          totalValue: 0,
          occurrences: 0
        };
        map.set(key, entry);
      }
      entry.selfValue += selfVal;
      entry.occurrences += 1;
      if (!activeAncestors.has(key)) {
        entry.totalValue += val;
        activeAncestors.add(key);
        added = true;
      }
    }

    for (const child of children) {
      visit(child, depth + 1);
    }

    if (added) {
      activeAncestors.delete(key);
    }
  };

  visit(root, 0);

  return Array.from(map.values())
    .map((entry) => ({
      ...entry,
      selfPercent: (entry.selfValue / totalSamples) * 100,
      totalPercent: (entry.totalValue / totalSamples) * 100
    }))
    .sort((a, b) => b.selfValue - a.selfValue || b.totalValue - a.totalValue);
}

export type SandwichRelation = {
  name: string;
  language: string;
  runtimeKey: RuntimeKey;
  value: number;
  percentOfFunction: number;
  percentOfTotal: number;
};

export type SandwichData = {
  name: string;
  language: string;
  runtimeKey: RuntimeKey;
  totalValue: number;
  selfValue: number;
  totalPercent: number;
  selfPercent: number;
  occurrences: number;
  minDepth: number;
  maxDepth: number;
  callersRoot: FlamegraphNode;
  calleesRoot: FlamegraphNode;
  directCallers: SandwichRelation[];
  directCallees: SandwichRelation[];
};

type MergeNode = {
  name: string;
  language?: string;
  value: number;
  children: Map<string, MergeNode>;
};

function toFlamegraphNode(m: MergeNode): FlamegraphNode {
  return {
    name: m.name,
    language: m.language,
    value: m.value,
    children: Array.from(m.children.values()).map(toFlamegraphNode)
  };
}

function mergeSubtreeInto(target: MergeNode, source: FlamegraphNode) {
  const children = source.children ?? [];
  for (const child of children) {
    const childVal = nodeEffectiveValue(child);
    if (childVal <= 0) continue;
    let existing = target.children.get(child.name);
    if (!existing) {
      existing = {
        name: child.name,
        language: child.language,
        value: 0,
        children: new Map()
      };
      target.children.set(child.name, existing);
    }
    existing.value += childVal;
    mergeSubtreeInto(existing, child);
  }
}

/**
 * Builds merged Callers + Callees trees and statistics for every occurrence of
 * `targetName` across the entire flamegraph tree (Sandwich View).
 */
export function buildSandwichData(
  root: FlamegraphNode | null,
  targetName: string
): SandwichData | null {
  if (!root || !targetName) return null;

  const rootTotal = Math.max(nodeEffectiveValue(root), 1);
  let totalValue = 0;
  let selfValue = 0;
  let occurrences = 0;
  let minDepth = Infinity;
  let maxDepth = 0;
  let language = "Other";
  let runtimeKey: RuntimeKey = "other";

  const callersRootMerge: MergeNode = {
    name: targetName,
    value: 0,
    children: new Map()
  };
  const calleesRootMerge: MergeNode = {
    name: targetName,
    value: 0,
    children: new Map()
  };

  const directCallersMap = new Map<
    string,
    { name: string; language: string; runtimeKey: RuntimeKey; value: number }
  >();
  const directCalleesMap = new Map<
    string,
    { name: string; language: string; runtimeKey: RuntimeKey; value: number }
  >();

  type StackEntry = {
    name: string;
    language: string;
    runtimeKey: RuntimeKey;
    isRoot: boolean;
  };

  const visit = (
    node: FlamegraphNode,
    depth: number,
    ancestors: StackEntry[],
    insideTarget: boolean
  ) => {
    const name = node.name ?? "";
    const nameLower = name.toLowerCase();
    const isRoot = depth === 0 && (nameLower === "all" || nameLower === "root");
    const isAppLevel = depth === 1;
    const nodeRuntimeKey: RuntimeKey = isAppLevel
      ? "appid"
      : resolveRuntimeKey(node.language);
    const nodeLang = isAppLevel ? "Appid" : getRuntimeLabel(node.language);

    const children = node.children ?? [];
    const childrenSum = children.reduce((sum, c) => sum + (c.value ?? 0), 0);
    const val = Math.max(node.value ?? 0, childrenSum);
    const nodeSelf = Math.max(0, val - childrenSum);

    let nextInsideTarget = insideTarget;

    if (!isRoot && name === targetName) {
      occurrences += 1;
      selfValue += nodeSelf;
      if (depth < minDepth) minDepth = depth;
      if (depth > maxDepth) maxDepth = depth;
      language = nodeLang;
      runtimeKey = nodeRuntimeKey;
      callersRootMerge.language = node.language;
      calleesRootMerge.language = node.language;

      if (!insideTarget) {
        totalValue += val;
        callersRootMerge.value += val;
        calleesRootMerge.value += val;
        nextInsideTarget = true;

        // Walk ancestors in reverse (immediate caller -> root) into callersRootMerge
        let cursor = callersRootMerge;
        const nonRootAncestors = ancestors.filter((a) => !a.isRoot);
        for (let i = nonRootAncestors.length - 1; i >= 0; i--) {
          const anc = nonRootAncestors[i];
          if (i === nonRootAncestors.length - 1) {
            const dc = directCallersMap.get(anc.name);
            if (dc) {
              dc.value += val;
            } else {
              directCallersMap.set(anc.name, {
                name: anc.name,
                language: anc.language,
                runtimeKey: anc.runtimeKey,
                value: val
              });
            }
          }
          let child = cursor.children.get(anc.name);
          if (!child) {
            child = {
              name: anc.name,
              language: anc.language,
              value: 0,
              children: new Map()
            };
            cursor.children.set(anc.name, child);
          }
          child.value += val;
          cursor = child;
        }

        // Merge callees subtree
        mergeSubtreeInto(calleesRootMerge, node);
        for (const ch of children) {
          const chVal = nodeEffectiveValue(ch);
          if (chVal <= 0) continue;
          const chRk = resolveRuntimeKey(ch.language);
          const chLang = getRuntimeLabel(ch.language);
          const dc = directCalleesMap.get(ch.name);
          if (dc) {
            dc.value += chVal;
          } else {
            directCalleesMap.set(ch.name, {
              name: ch.name,
              language: chLang,
              runtimeKey: chRk,
              value: chVal
            });
          }
        }
      }
    }

    ancestors.push({
      name,
      language: nodeLang,
      runtimeKey: nodeRuntimeKey,
      isRoot
    });
    for (const child of children) {
      visit(child, depth + 1, ancestors, nextInsideTarget);
    }
    ancestors.pop();
  };

  visit(root, 0, [], false);

  if (occurrences === 0 || totalValue <= 0) {
    return null;
  }

  const toRelations = (
    m: Map<
      string,
      { name: string; language: string; runtimeKey: RuntimeKey; value: number }
    >
  ): SandwichRelation[] =>
    Array.from(m.values())
      .map((item) => ({
        ...item,
        percentOfFunction: (item.value / totalValue) * 100,
        percentOfTotal: (item.value / rootTotal) * 100
      }))
      .sort((a, b) => b.value - a.value);

  return {
    name: targetName,
    language,
    runtimeKey,
    totalValue,
    selfValue,
    totalPercent: (totalValue / rootTotal) * 100,
    selfPercent: (selfValue / rootTotal) * 100,
    occurrences,
    minDepth: Number.isFinite(minDepth) ? minDepth : 0,
    maxDepth,
    callersRoot: toFlamegraphNode(callersRootMerge),
    calleesRoot: toFlamegraphNode(calleesRootMerge),
    directCallers: toRelations(directCallersMap),
    directCallees: toRelations(directCalleesMap)
  };
}

export function getRuntimeDistribution(
  root: FlamegraphNode | null
): Record<RuntimeKey, number> {
  const counts = Object.fromEntries(
    allRuntimeKeys.map((k) => [k, 0])
  ) as Record<RuntimeKey, number>;
  if (!root) return counts;

  const visit = (node: FlamegraphNode, depth: number) => {
    const children = node.children ?? [];
    const childrenSum = children.reduce((sum, c) => sum + (c.value ?? 0), 0);
    const val = Math.max(node.value ?? 0, childrenSum);
    const selfVal = Math.max(0, val - childrenSum);

    if (depth > 0 && selfVal > 0) {
      const key =
        depth === 1 ? "appid" : resolveRuntimeKey(node.language);
      counts[key] += selfVal;
    }
    for (const child of children) {
      visit(child, depth + 1);
    }
  };

  visit(root, 0);
  return counts;
}

function hashString(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

const packagePaletteLight = [
  "#93c5fd",
  "#86efac",
  "#fcd34d",
  "#fca5a5",
  "#c4b5fd",
  "#67e8f9",
  "#fdba74",
  "#f9a8d4",
  "#a5b4fc",
  "#5eead4"
];

const packagePaletteDark = [
  "#2563eb",
  "#15803d",
  "#b45309",
  "#b91c1c",
  "#6d28d9",
  "#0e7490",
  "#c2410c",
  "#be185d",
  "#4338ca",
  "#0f766e"
];

export function getFrameFillColor(
  frame: LayoutFrame,
  colorMode: FlamegraphColorMode,
  isDark: boolean,
  maxSelfValue: number
): string {
  if (frame.isRoot) {
    return isDark ? "#263047" : "#334155";
  }

  if (colorMode === "heat") {
    const ratio =
      maxSelfValue > 0 ? Math.min(1, Math.pow(frame.selfValue / maxSelfValue, 0.45)) : 0;
    if (isDark) {
      const hue = Math.round(215 - ratio * 205);
      const sat = Math.round(28 + ratio * 54);
      const light = Math.round(24 + ratio * 22);
      return `hsl(${hue}, ${sat}%, ${light}%)`;
    }
    const hue = Math.round(48 - ratio * 44);
    const sat = Math.round(45 + ratio * 45);
    const light = Math.round(88 - ratio * 34);
    return `hsl(${hue}, ${sat}%, ${light}%)`;
  }

  if (colorMode === "package") {
    const pkg = extractPackageName(frame.name, frame.runtimeKey);
    const idx = hashString(pkg) % packagePaletteLight.length;
    return isDark ? packagePaletteDark[idx] : packagePaletteLight[idx];
  }

  return isDark
    ? runtimeColorsDark[frame.runtimeKey]
    : runtimeColors[frame.runtimeKey];
}
