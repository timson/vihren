import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Loader,
  MultiSelect,
  Select,
  Text,
  Tooltip,
  useComputedColorScheme
} from "@mantine/core";
import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowLeftRight,
  ArrowUpWideNarrow,
  Columns2,
  Flame,
  GitCompareArrows,
  Play,
  RotateCcw,
  Table2,
  TrendingUp,
  Type
} from "lucide-react";
import DiffFlamegraphCanvas from "./DiffFlamegraphCanvas";
import DiffTable from "./DiffTable";
import FlamegraphCanvas from "./FlamegraphCanvas";
import SearchBar from "./searchbar";
import { fetchFilterOptions, fetchFlamegraph } from "../lib/api";
import {
  buildDiffFlamegraphLayout,
  buildDiffFunctionTable
} from "../lib/diff";
import {
  buildFlamegraphLayout,
  computeSearchStats
} from "../lib/flamegraph";
import { formatProfileValueCompact, getProfileTypeLabel } from "../lib/format";
import { formatDateTimeLocal } from "../lib/time";
import type {
  FilterGroup,
  FlamegraphOrientation,
  FlamegraphResponse,
  ProfileType,
  ServiceResponse
} from "../types";

type CompareSubView = "diff" | "table" | "side-by-side";

type SideConfig = {
  service: string;
  profileType: ProfileType;
  start: string;
  end: string;
  filters: string[];
};

type CompareViewProps = {
  services: ServiceResponse[];
  defaultService: string;
  defaultProfileType: ProfileType;
  stacksNum: number;
};

function makePresetWindow(hours: number): {
  baseStart: string;
  baseEnd: string;
  compStart: string;
  compEnd: string;
} {
  const now = Date.now();
  const span = hours * 3600 * 1000;
  return {
    baseStart: formatDateTimeLocal(new Date(now - span * 2)),
    baseEnd: formatDateTimeLocal(new Date(now - span)),
    compStart: formatDateTimeLocal(new Date(now - span)),
    compEnd: formatDateTimeLocal(new Date(now))
  };
}

function CompareView({
  services,
  defaultService,
  defaultProfileType,
  stacksNum
}: CompareViewProps) {
  const colorScheme = useComputedColorScheme("light");
  const isDark = colorScheme === "dark";

  const initialService = defaultService || services[0] || "";
  const [initialWindow] = useState(() => makePresetWindow(1));

  const [sideA, setSideA] = useState<SideConfig>({
    service: initialService,
    profileType: defaultProfileType,
    start: initialWindow.baseStart,
    end: initialWindow.baseEnd,
    filters: []
  });

  const [sideB, setSideB] = useState<SideConfig>({
    service: initialService,
    profileType: defaultProfileType,
    start: initialWindow.compStart,
    end: initialWindow.compEnd,
    filters: []
  });

  const [filtersA, setFiltersA] = useState<FilterGroup[]>([]);
  const [filtersB, setFiltersB] = useState<FilterGroup[]>([]);

  const [dataA, setDataA] = useState<FlamegraphResponse | null>(null);
  const [dataB, setDataB] = useState<FlamegraphResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [subView, setSubView] = useState<CompareSubView>("diff");
  const [searchValue, setSearchValue] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [orientation, setOrientation] =
    useState<FlamegraphOrientation>("icicle");
  const [shortNames, setShortNames] = useState(false);
  const [diffSort, setDiffSort] = useState<"weight" | "regression">("weight");
  const [focusDiffId, setFocusDiffId] = useState<number | null>(null);
  const [focusAId, setFocusAId] = useState<number | null>(null);
  const [focusBId, setFocusBId] = useState<number | null>(null);

  const deferredSearch = useDeferredValue(searchValue);
  const abortRef = useRef<AbortController | null>(null);

  // Sync initial service once services finish loading
  useEffect(() => {
    if (!sideA.service && (defaultService || services[0])) {
      const svc = defaultService || services[0];
      setSideA((prev) => ({ ...prev, service: svc }));
      setSideB((prev) => ({ ...prev, service: svc }));
    }
  }, [defaultService, services, sideA.service]);

  const runComparison = useCallback(
    async (cfgA: SideConfig, cfgB: SideConfig) => {
      if (!cfgA.service || !cfgB.service) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      setFocusDiffId(null);
      setFocusAId(null);
      setFocusBId(null);

      try {
        const [resA, resB, optA, optB] = await Promise.all([
          fetchFlamegraph(
            {
              service: cfgA.service,
              profileType: cfgA.profileType,
              start: cfgA.start,
              end: cfgA.end,
              stacksNum,
              filters: cfgA.filters
            },
            controller.signal
          ),
          fetchFlamegraph(
            {
              service: cfgB.service,
              profileType: cfgB.profileType,
              start: cfgB.start,
              end: cfgB.end,
              stacksNum,
              filters: cfgB.filters
            },
            controller.signal
          ),
          fetchFilterOptions(
            {
              service: cfgA.service,
              profileType: cfgA.profileType,
              start: cfgA.start,
              end: cfgA.end,
              filters: []
            },
            controller.signal
          ).catch(() => []),
          fetchFilterOptions(
            {
              service: cfgB.service,
              profileType: cfgB.profileType,
              start: cfgB.start,
              end: cfgB.end,
              filters: []
            },
            controller.signal
          ).catch(() => [])
        ]);

        if (controller.signal.aborted) return;
        setDataA(resA);
        setDataB(resB);
        setFiltersA(optA);
        setFiltersB(optB);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(
          err instanceof Error ? err.message : "Failed to load comparison data"
        );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [stacksNum]
  );

  // Auto-run comparison once a service is ready
  const didAutoRunRef = useRef(false);
  useEffect(() => {
    if (!didAutoRunRef.current && sideA.service && sideB.service) {
      didAutoRunRef.current = true;
      runComparison(sideA, sideB);
    }
  }, [sideA, sideB, runComparison]);

  const applyPreset = (hours: number) => {
    const w = makePresetWindow(hours);
    const nextA = { ...sideA, start: w.baseStart, end: w.baseEnd };
    const nextB = { ...sideB, start: w.compStart, end: w.compEnd };
    setSideA(nextA);
    setSideB(nextB);
    runComparison(nextA, nextB);
  };

  const handleSwap = () => {
    const nextA = sideB;
    const nextB = sideA;
    setSideA(nextA);
    setSideB(nextB);
    setDataA(dataB);
    setDataB(dataA);
    setFiltersA(filtersB);
    setFiltersB(filtersA);
  };

  const serviceOptions = useMemo(
    () => services.map((s) => ({ value: s, label: s })),
    [services]
  );

  const profileTypeOptions = [
    { value: "cpu", label: "CPU" },
    { value: "offcpu", label: "Off-CPU" },
    { value: "allocation", label: "Alloc" }
  ];

  const toMultiSelectData = (groups: FilterGroup[]) =>
    groups.map((g) => ({
      group: g.group,
      items: g.items
    }));

  const diffLayout = useMemo(
    () => buildDiffFlamegraphLayout(dataA, dataB, diffSort),
    [dataA, dataB, diffSort]
  );

  const diffRows = useMemo(
    () => buildDiffFunctionTable(dataA, dataB),
    [dataA, dataB]
  );

  const layoutA = useMemo(
    () => (dataA ? buildFlamegraphLayout(dataA, "left-heavy") : null),
    [dataA]
  );
  const layoutB = useMemo(
    () => (dataB ? buildFlamegraphLayout(dataB, "left-heavy") : null),
    [dataB]
  );

  const searchStatsA = useMemo(
    () => computeSearchStats(layoutA, deferredSearch, focusAId, useRegex),
    [layoutA, deferredSearch, focusAId, useRegex]
  );
  const searchStatsB = useMemo(
    () => computeSearchStats(layoutB, deferredSearch, focusBId, useRegex),
    [layoutB, deferredSearch, focusBId, useRegex]
  );

  const summaryDelta = useMemo(() => {
    const a = diffLayout?.baseTotal ?? 0;
    const b = diffLayout?.compTotal ?? 0;
    if (a <= 0) return null;
    return ((b - a) / a) * 100;
  }, [diffLayout]);

  const activeProfileType = sideB.profileType;

  return (
    <div className="compare-page">
      <div className="compare-header">
        <div>
          <Text size="lg" fw={700}>
            Compare &amp; Differential Flamegraph
          </Text>
          <Text size="xs" c="dimmed">
            Spot CPU and off-CPU regressions between deployments, time windows,
            hosts, or containers
          </Text>
        </div>

        <div className="compare-presets">
          <button
            type="button"
            className="export-button"
            onClick={() => applyPreset(1)}
          >
            Last 1h vs Prev 1h
          </button>
          <button
            type="button"
            className="export-button"
            onClick={() => applyPreset(3)}
          >
            Last 3h vs Prev 3h
          </button>
          <button
            type="button"
            className="export-button"
            onClick={() => applyPreset(24)}
          >
            Last 24h vs Prev 24h
          </button>
          <Tooltip label="Swap Baseline (A) and Comparison (B)" withArrow>
            <button
              type="button"
              className="icon-btn square"
              style={{ height: 32, width: 32 }}
              onClick={handleSwap}
              aria-label="Swap Baseline and Comparison"
            >
              <ArrowLeftRight size={14} />
            </button>
          </Tooltip>
          <button
            type="button"
            className="icon-btn primary"
            style={{ height: 32, fontSize: 12.5 }}
            onClick={() => runComparison(sideA, sideB)}
            disabled={loading || !sideA.service || !sideB.service}
          >
            <Play size={13} />
            Compare
          </button>
        </div>
      </div>

      <div className="compare-sides-grid">
        <div className="compare-side-card">
          <div className="compare-side-header">
            <span className="compare-side-badge base">Baseline (A)</span>
            {diffLayout ? (
              <span className="stat-sub">
                {formatProfileValueCompact(
                  diffLayout.baseTotal,
                  sideA.profileType
                )}{" "}
                {sideA.profileType === "cpu" ? "samples" : ""}
              </span>
            ) : null}
          </div>
          <div className="compare-side-controls">
            <Select
              aria-label="Baseline service"
              size="xs"
              data={serviceOptions}
              value={sideA.service || null}
              searchable
              placeholder="Service"
              onChange={(v) =>
                setSideA((prev) => ({ ...prev, service: v || "", filters: [] }))
              }
            />
            <Select
              aria-label="Baseline profile type"
              size="xs"
              data={profileTypeOptions}
              value={sideA.profileType}
              onChange={(v) =>
                setSideA((prev) => ({
                  ...prev,
                  profileType: (v as ProfileType) || "cpu"
                }))
              }
            />
            <input
              type="datetime-local"
              aria-label="Baseline start"
              className="compare-dt-input"
              value={sideA.start}
              onChange={(e) =>
                setSideA((prev) => ({ ...prev, start: e.target.value }))
              }
            />
            <input
              type="datetime-local"
              aria-label="Baseline end"
              className="compare-dt-input"
              value={sideA.end}
              onChange={(e) =>
                setSideA((prev) => ({ ...prev, end: e.target.value }))
              }
            />
          </div>
          {filtersA.length > 0 ? (
            <MultiSelect
              aria-label="Baseline filters"
              size="xs"
              placeholder="Optional filters (namespace / workload / container / host)…"
              data={toMultiSelectData(filtersA)}
              value={sideA.filters}
              onChange={(vals) =>
                setSideA((prev) => ({ ...prev, filters: vals }))
              }
              searchable
              clearable
            />
          ) : null}
        </div>

        <div className="compare-side-card">
          <div className="compare-side-header">
            <span className="compare-side-badge comp">Comparison (B)</span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              {diffLayout ? (
                <span className="stat-sub">
                  {formatProfileValueCompact(
                    diffLayout.compTotal,
                    sideB.profileType
                  )}{" "}
                  {sideB.profileType === "cpu" ? "samples" : ""}
                </span>
              ) : null}
              {summaryDelta !== null ? (
                <span
                  className={`diff-delta-pill ${
                    summaryDelta > 1
                      ? "pos"
                      : summaryDelta < -1
                        ? "neg"
                        : "flat"
                  }`}
                >
                  {summaryDelta > 0 ? "+" : ""}
                  {summaryDelta.toFixed(1)}% vol
                </span>
              ) : null}
            </div>
          </div>
          <div className="compare-side-controls">
            <Select
              aria-label="Comparison service"
              size="xs"
              data={serviceOptions}
              value={sideB.service || null}
              searchable
              placeholder="Service"
              onChange={(v) =>
                setSideB((prev) => ({ ...prev, service: v || "", filters: [] }))
              }
            />
            <Select
              aria-label="Comparison profile type"
              size="xs"
              data={profileTypeOptions}
              value={sideB.profileType}
              onChange={(v) =>
                setSideB((prev) => ({
                  ...prev,
                  profileType: (v as ProfileType) || "cpu"
                }))
              }
            />
            <input
              type="datetime-local"
              aria-label="Comparison start"
              className="compare-dt-input"
              value={sideB.start}
              onChange={(e) =>
                setSideB((prev) => ({ ...prev, start: e.target.value }))
              }
            />
            <input
              type="datetime-local"
              aria-label="Comparison end"
              className="compare-dt-input"
              value={sideB.end}
              onChange={(e) =>
                setSideB((prev) => ({ ...prev, end: e.target.value }))
              }
            />
          </div>
          {filtersB.length > 0 ? (
            <MultiSelect
              aria-label="Comparison filters"
              size="xs"
              placeholder="Optional filters (namespace / workload / container / host)…"
              data={toMultiSelectData(filtersB)}
              value={sideB.filters}
              onChange={(vals) =>
                setSideB((prev) => ({ ...prev, filters: vals }))
              }
              searchable
              clearable
            />
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="error-banner" role="alert">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <AlertCircle size={16} />
            {error}
          </span>
          <button
            type="button"
            className="export-button"
            onClick={() => runComparison(sideA, sideB)}
          >
            Retry
          </button>
        </div>
      ) : null}

      <section className="explorer-card" aria-label="Comparison explorer">
        <div className="explorer-toolbar">
          <div className="explorer-toolbar-left">
            <div className="timeline-tabs" role="tablist" aria-label="Comparison view">
              <button
                type="button"
                role="tab"
                aria-selected={subView === "diff"}
                className={`timeline-tab ${subView === "diff" ? "active" : ""}`}
                onClick={() => setSubView("diff")}
              >
                <GitCompareArrows size={13} />
                Diff Flamegraph
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subView === "table"}
                className={`timeline-tab ${subView === "table" ? "active" : ""}`}
                onClick={() => setSubView("table")}
              >
                <Table2 size={13} />
                Regressions Table
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subView === "side-by-side"}
                className={`timeline-tab ${subView === "side-by-side" ? "active" : ""}`}
                onClick={() => setSubView("side-by-side")}
              >
                <Columns2 size={13} />
                Side-by-Side
              </button>
            </div>

            <SearchBar
              value={searchValue}
              onChange={setSearchValue}
              onReset={() => setSearchValue("")}
              onSubmit={setSearchValue}
              useRegex={useRegex}
              onToggleRegex={() => setUseRegex((prev) => !prev)}
              regexError={searchStatsB.regexError}
            />
          </div>

          <div className="explorer-toolbar-right">
            <Tooltip
              label={
                shortNames
                  ? "Symbol names: Shortened"
                  : "Symbol names: Full paths"
              }
              withArrow
            >
              <button
                type="button"
                className={`icon-btn square ${shortNames ? "active-accent" : ""}`}
                style={{ height: 32, width: 32 }}
                aria-label="Toggle short names"
                onClick={() => setShortNames((prev) => !prev)}
              >
                <Type size={14} />
              </button>
            </Tooltip>

            {subView === "diff" ? (
              <Tooltip
                label={
                  diffSort === "regression"
                    ? "Sorted by biggest regressions first"
                    : "Sorted by weight (click to sort biggest regressions first)"
                }
                withArrow
              >
                <button
                  type="button"
                  className={`icon-btn square ${diffSort === "regression" ? "active-accent" : ""}`}
                  style={{ height: 32, width: 32 }}
                  aria-label="Sort by regressions"
                  onClick={() =>
                    setDiffSort((prev) =>
                      prev === "weight" ? "regression" : "weight"
                    )
                  }
                >
                  <TrendingUp size={15} />
                </button>
              </Tooltip>
            ) : null}

            {subView !== "table" ? (
              <Tooltip
                label={
                  orientation === "icicle"
                    ? "Orientation: Icicle (top-down)"
                    : "Orientation: Flame (bottom-up)"
                }
                withArrow
              >
                <button
                  type="button"
                  className="icon-btn square"
                  style={{ height: 32, width: 32 }}
                  aria-label="Toggle orientation"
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

            {focusDiffId !== null && subView === "diff" ? (
              <button
                type="button"
                className="icon-btn active-accent"
                style={{ height: 32, fontSize: 12 }}
                onClick={() => setFocusDiffId(null)}
              >
                <RotateCcw size={13} />
                Reset zoom
              </button>
            ) : null}
          </div>
        </div>

        <div className="explorer-body">
          {loading ? (
            <div className="empty-state">
              <Loader size="sm" />
              <Text size="sm" c="dimmed">
                Fetching Baseline &amp; Comparison profiles…
              </Text>
            </div>
          ) : !diffLayout ||
            (diffLayout.baseTotal === 0 && diffLayout.compTotal === 0) ? (
            <div className="empty-state">
              <div className="empty-state-icon">
                <Flame size={22} />
              </div>
              <Text size="sm" fw={600}>
                No profiling data to compare
              </Text>
              <Text size="xs" c="dimmed">
                Select two time windows or filters with data and click Compare.
              </Text>
            </div>
          ) : subView === "table" ? (
            <DiffTable
              rows={diffRows}
              profileType={activeProfileType}
              searchTerm={deferredSearch}
              useRegex={useRegex}
              shortNames={shortNames}
              onSelectFunction={(name) => {
                setSearchValue(name);
                setSubView("diff");
              }}
            />
          ) : subView === "side-by-side" ? (
            <div className="compare-sbs-grid">
              <div className="compare-sbs-pane">
                <div className="compare-sbs-title">
                  <span className="compare-side-badge base">Baseline (A)</span>
                  <span className="stat-sub">
                    {sideA.service} · {getProfileTypeLabel(sideA.profileType)}
                  </span>
                </div>
                {layoutA ? (
                  <FlamegraphCanvas
                    layout={layoutA}
                    profileType={sideA.profileType}
                    focusFrameId={focusAId}
                    onFocusFrame={setFocusAId}
                    searchTerm={deferredSearch}
                    matchedIds={searchStatsA.matchedIds}
                    orientation={orientation}
                    colorMode="runtime"
                    shortNames={shortNames}
                    isDark={isDark}
                    onSearchFrame={setSearchValue}
                  />
                ) : (
                  <div className="sandwich-empty">No baseline frames</div>
                )}
              </div>

              <div className="compare-sbs-pane">
                <div className="compare-sbs-title">
                  <span className="compare-side-badge comp">
                    Comparison (B)
                  </span>
                  <span className="stat-sub">
                    {sideB.service} · {getProfileTypeLabel(sideB.profileType)}
                  </span>
                </div>
                {layoutB ? (
                  <FlamegraphCanvas
                    layout={layoutB}
                    profileType={sideB.profileType}
                    focusFrameId={focusBId}
                    onFocusFrame={setFocusBId}
                    searchTerm={deferredSearch}
                    matchedIds={searchStatsB.matchedIds}
                    orientation={orientation}
                    colorMode="runtime"
                    shortNames={shortNames}
                    isDark={isDark}
                    onSearchFrame={setSearchValue}
                  />
                ) : (
                  <div className="sandwich-empty">No comparison frames</div>
                )}
              </div>
            </div>
          ) : (
            <div className="explorer-pane-flame">
              <DiffFlamegraphCanvas
                layout={diffLayout}
                profileType={activeProfileType}
                focusFrameId={focusDiffId}
                onFocusFrame={setFocusDiffId}
                searchTerm={deferredSearch}
                useRegex={useRegex}
                orientation={orientation}
                shortNames={shortNames}
                isDark={isDark}
                onSearchFrame={setSearchValue}
              />
            </div>
          )}
        </div>

        <footer className="explorer-footer">
          <div className="diff-legend">
            <span style={{ color: "var(--success)", fontWeight: 600 }}>
              Improved (-pp)
            </span>
            <span className="diff-legend-gradient" aria-hidden="true" />
            <span style={{ color: "var(--danger)", fontWeight: 600 }}>
              Regressed (+pp)
            </span>
            <span style={{ color: "var(--text-muted)", marginLeft: 8 }}>
              Normalized share change (B − A)
            </span>
          </div>
          <span className="stat-sub">
            {diffRows.length} unique functions compared
          </span>
        </footer>
      </section>
    </div>
  );
}

export default CompareView;
