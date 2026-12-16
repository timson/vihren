import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import Sidebar from "./components/sidebar";
import TopBar from "./components/topbar";
import ActiveFiltersBar from "./components/ActiveFiltersBar";
import StatsBar from "./components/statsbar";
import TimelinePanel from "./components/TimelinePanel";
import ProfilerWorkspace from "./components/ProfilerWorkspace";
import CompareView from "./components/CompareView";
import ServicesOverviewView from "./components/ServicesOverviewView";
import StorageStatusView from "./components/StorageStatusView";
import type { FlamegraphCanvasHandle } from "./components/FlamegraphCanvas";
import type { SampleBin } from "./components/samplesTimeline";
import { useProfilingData } from "./hooks/useProfilingData";
import {
  allRuntimeKeys,
  filterFlamegraphData,
  pruneHiddenFrames
} from "./lib/flamegraph";
import { buildExportFilename, triggerBackendDownload } from "./lib/export";
import {
  formatDateTimeLocal,
  getInitialTimeState,
  parseRangeToMs,
  syncTimeToUrl,
  timeRanges
} from "./lib/time";
import type {
  ActivePage,
  AutoRefreshInterval,
  ExplorerViewMode,
  GraphViewMode,
  ProfileType,
  RuntimeKey
} from "./types";

const FILTER_STORAGE_KEY = "flamedb:selected_filters";
const STACKS_NUM_STORAGE_KEY = "flamedb:stacks_num";
const STATS_COLLAPSED_KEY = "vihren:stats_collapsed";
const TIMELINE_COLLAPSED_KEY = "vihren:timeline_collapsed";
const MAXIMIZED_STORAGE_KEY = "vihren:flamegraph_maximized";
const DEFAULT_STACKS_NUM = 10000;

function readStoredBool(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function readInitialUrlState() {
  const params = new URLSearchParams(window.location.search);
  const pageParam = params.get("page");
  const page: ActivePage =
    pageParam === "services" ||
    pageParam === "compare" ||
    pageParam === "storage"
      ? pageParam
      : "profiler";
  const service = params.get("service") ?? "";
  const ptParam = params.get("profile_type");
  const profileType: ProfileType =
    ptParam === "offcpu" || ptParam === "allocation" || ptParam === "cpu"
      ? ptParam
      : "cpu";
  const viewParam = params.get("view");
  const viewMode: ExplorerViewMode =
    viewParam === "table" ||
    viewParam === "split" ||
    viewParam === "sandwich" ||
    viewParam === "flamegraph"
      ? viewParam
      : "flamegraph";
  const search = params.get("search") ?? "";
  const useRegex = params.get("regex") === "1";
  const app = params.get("app") ?? "";
  const fn = params.get("fn") ?? "";
  const hiddenFrames = params.getAll("hide").filter(Boolean);
  const urlFilters = params.getAll("filter").filter(Boolean);

  return {
    page,
    service,
    profileType,
    viewMode,
    search,
    useRegex,
    app,
    fn,
    hiddenFrames,
    urlFilters
  };
}

function readStoredFilters(urlFilters: string[]): string[] {
  if (urlFilters.length > 0) return urlFilters;
  try {
    const raw = localStorage.getItem(FILTER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

function readStoredStacksNum(): number {
  const stored = localStorage.getItem(STACKS_NUM_STORAGE_KEY);
  if (stored) {
    const parsed = Number(stored);
    if (!Number.isNaN(parsed) && parsed >= 1000 && parsed <= 100000) {
      return parsed;
    }
  }
  return DEFAULT_STACKS_NUM;
}

function App() {
  const [initialUrl] = useState(readInitialUrlState);
  const [activePage, setActivePage] = useState<ActivePage>(initialUrl.page);
  const [selectedService, setSelectedService] = useState(initialUrl.service);
  const [profileType, setProfileType] = useState<ProfileType>(
    initialUrl.profileType
  );
  const [viewMode, setViewMode] = useState<ExplorerViewMode>(
    initialUrl.viewMode
  );
  const [timePickerOpen, setTimePickerOpen] = useState(false);

  const [initialTimeState] = useState(() =>
    getInitialTimeState(timeRanges.map((r) => r.value))
  );
  const [timeRange, setTimeRange] = useState(initialTimeState.timeRange);
  const [startTime, setStartTime] = useState(initialTimeState.start);
  const [endTime, setEndTime] = useState(initialTimeState.end);
  const [appliedStartTime, setAppliedStartTime] = useState(
    initialTimeState.start
  );
  const [appliedEndTime, setAppliedEndTime] = useState(initialTimeState.end);

  const [selectedFilters, setSelectedFilters] = useState<string[]>(() =>
    readStoredFilters(initialUrl.urlFilters)
  );
  const [samplesResetKey, setSamplesResetKey] = useState(0);
  const [searchValue, setSearchValue] = useState(initialUrl.search);
  const [useRegex, setUseRegex] = useState(initialUrl.useRegex);
  const [inspectedFunction, setInspectedFunction] = useState(initialUrl.fn);
  const [pinnedFunction, setPinnedFunction] = useState("");
  const [hiddenFrames, setHiddenFrames] = useState<string[]>(
    initialUrl.hiddenFrames
  );
  const [graphView, setGraphView] = useState<GraphViewMode>("samples");
  const [selectedRootFrame, setSelectedRootFrame] = useState(initialUrl.app);
  const [enabledRuntimes, setEnabledRuntimes] =
    useState<RuntimeKey[]>(allRuntimeKeys);
  const [stacksNum, setStacksNum] = useState<number>(readStoredStacksNum);
  const [autoRefreshMs, setAutoRefreshMs] = useState<AutoRefreshInterval>(0);
  const [statsCollapsed, setStatsCollapsed] = useState(() =>
    readStoredBool(STATS_COLLAPSED_KEY)
  );
  const [timelineCollapsed, setTimelineCollapsed] = useState(() =>
    readStoredBool(TIMELINE_COLLAPSED_KEY)
  );
  const [flamegraphMaximized, setFlamegraphMaximized] = useState(() =>
    readStoredBool(MAXIMIZED_STORAGE_KEY)
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(selectedFilters));
  }, [selectedFilters]);

  // Keep deep-link URL params synchronized with current explorer state
  useEffect(() => {
    const url = new URL(window.location.href);
    const setOrDelete = (key: string, val: string) => {
      if (val) url.searchParams.set(key, val);
      else url.searchParams.delete(key);
    };

    setOrDelete("page", activePage === "profiler" ? "" : activePage);
    setOrDelete("service", selectedService);
    setOrDelete("profile_type", profileType === "cpu" ? "" : profileType);
    setOrDelete("view", viewMode === "flamegraph" ? "" : viewMode);
    setOrDelete("search", searchValue.trim());
    setOrDelete("regex", useRegex ? "1" : "");
    setOrDelete("app", selectedRootFrame);
    setOrDelete("fn", viewMode === "sandwich" ? inspectedFunction : "");

    url.searchParams.delete("hide");
    for (const h of hiddenFrames) {
      url.searchParams.append("hide", h);
    }

    url.searchParams.delete("filter");
    for (const f of selectedFilters) {
      url.searchParams.append("filter", f);
    }

    window.history.replaceState({}, "", url.toString());
  }, [
    activePage,
    selectedService,
    profileType,
    viewMode,
    searchValue,
    useRegex,
    selectedRootFrame,
    inspectedFunction,
    hiddenFrames,
    selectedFilters
  ]);

  const handleStacksNumChange = useCallback((value: number) => {
    const clamped = Math.max(1000, Math.min(100000, value));
    setStacksNum(clamped);
    localStorage.setItem(STACKS_NUM_STORAGE_KEY, String(clamped));
  }, []);

  const getEffectiveTimes = useCallback((): [string, string] => {
    if (timeRange !== "custom") {
      const now = new Date();
      return [
        formatDateTimeLocal(
          new Date(now.getTime() - parseRangeToMs(timeRange))
        ),
        formatDateTimeLocal(now)
      ];
    }
    return [appliedStartTime, appliedEndTime];
  }, [timeRange, appliedStartTime, appliedEndTime]);

  const {
    services,
    loadingServices,
    availableProfileTypes,
    graphData,
    loadingGraph,
    filterOptions,
    allFilterOptions,
    loadingFilters,
    sampleCounts,
    loadingSamples,
    functionTimeline,
    loadingFunctionTimeline,
    metricsGraph,
    loadingMetrics,
    summaryStats,
    loadingSummary,
    error,
    refreshAll
  } = useProfilingData({
    selectedService,
    profileType,
    pinnedFunction,
    onSelectDefaultService: setSelectedService,
    selectedFilters,
    onReconcileFilters: setSelectedFilters,
    appliedStartTime,
    appliedEndTime,
    getEffectiveTimes,
    stacksNum,
    graphView,
    autoRefreshMs
  });

  // Global keyboard shortcuts: "/" focuses search, "r" refreshes
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.key === "/" && activePage === "profiler") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "r" && activePage === "profiler") {
        e.preventDefault();
        refreshAll();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activePage, refreshAll]);

  const serviceOptions = useMemo(
    () => services.map((service) => ({ value: service, label: service })),
    [services]
  );

  const filteredGraphData = useMemo(() => {
    if (!graphData) return null;
    const byRuntime = filterFlamegraphData(graphData, enabledRuntimes);
    if (!byRuntime) return null;
    return pruneHiddenFrames(byRuntime, hiddenFrames);
  }, [graphData, enabledRuntimes, hiddenFrames]);

  const rootFrameOptions = useMemo(() => {
    const options = [{ value: "", label: "All apps" }];
    const children = filteredGraphData?.children ?? [];
    if (children.length === 0) return options;

    const total =
      filteredGraphData?.value ??
      children.reduce((sum, child) => sum + (child.value ?? 0), 0);

    const entries = children
      .map((child) => {
        const val = child.value ?? 0;
        const percent = total > 0 ? (val / total) * 100 : 0;
        return { name: child.name ?? "", percent };
      })
      .filter((e) => e.name)
      .sort((a, b) => b.percent - a.percent);

    for (const entry of entries) {
      options.push({
        value: entry.name,
        label: `${entry.name} (${entry.percent.toFixed(1)}%)`
      });
    }
    return options;
  }, [filteredGraphData]);

  const displayGraphData = useMemo(() => {
    if (!filteredGraphData) return null;
    if (!selectedRootFrame) return filteredGraphData;
    const selected = filteredGraphData.children?.find(
      (child) => child.name === selectedRootFrame
    );
    return selected ?? filteredGraphData;
  }, [filteredGraphData, selectedRootFrame]);

  useEffect(() => {
    if (!selectedRootFrame) return;
    const available = new Set(rootFrameOptions.map((o) => o.value));
    if (!available.has(selectedRootFrame)) {
      setSelectedRootFrame("");
    }
  }, [rootFrameOptions, selectedRootFrame]);

  const sampleBins = useMemo<SampleBin[]>(() => {
    if (sampleCounts.length === 0) return [];
    const centers = sampleCounts.map((pt) => new Date(pt.time).getTime());
    if (centers.length === 1) {
      const c = centers[0];
      const interval = 60_000;
      return [
        {
          startTs: c - interval / 2,
          endTs: c + interval / 2,
          centerTs: c,
          value: sampleCounts[0].samples
        }
      ];
    }
    const diffs = centers
      .slice(1)
      .map((v, i) => Math.max(1, v - centers[i]))
      .sort((a, b) => a - b);
    const mid = Math.floor(diffs.length / 2);
    const baseIntervalMs =
      diffs.length % 2 === 0
        ? Math.round((diffs[mid - 1] + diffs[mid]) / 2)
        : diffs[mid];
    return centers.map((center, index) => ({
      startTs: center - baseIntervalMs / 2,
      endTs: center + baseIntervalMs / 2,
      centerTs: center,
      value: sampleCounts[index].samples
    }));
  }, [sampleCounts]);

  const toggleRuntime = useCallback(
    (runtime: RuntimeKey) => {
      const isAllEnabled = enabledRuntimes.length === allRuntimeKeys.length;
      const isEnabled = enabledRuntimes.includes(runtime);
      if (isAllEnabled) {
        setEnabledRuntimes([runtime]);
        return;
      }
      if (!isEnabled) {
        setEnabledRuntimes([...enabledRuntimes, runtime]);
        return;
      }
      const remaining = enabledRuntimes.filter((r) => r !== runtime);
      setEnabledRuntimes(remaining.length > 0 ? remaining : allRuntimeKeys);
    },
    [enabledRuntimes]
  );

  const handleHideFrame = useCallback((frameName: string) => {
    setHiddenFrames((prev) =>
      prev.includes(frameName) ? prev : [...prev, frameName]
    );
  }, []);

  const handleToggleStatsCollapsed = useCallback(() => {
    setStatsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STATS_COLLAPSED_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);

  const handleToggleTimelineCollapsed = useCallback(() => {
    setTimelineCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(TIMELINE_COLLAPSED_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);

  const handleToggleMaximize = useCallback(() => {
    setFlamegraphMaximized((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MAXIMIZED_STORAGE_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);

  const handlePinFunction = useCallback((frameName: string) => {
    setPinnedFunction(frameName);
    setGraphView("function");
    setFlamegraphMaximized(false);
    setTimelineCollapsed(false);
    try {
      localStorage.setItem(MAXIMIZED_STORAGE_KEY, "0");
      localStorage.setItem(TIMELINE_COLLAPSED_KEY, "0");
    } catch {}
  }, []);

  const handleUnpinFunction = useCallback(() => {
    setPinnedFunction("");
    setGraphView((prev) => (prev === "function" ? "samples" : prev));
  }, []);

  const applyTimeSelection = useCallback(
    (nextStart?: string, nextEnd?: string, nextRange?: string) => {
      const computedStart = nextStart ?? startTime;
      const computedEnd = nextEnd ?? endTime;
      const computedRange = nextRange ?? "custom";
      if (nextStart) setStartTime(nextStart);
      if (nextEnd) setEndTime(nextEnd);
      setTimeRange(computedRange);
      setAppliedStartTime(computedStart);
      setAppliedEndTime(computedEnd);
      setSamplesResetKey((prev) => prev + 1);
      syncTimeToUrl(computedRange, computedStart, computedEnd);
    },
    [startTime, endTime]
  );

  const handleExportPng = useCallback(
    (canvasHandle: FlamegraphCanvasHandle | null) => {
      const [start] = getEffectiveTimes();
      canvasHandle?.exportPng(
        buildExportFilename(selectedService, start, "png")
      );
    },
    [getEffectiveTimes, selectedService]
  );

  const handleExportSvg = useCallback(() => {
    const [start, end] = getEffectiveTimes();
    triggerBackendDownload(
      {
        service: selectedService,
        profileType,
        start,
        end,
        stacksNum,
        filters: selectedFilters
      },
      "svg",
      buildExportFilename(selectedService, start, "svg")
    );
  }, [
    getEffectiveTimes,
    selectedService,
    profileType,
    stacksNum,
    selectedFilters
  ]);

  const handleExportCollapsed = useCallback(() => {
    const [start, end] = getEffectiveTimes();
    triggerBackendDownload(
      {
        service: selectedService,
        profileType,
        start,
        end,
        stacksNum,
        filters: selectedFilters
      },
      "collapsed_file",
      buildExportFilename(selectedService, start, "collapsed")
    );
  }, [
    getEffectiveTimes,
    selectedService,
    profileType,
    stacksNum,
    selectedFilters
  ]);

  return (
    <div className="shell">
      <Sidebar
        activePage={activePage}
        onPageChange={setActivePage}
        stacksNum={stacksNum}
        onStacksNumChange={handleStacksNumChange}
      />

      <main className="main">
        {activePage === "services" ? (
          <ServicesOverviewView
            onOpenService={(svc, pt) => {
              setSelectedService(svc);
              setProfileType(pt);
              setActivePage("profiler");
            }}
            onCompareService={(svc, pt) => {
              setSelectedService(svc);
              setProfileType(pt);
              setActivePage("compare");
            }}
          />
        ) : activePage === "storage" ? (
          <StorageStatusView />
        ) : activePage === "compare" ? (
          <CompareView
            services={services}
            defaultService={selectedService}
            defaultProfileType={profileType}
            stacksNum={stacksNum}
          />
        ) : (
          <>
            <TopBar
              loadingServices={loadingServices}
              loadingGraph={loadingGraph}
              loadingFilters={loadingFilters}
              serviceOptions={serviceOptions}
              selectedService={selectedService}
              profileType={profileType}
              availableProfileTypes={availableProfileTypes}
              onProfileTypeChange={setProfileType}
              filterOptions={filterOptions}
              allFilterOptions={allFilterOptions}
              selectedFilters={selectedFilters}
              onFiltersChange={setSelectedFilters}
              onServiceChange={(value) => setSelectedService(value)}
              onRefreshAll={refreshAll}
              timeRanges={timeRanges}
              timeRange={timeRange}
              timePickerOpen={timePickerOpen}
              onToggleTimePicker={() => setTimePickerOpen((prev) => !prev)}
              onCloseTimePicker={() => setTimePickerOpen(false)}
              onTimeRangeChange={setTimeRange}
              startTime={startTime}
              endTime={endTime}
              onStartTimeChange={setStartTime}
              onEndTimeChange={setEndTime}
              onApplyTimeSelection={applyTimeSelection}
              autoRefreshMs={autoRefreshMs}
              onAutoRefreshChange={setAutoRefreshMs}
            />

            <ActiveFiltersBar
              selectedFilters={selectedFilters}
              onRemoveFilter={(val) =>
                setSelectedFilters((prev) => prev.filter((item) => item !== val))
              }
              onClearAllFilters={() => setSelectedFilters([])}
              selectedRootFrame={selectedRootFrame}
              onClearRootFrame={() => setSelectedRootFrame("")}
              enabledRuntimes={enabledRuntimes}
              onResetRuntimes={() => setEnabledRuntimes(allRuntimeKeys)}
              hiddenFrames={hiddenFrames}
              onRestoreHiddenFrame={(name) =>
                setHiddenFrames((prev) => prev.filter((item) => item !== name))
              }
              onClearHiddenFrames={() => setHiddenFrames([])}
            />

            {error ? (
              <div className="error-banner" role="alert">
                <span
                  style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                >
                  <AlertCircle size={16} />
                  {error}
                </span>
                <button
                  type="button"
                  className="export-button"
                  onClick={refreshAll}
                >
                  Retry
                </button>
              </div>
            ) : null}

            {!flamegraphMaximized ? (
              <>
                <StatsBar
                  summary={summaryStats}
                  loading={loadingSummary}
                  queryExecTime={graphData?.exec_time}
                  profileType={profileType}
                  collapsed={statsCollapsed}
                  onToggleCollapse={handleToggleStatsCollapsed}
                />

                <TimelinePanel
                  graphView={graphView}
                  onGraphViewChange={setGraphView}
                  profileType={profileType}
                  sampleBins={sampleBins}
                  loadingSamples={loadingSamples}
                  metricsPoints={metricsGraph}
                  loadingMetrics={loadingMetrics}
                  pinnedFunction={pinnedFunction}
                  functionTimeline={functionTimeline}
                  loadingFunctionTimeline={loadingFunctionTimeline}
                  onUnpinFunction={handleUnpinFunction}
                  resetKey={samplesResetKey}
                  collapsed={timelineCollapsed}
                  onToggleCollapse={handleToggleTimelineCollapsed}
                  onSelectRange={(start, end) => {
                    applyTimeSelection(
                      formatDateTimeLocal(start),
                      formatDateTimeLocal(end)
                    );
                    setSamplesResetKey((prev) => prev + 1);
                  }}
                />
              </>
            ) : null}

            <ProfilerWorkspace
              profileType={profileType}
              displayGraphData={displayGraphData}
              rawGraphData={graphData}
              loadingGraph={loadingGraph}
              loadingServices={loadingServices}
              hasServices={services.length > 0}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              searchValue={searchValue}
              onSearchChange={setSearchValue}
              useRegex={useRegex}
              onToggleRegex={() => setUseRegex((prev) => !prev)}
              searchInputRef={searchInputRef}
              inspectedFunction={inspectedFunction}
              onInspectedFunctionChange={setInspectedFunction}
              onHideFrame={handleHideFrame}
              onPinFunction={handlePinFunction}
              rootFrameOptions={rootFrameOptions}
              selectedRootFrame={selectedRootFrame}
              onRootFrameChange={setSelectedRootFrame}
              enabledRuntimes={enabledRuntimes}
              onToggleRuntime={toggleRuntime}
              onResetRuntimes={() => setEnabledRuntimes(allRuntimeKeys)}
              onExportPng={handleExportPng}
              onExportSvg={handleExportSvg}
              onExportCollapsed={handleExportCollapsed}
              maximized={flamegraphMaximized}
              onToggleMaximize={handleToggleMaximize}
            />
          </>
        )}
      </main>
    </div>
  );
}

export default App;
