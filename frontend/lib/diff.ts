import {
  aggregateTopFunctions,
  getRuntimeLabel,
  resolveRuntimeKey
} from "./flamegraph";
import type { FlamegraphNode, RuntimeKey } from "../types";

export type DiffStatus =
  | "new"
  | "removed"
  | "regression"
  | "improvement"
  | "unchanged";

export type DiffLayoutFrame = {
  id: number;
  parentId: number | null;
  name: string;
  nameLower: string;
  language: string;
  runtimeKey: RuntimeKey;
  depth: number;
  baseValue: number;
  compValue: number;
  baseSelf: number;
  compSelf: number;
  basePct: number;
  compPct: number;
  deltaPct: number; // compPct - basePct (percentage points)
  baseSelfPct: number;
  compSelfPct: number;
  selfDeltaPct: number;
  status: DiffStatus;
  xStart: number;
  xEnd: number;
  isRoot: boolean;
  isAppLevel: boolean;
};

export type DiffFlamegraphLayout = {
  frames: DiffLayoutFrame[];
  byDepth: DiffLayoutFrame[][];
  maxDepth: number;
  baseTotal: number;
  compTotal: number;
};

export type DiffFunctionRow = {
  name: string;
  language: string;
  runtimeKey: RuntimeKey;
  baseSelf: number;
  compSelf: number;
  baseSelfPct: number;
  compSelfPct: number;
  selfDeltaPct: number;
  baseTotal: number;
  compTotal: number;
  baseTotalPct: number;
  compTotalPct: number;
  totalDeltaPct: number;
  status: DiffStatus;
};

const DELTA_EPSILON = 0.05;

export function classifyDiff(
  baseVal: number,
  compVal: number,
  deltaPct: number
): DiffStatus {
  if (baseVal <= 0 && compVal > 0) return "new";
  if (baseVal > 0 && compVal <= 0) return "removed";
  if (deltaPct > DELTA_EPSILON) return "regression";
  if (deltaPct < -DELTA_EPSILON) return "improvement";
  return "unchanged";
}

function nodeVal(node: FlamegraphNode | null | undefined): number {
  if (!node) return 0;
  const childrenSum = (node.children ?? []).reduce(
    (sum, c) => sum + (c.value ?? 0),
    0
  );
  return Math.max(node.value ?? 0, childrenSum);
}

function nodeSelf(node: FlamegraphNode | null | undefined): number {
  if (!node) return 0;
  const childrenSum = (node.children ?? []).reduce(
    (sum, c) => sum + (c.value ?? 0),
    0
  );
  const v = Math.max(node.value ?? 0, childrenSum);
  return Math.max(0, v - childrenSum);
}

type MergedDiffNode = {
  name: string;
  language?: string;
  baseValue: number;
  compValue: number;
  baseSelf: number;
  compSelf: number;
  children: MergedDiffNode[];
};

function mergeNodes(
  baseNode: FlamegraphNode | null,
  compNode: FlamegraphNode | null,
  isRoot: boolean
): MergedDiffNode {
  const name = isRoot
    ? "All"
    : compNode?.name ?? baseNode?.name ?? "";
  const language = compNode?.language ?? baseNode?.language;
  const baseValue = nodeVal(baseNode);
  const compValue = nodeVal(compNode);
  const baseSelf = nodeSelf(baseNode);
  const compSelf = nodeSelf(compNode);

  const baseChildrenMap = new Map<string, FlamegraphNode>();
  for (const ch of baseNode?.children ?? []) {
    if (ch.name) baseChildrenMap.set(ch.name, ch);
  }
  const compChildrenMap = new Map<string, FlamegraphNode>();
  for (const ch of compNode?.children ?? []) {
    if (ch.name) compChildrenMap.set(ch.name, ch);
  }

  const allChildNames = new Set<string>([
    ...baseChildrenMap.keys(),
    ...compChildrenMap.keys()
  ]);

  const children: MergedDiffNode[] = [];
  for (const childName of allChildNames) {
    const b = baseChildrenMap.get(childName) ?? null;
    const c = compChildrenMap.get(childName) ?? null;
    if (nodeVal(b) <= 0 && nodeVal(c) <= 0) continue;
    children.push(mergeNodes(b, c, false));
  }

  return {
    name,
    language,
    baseValue,
    compValue,
    baseSelf,
    compSelf,
    children
  };
}

/**
 * Builds a unified normalized differential flamegraph layout from Baseline (A)
 * and Comparison (B) flamegraph trees.
 */
export function buildDiffFlamegraphLayout(
  baseline: FlamegraphNode | null,
  comparison: FlamegraphNode | null,
  sortBy: "weight" | "regression" = "weight"
): DiffFlamegraphLayout | null {
  if (!baseline && !comparison) return null;

  const baseTotal = Math.max(nodeVal(baseline), 1);
  const compTotal = Math.max(nodeVal(comparison), 1);
  const mergedRoot = mergeNodes(baseline, comparison, true);

  // Compute display width weight per node so removed frames stay visible alongside new ones:
  // displayWeight = max(compRatio, baseRatio), scaled cleanly within each parent!
  const displayWeightMap = new Map<MergedDiffNode, number>();
  const computeDisplayWeight = (n: MergedDiffNode): number => {
    const baseRatio = baseline ? n.baseValue / baseTotal : 0;
    const compRatio = comparison ? n.compValue / compTotal : 0;
    const own = Math.max(baseRatio, compRatio);
    let childrenSum = 0;
    for (const ch of n.children) {
      childrenSum += computeDisplayWeight(ch);
    }
    const w = Math.max(own, childrenSum);
    displayWeightMap.set(n, w);
    return w;
  };
  const rootDisplayWeight = Math.max(computeDisplayWeight(mergedRoot), 1e-9);

  const frames: DiffLayoutFrame[] = [];
  const byDepth: DiffLayoutFrame[][] = [];
  let maxDepth = 0;

  const visit = (
    node: MergedDiffNode,
    depth: number,
    parentId: number | null,
    xStart: number,
    widthNorm: number,
    parentIsRoot: boolean
  ) => {
    const isRoot = depth === 0;
    const isAppLevel = parentIsRoot;
    const runtimeKey: RuntimeKey = isAppLevel
      ? "appid"
      : resolveRuntimeKey(node.language);
    const language = isAppLevel ? "Appid" : getRuntimeLabel(node.language);

    const basePct = baseline ? (node.baseValue / baseTotal) * 100 : 0;
    const compPct = comparison ? (node.compValue / compTotal) * 100 : 0;
    const deltaPct = compPct - basePct;

    const baseSelfPct = baseline ? (node.baseSelf / baseTotal) * 100 : 0;
    const compSelfPct = comparison ? (node.compSelf / compTotal) * 100 : 0;
    const selfDeltaPct = compSelfPct - baseSelfPct;

    const status = isRoot
      ? "unchanged"
      : classifyDiff(node.baseValue, node.compValue, deltaPct);

    const id = frames.length;
    const frame: DiffLayoutFrame = {
      id,
      parentId,
      name: node.name,
      nameLower: node.name.toLowerCase(),
      language,
      runtimeKey,
      depth,
      baseValue: node.baseValue,
      compValue: node.compValue,
      baseSelf: node.baseSelf,
      compSelf: node.compSelf,
      basePct,
      compPct,
      deltaPct,
      baseSelfPct,
      compSelfPct,
      selfDeltaPct,
      status,
      xStart,
      xEnd: xStart + widthNorm,
      isRoot,
      isAppLevel
    };

    frames.push(frame);
    if (!byDepth[depth]) byDepth[depth] = [];
    byDepth[depth].push(frame);
    if (depth > maxDepth) maxDepth = depth;

    if (node.children.length === 0) return;

    const ordered = [...node.children];
    if (sortBy === "regression") {
      ordered.sort((a, b) => {
        const da =
          (comparison ? a.compValue / compTotal : 0) -
          (baseline ? a.baseValue / baseTotal : 0);
        const db =
          (comparison ? b.compValue / compTotal : 0) -
          (baseline ? b.baseValue / baseTotal : 0);
        return db - da || a.name.localeCompare(b.name);
      });
    } else {
      ordered.sort(
        (a, b) =>
          (displayWeightMap.get(b) ?? 0) - (displayWeightMap.get(a) ?? 0) ||
          a.name.localeCompare(b.name)
      );
    }

    const totalChildDisplay = ordered.reduce(
      (sum, ch) => sum + (displayWeightMap.get(ch) ?? 0),
      0
    );
    const parentDisplay = displayWeightMap.get(node) ?? rootDisplayWeight;
    const scale =
      totalChildDisplay > 0
        ? Math.min(1, totalChildDisplay / Math.max(parentDisplay, 1e-9)) /
          totalChildDisplay
        : 0;

    let cursor = xStart;
    for (const ch of ordered) {
      const chDisplay = displayWeightMap.get(ch) ?? 0;
      const chWidth = chDisplay * scale * widthNorm;
      if (chWidth <= 0) continue;
      visit(ch, depth + 1, id, cursor, chWidth, isRoot);
      cursor += chWidth;
    }
  };

  visit(mergedRoot, 0, null, 0, 1, false);

  return {
    frames,
    byDepth,
    maxDepth,
    baseTotal: baseline ? nodeVal(baseline) : 0,
    compTotal: comparison ? nodeVal(comparison) : 0
  };
}

/**
 * Aggregates unique functions across Baseline and Comparison trees into a
 * sortable Top Regressions / Improvements table.
 */
export function buildDiffFunctionTable(
  baseline: FlamegraphNode | null,
  comparison: FlamegraphNode | null
): DiffFunctionRow[] {
  const baseRows = aggregateTopFunctions(baseline);
  const compRows = aggregateTopFunctions(comparison);

  const baseMap = new Map(baseRows.map((r) => [r.name, r]));
  const compMap = new Map(compRows.map((r) => [r.name, r]));
  const allNames = new Set<string>([...baseMap.keys(), ...compMap.keys()]);

  const out: DiffFunctionRow[] = [];
  for (const name of allNames) {
    const b = baseMap.get(name);
    const c = compMap.get(name);
    const baseSelf = b?.selfValue ?? 0;
    const compSelf = c?.selfValue ?? 0;
    const baseSelfPct = b?.selfPercent ?? 0;
    const compSelfPct = c?.selfPercent ?? 0;
    const selfDeltaPct = compSelfPct - baseSelfPct;

    const baseTotal = b?.totalValue ?? 0;
    const compTotal = c?.totalValue ?? 0;
    const baseTotalPct = b?.totalPercent ?? 0;
    const compTotalPct = c?.totalPercent ?? 0;
    const totalDeltaPct = compTotalPct - baseTotalPct;

    const status = classifyDiff(baseTotal, compTotal, totalDeltaPct);

    out.push({
      name,
      language: c?.language ?? b?.language ?? "Other",
      runtimeKey: c?.runtimeKey ?? b?.runtimeKey ?? "other",
      baseSelf,
      compSelf,
      baseSelfPct,
      compSelfPct,
      selfDeltaPct,
      baseTotal,
      compTotal,
      baseTotalPct,
      compTotalPct,
      totalDeltaPct,
      status
    });
  }

  return out.sort(
    (a, b) =>
      Math.abs(b.selfDeltaPct) - Math.abs(a.selfDeltaPct) ||
      Math.abs(b.totalDeltaPct) - Math.abs(a.totalDeltaPct)
  );
}

/**
 * Diverging color mapper for differential flamegraphs:
 * - Positive deltaPct (regression) -> red intensity
 * - Negative deltaPct (improvement) -> emerald/blue intensity
 * - Near-zero -> calm neutral slate
 */
export function getDiffFrameColor(
  frame: DiffLayoutFrame,
  isDark: boolean
): string {
  if (frame.isRoot) {
    return isDark ? "#263047" : "#334155";
  }

  const delta = frame.deltaPct;
  if (Math.abs(delta) <= DELTA_EPSILON && frame.status === "unchanged") {
    return isDark ? "#232b3e" : "#e2e8f0";
  }

  // Non-linear ramp so small-but-real regressions (+1pp..+15pp) are clearly distinguishable
  const intensity = Math.min(1, Math.pow(Math.abs(delta) / 20, 0.55));

  if (delta > 0 || frame.status === "new") {
    if (isDark) {
      const sat = Math.round(42 + intensity * 44);
      const light = Math.round(28 + intensity * 18);
      return `hsl(354, ${sat}%, ${light}%)`;
    }
    const sat = Math.round(58 + intensity * 32);
    const light = Math.round(88 - intensity * 32);
    return `hsl(356, ${sat}%, ${light}%)`;
  }

  // Improvement / removed -> cool teal-emerald
  if (isDark) {
    const sat = Math.round(42 + intensity * 42);
    const light = Math.round(24 + intensity * 16);
    return `hsl(166, ${sat}%, ${light}%)`;
  }
  const sat = Math.round(52 + intensity * 30);
  const light = Math.round(87 - intensity * 30);
  return `hsl(164, ${sat}%, ${light}%)`;
}
