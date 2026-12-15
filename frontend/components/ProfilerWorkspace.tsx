import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from "react";
import {
  Loader,
  Menu,
  Select,
  Text,
  Tooltip,
  useComputedColorScheme
} from "@mantine/core";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  BarChart2,
  Check,
  ChevronRight,
  Columns2,
  Flame,
  GitFork,
  Maximize2,
  Minimize2,
  Palette,
  RotateCcw,
  Table2,
  Type
} from "lucide-react";
import FlamegraphCanvas, {
  type FlamegraphCanvasHandle
} from "./FlamegraphCanvas";
import TopTable from "./TopTable";
import SandwichView from "./SandwichView";
import SearchBar from "./searchbar";
import RuntimeLegend from "./runtimelegend";
import ExportBar from "./exportbar";
import {
  aggregateTopFunctions,
  aggregateTopGroups,
  buildFlamegraphLayout,
  buildSandwichData,
  computeSearchStats,
  getBreadcrumbChain,
  getRuntimeDistribution,
  legendItems
} from "../lib/flamegraph";
import {
  formatProfileUnitLabel,
  formatProfileValueCompact
} from "../lib/format";
import type {
  ExplorerViewMode,
  FlamegraphColorMode,
  FlamegraphNode,
  FlamegraphOrientation,
  FlamegraphSortOrder,
  ProfileType,
  RuntimeKey,
  TableGroupBy
} from "../types";

type ProfilerWorkspaceProps = {
  profileType: ProfileType;
  displayGraphData: FlamegraphNode | null;
  rawGraphData: FlamegraphNode | null;
  loadingGraph: boolean;
  loadingServices: boolean;
  hasServices: boolean;
  viewMode: ExplorerViewMode;
  onViewModeChange: (mode: ExplorerViewMode) => void;
  searchValue: string;
  onSearchChange: (val: string) => void;
  useRegex: boolean;
  onToggleRegex: () => void;
  searchInputRef: RefObject<HTMLInputElement>;
  inspectedFunction: string;
  onInspectedFunctionChange: (fn: string) => void;
  onHideFrame: (frameName: string) => void;
  onPinFunction: (frameName: string) => void;
  rootFrameOptions: { value: string; label: string }[];
  selectedRootFrame: string;
  onRootFrameChange: (val: string) => void;
  enabledRuntimes: RuntimeKey[];
  onToggleRuntime: (key: RuntimeKey) => void;
  onResetRuntimes: () => void;
  onExportPng: (canvasHandle: FlamegraphCanvasHandle | null) => void;
  onExportSvg: () => void;
  onExportCollapsed: () => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
};

function ProfilerWorkspace({
  profileType,
  displayGraphData,
  rawGraphData,
  loadingGraph,
  loadingServices,
  hasServices,
  viewMode,
  onViewModeChange,
  searchValue,
  onSearchChange,
  useRegex,
  onToggleRegex,
  searchInputRef,
  inspectedFunction,
  onInspectedFunctionChange,
  onHideFrame,
  onPinFunction,
  rootFrameOptions,
  selectedRootFrame,
  onRootFrameChange,
  enabledRuntimes,
  onToggleRuntime,
  onResetRuntimes,
  onExportPng,
  onExportSvg,
  onExportCollapsed,
  maximized = false,
  onToggleMaximize
}: ProfilerWorkspaceProps) {
  const colorScheme = useComputedColorScheme("light");
  const isDark = colorScheme === "dark";

  const [orientation, setOrientation] =
    useState<FlamegraphOrientation>("icicle");
  const [colorMode, setColorMode] = useState<FlamegraphColorMode>("runtime");
  const [sortOrder, setSortOrder] = useState<FlamegraphSortOrder>("left-heavy");
  const [shortNames, setShortNames] = useState<boolean>(false);
  const [tableGroupBy, setTableGroupBy] = useState<TableGroupBy>("function");
  const [focusFrameId, setFocusFrameId] = useState<number | null>(null);
  const [sandwichHistory, setSandwichHistory] = useState<string[]>([]);

  const canvasRef = useRef<FlamegraphCanvasHandle | null>(null);
  const deferredSearch = useDeferredValue(searchValue);

  // Build flattened flamegraph layout once per data/sort change
  const layout = useMemo(
    () =>
      displayGraphData
        ? buildFlamegraphLayout(displayGraphData, sortOrder)
        : null,
    [displayGraphData, sortOrder]
  );

  // Reset zoom when underlying graph data or sort order changes
  useEffect(() => {
    setFocusFrameId(null);
  }, [displayGraphData, sortOrder]);

  // Global Esc shortcut resets zoom when not typing in an input
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (focusFrameId !== null) {
        setFocusFrameId(null);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [focusFrameId]);

  const searchStats = useMemo(
    () => computeSearchStats(layout, deferredSearch, focusFrameId, useRegex),
    [layout, deferredSearch, focusFrameId, useRegex]
  );

  const topFunctions = useMemo(
    () =>
      viewMode === "flamegraph"
        ? []
        : aggregateTopFunctions(displayGraphData),
    [displayGraphData, viewMode]
  );

  const tableRows = useMemo(() => {
    if (viewMode !== "table" && viewMode !== "split") return [];
    if (tableGroupBy === "function") return topFunctions;
    return aggregateTopGroups(displayGraphData, tableGroupBy);
  }, [displayGraphData, viewMode, tableGroupBy, topFunctions]);

  // When opening Sandwich tab with no function selected yet, auto-select top self function
  const effectiveInspectedFn = useMemo(() => {
    if (inspectedFunction) return inspectedFunction;
    if (viewMode === "sandwich" && topFunctions.length > 0) {
      return topFunctions[0].name;
    }
    return "";
  }, [inspectedFunction, viewMode, topFunctions]);

  const sandwichData = useMemo(
    () =>
      viewMode === "sandwich" && effectiveInspectedFn
        ? buildSandwichData(displayGraphData, effectiveInspectedFn)
        : null,
    [displayGraphData, viewMode, effectiveInspectedFn]
  );

  const openSandwichFor = useCallback(
    (frameName: string) => {
      if (effectiveInspectedFn && effectiveInspectedFn !== frameName) {
        setSandwichHistory((prev) => [...prev.slice(-15), effectiveInspectedFn]);
      }
      onInspectedFunctionChange(frameName);
      onViewModeChange("sandwich");
    },
    [effectiveInspectedFn, onInspectedFunctionChange, onViewModeChange]
  );

  const handleSandwichBack = useCallback(() => {
    setSandwichHistory((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      onInspectedFunctionChange(next);
      return prev.slice(0, -1);
    });
  }, [onInspectedFunctionChange]);

  const runtimeDist = useMemo(
    () => getRuntimeDistribution(rawGraphData),
    [rawGraphData]
  );

  const rawTotalSamples = useMemo(() => {
    if (!rawGraphData) return 0;
    const sum = (rawGraphData.children ?? []).reduce(
      (acc, c) => acc + (c.value ?? 0),
      0
    );
    return Math.max(rawGraphData.value ?? 0, sum);
  }, [rawGraphData]);

  const breadcrumbs = useMemo(
    () => (layout ? getBreadcrumbChain(layout.frames, focusFrameId) : []),
    [layout, focusFrameId]
  );

  const focusFrame =
    layout && focusFrameId !== null
      ? layout.frames[focusFrameId] ?? null
      : null;

  const hasData = Boolean(
    layout && layout.frames.length > 0 && layout.totalValue > 0
  );

  return (
    <section className="explorer-card" aria-label="Profile explorer">
      <div className="explorer-toolbar">
        <div className="explorer-toolbar-left">
          <div className="timeline-tabs" role="tablist" aria-label="View mode">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "flamegraph"}
              className={`timeline-tab ${viewMode === "flamegraph" ? "active" : ""}`}
              onClick={() => onViewModeChange("flamegraph")}
            >
              <Flame size={13} aria-hidden="true" />
              Flamegraph
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "table"}
              className={`timeline-tab ${viewMode === "table" ? "active" : ""}`}
              onClick={() => onViewModeChange("table")}
            >
              <Table2 size={13} aria-hidden="true" />
              Top Table
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "split"}
              className={`timeline-tab ${viewMode === "split" ? "active" : ""}`}
              onClick={() => onViewModeChange("split")}
            >
              <Columns2 size={13} aria-hidden="true" />
              Split
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "sandwich"}
              className={`timeline-tab ${viewMode === "sandwich" ? "active" : ""}`}
              onClick={() => onViewModeChange("sandwich")}
              title="Inspect callers and callees for a selected function"
            >
              <GitFork size={13} aria-hidden="true" />
              Sandwich
            </button>
          </div>

          <SearchBar
            value={searchValue}
            onChange={onSearchChange}
            onReset={() => onSearchChange("")}
            onSubmit={onSearchChange}
            inputRef={searchInputRef}
            matchCount={searchStats.matchCount}
            matchedPercent={searchStats.matchedPercent}
            useRegex={useRegex}
            onToggleRegex={onToggleRegex}
            regexError={searchStats.regexError}
          />
        </div>

        <div className="explorer-toolbar-right">
          <Select
            aria-label="Filter by application"
            placeholder="All apps"
            data={rootFrameOptions}
            value={selectedRootFrame}
            searchable
            size="xs"
            w={200}
            onChange={(value) => onRootFrameChange(value || "")}
            disabled={rootFrameOptions.length <= 1}
          />

          <Tooltip
            label={
              shortNames
                ? "Symbol names: Shortened (click for full paths)"
                : "Symbol names: Full paths (click to shorten)"
            }
            withArrow
          >
            <button
              type="button"
              className={`icon-btn square ${shortNames ? "active-accent" : ""}`}
              style={{ height: 32, width: 32 }}
              aria-label="Toggle short symbol names"
              aria-pressed={shortNames}
              onClick={() => setShortNames((prev) => !prev)}
            >
              <Type size={14} />
            </button>
          </Tooltip>

          {viewMode !== "table" ? (
            <>
              <Tooltip
                label={
                  sortOrder === "left-heavy"
                    ? "Order: Left-heavy (hottest first) — click for Alphabetical"
                    : "Order: Alphabetical — click for Left-heavy"
                }
                withArrow
              >
                <button
                  type="button"
                  className={`icon-btn square ${sortOrder === "left-heavy" ? "active-accent" : ""}`}
                  style={{ height: 32, width: 32 }}
                  aria-label="Toggle flamegraph sort order"
                  onClick={() =>
                    setSortOrder((prev) =>
                      prev === "left-heavy" ? "alphabetical" : "left-heavy"
                    )
                  }
                >
                  {sortOrder === "left-heavy" ? (
                    <BarChart2 size={15} />
                  ) : (
                    <ArrowDownAZ size={15} />
                  )}
                </button>
              </Tooltip>

              {viewMode !== "sandwich" ? (
                <Tooltip
                  label={
                    orientation === "icicle"
                      ? "Orientation: Icicle (top-down) — click for Flame"
                      : "Orientation: Flame (bottom-up) — click for Icicle"
                  }
                  withArrow
                >
                  <button
                    type="button"
                    className="icon-btn square"
                    style={{ height: 32, width: 32 }}
                    aria-label="Toggle flamegraph orientation"
                    onClick={() =>
                      setOrientation((prev) =>
                        prev === "icicle" ? "flame" : "icicle"
                      )
                    }
                  >
                    {orientation === "icicle" ? (
                      <ArrowDownWideNarrow size={15} />
                    ) : (
                      <ArrowUpWideNarrow size={15} />
                    )}
                  </button>
                </Tooltip>
              ) : null}

              <Menu position="bottom-end" width={170} shadow="md">
                <Menu.Target>
                  <Tooltip label="Color palette mode" withArrow>
                    <button
                      type="button"
                      className="icon-btn square"
                      style={{ height: 32, width: 32 }}
                      aria-label="Flamegraph color mode"
                    >
                      <Palette size={15} />
                    </button>
                  </Tooltip>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>Color by</Menu.Label>
                  <Menu.Item
                    onClick={() => setColorMode("runtime")}
                    rightSection={
                      colorMode === "runtime" ? <Check size={14} /> : null
                    }
                  >
                    Runtime / Language
                  </Menu.Item>
                  <Menu.Item
                    onClick={() => setColorMode("heat")}
                    rightSection={
                      colorMode === "heat" ? <Check size={14} /> : null
                    }
                  >
                    Self-time Heat
                  </Menu.Item>
                  <Menu.Item
                    onClick={() => setColorMode("package")}
                    rightSection={
                      colorMode === "package" ? <Check size={14} /> : null
                    }
                  >
                    Package / Symbol
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>

              {focusFrameId !== null && viewMode !== "sandwich" ? (
                <button
                  type="button"
                  className="icon-btn active-accent"
                  style={{ height: 32, fontSize: 12 }}
                  onClick={() => setFocusFrameId(null)}
                >
                  <RotateCcw size={13} />
                  Reset zoom
                </button>
              ) : null}
            </>
          ) : null}

          {onToggleMaximize ? (
            <Tooltip
              label={
                maximized
                  ? "Restore summary & timeline panels"
                  : "Maximize flamegraph area (hide summary & timeline)"
              }
              withArrow
            >
              <button
                type="button"
                className={`icon-btn square ${maximized ? "active-accent" : ""}`}
                style={{ height: 32, width: 32 }}
                aria-label={
                  maximized
                    ? "Restore summary and timeline panels"
                    : "Maximize flamegraph area"
                }
                aria-pressed={maximized}
                onClick={onToggleMaximize}
              >
                {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {focusFrame && layout && viewMode !== "sandwich" ? (
        <div className="zoom-banner">
          <div className="zoom-breadcrumbs" aria-label="Zoom path">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <span
                  key={crumb.id}
                  style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
                >
                  {idx > 0 ? (
                    <ChevronRight
                      size={13}
                      style={{ color: "var(--text-muted)", flexShrink: 0 }}
                    />
                  ) : null}
                  <button
                    type="button"
                    className={`zoom-crumb ${isLast ? "current" : ""}`}
                    onClick={() =>
                      setFocusFrameId(crumb.isRoot ? null : crumb.id)
                    }
                    title={crumb.name}
                  >
                    {crumb.name}
                  </button>
                </span>
              );
            })}
          </div>
          <div className="zoom-meta">
            <span>
              <strong>
                {((focusFrame.value / layout.totalValue) * 100).toFixed(1)}%
              </strong>{" "}
              ({formatProfileValueCompact(focusFrame.value, profileType)}{" "}
              {profileType === "cpu" ? formatProfileUnitLabel(profileType) : ""})
            </span>
            <button
              type="button"
              className="search-reset"
              onClick={() => setFocusFrameId(null)}
            >
              Reset (Esc)
            </button>
          </div>
        </div>
      ) : null}

      <div className={`explorer-body ${viewMode === "split" ? "split" : ""}`}>
        {loadingGraph && !hasData ? (
          <div className="empty-state" style={{ gridColumn: "1 / -1" }}>
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              Loading flamegraph…
            </Text>
          </div>
        ) : !hasData ? (
          <div className="empty-state" style={{ gridColumn: "1 / -1" }}>
            {loadingServices ? (
              <>
                <Loader size="sm" />
                <Text size="sm" c="dimmed">
                  Discovering services…
                </Text>
              </>
            ) : !hasServices ? (
              <>
                <div className="empty-state-icon">
                  <Flame size={22} />
                </div>
                <Text size="sm" fw={600}>
                  No profiling data in this time range
                </Text>
                <Text size="xs" c="dimmed">
                  Point Intel gProfiler at this Vihren server or expand the
                  selected time window.
                </Text>
              </>
            ) : (
              <>
                <div className="empty-state-icon">
                  <Flame size={22} />
                </div>
                <Text size="sm" fw={600}>
                  No frames match current filters
                </Text>
                <Text size="xs" c="dimmed">
                  Try clearing active runtime, hidden frames, or metadata
                  filters, or widening the time range.
                </Text>
              </>
            )}
          </div>
        ) : viewMode === "sandwich" ? (
          <SandwichView
            data={sandwichData}
            profileType={profileType}
            colorMode={colorMode}
            sortOrder={sortOrder}
            shortNames={shortNames}
            isDark={isDark}
            canGoBack={sandwichHistory.length > 0}
            onGoBack={handleSandwichBack}
            onSelectFunction={openSandwichFor}
            onHighlightInFlamegraph={(fnName) => {
              onSearchChange(fnName);
              onViewModeChange("flamegraph");
            }}
            onHideFrame={(fnName) => {
              onHideFrame(fnName);
              if (fnName === effectiveInspectedFn) {
                onInspectedFunctionChange("");
              }
            }}
            onPinFunction={onPinFunction}
          />
        ) : (
          <>
            {viewMode === "table" || viewMode === "split" ? (
              <div
                className={
                  viewMode === "split" ? "explorer-pane-table" : "top-table-wrap"
                }
              >
                <TopTable
                  rows={tableRows}
                  profileType={profileType}
                  searchTerm={deferredSearch}
                  useRegex={useRegex}
                  shortNames={shortNames}
                  groupBy={tableGroupBy}
                  onGroupByChange={setTableGroupBy}
                  onSelectFunction={(name) => {
                    onSearchChange(name === searchValue ? "" : name);
                  }}
                  onInspectFunction={openSandwichFor}
                  onHideFrame={onHideFrame}
                  onPinFunction={onPinFunction}
                />
              </div>
            ) : null}

            {viewMode === "flamegraph" || viewMode === "split" ? (
              <div className="explorer-pane-flame">
                {loadingGraph ? (
                  <div
                    style={{
                      position: "absolute",
                      top: 10,
                      right: 14,
                      zIndex: 10,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 10px",
                      borderRadius: 999,
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      fontSize: 11.5,
                      color: "var(--text-muted)",
                      boxShadow: "var(--shadow-xs)"
                    }}
                  >
                    <Loader size={12} />
                    Updating…
                  </div>
                ) : null}
                {layout ? (
                  <FlamegraphCanvas
                    ref={canvasRef}
                    layout={layout}
                    profileType={profileType}
                    focusFrameId={focusFrameId}
                    onFocusFrame={setFocusFrameId}
                    searchTerm={deferredSearch}
                    matchedIds={searchStats.matchedIds}
                    orientation={orientation}
                    colorMode={colorMode}
                    shortNames={shortNames}
                    isDark={isDark}
                    onSearchFrame={(frameName) => onSearchChange(frameName)}
                    onInspectFrame={openSandwichFor}
                    onHideFrame={onHideFrame}
                    onPinFrame={onPinFunction}
                  />
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>

      <footer className="explorer-footer">
        <RuntimeLegend
          items={legendItems}
          enabled={enabledRuntimes}
          onToggle={onToggleRuntime}
          distribution={runtimeDist}
          totalSamples={rawTotalSamples}
          onResetAll={onResetRuntimes}
        />
        <ExportBar
          onExportPng={() => onExportPng(canvasRef.current)}
          onExportSvg={onExportSvg}
          onExportCollapsed={onExportCollapsed}
          disabled={!hasData || viewMode === "sandwich"}
        />
      </footer>
    </section>
  );
}

export default ProfilerWorkspace;
