import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchFilterOptions,
  fetchFlamegraph,
  fetchFunctionTimeline,
  fetchMetricsGraph,
  fetchProfileTypes,
  fetchSampleCounts,
  fetchServices,
  fetchSummaryStats
} from "../lib/api";
import type {
  AutoRefreshInterval,
  FilterGroup,
  FlamegraphResponse,
  FunctionTimePoint,
  GraphViewMode,
  MetricsSummary,
  ProfileType,
  SamplePoint,
  ServiceResponse,
  SummaryStats
} from "../types";

type UseProfilingDataParams = {
  selectedService: string;
  profileType: ProfileType;
  pinnedFunction: string;
  onSelectDefaultService: (service: string) => void;
  selectedFilters: string[];
  onReconcileFilters: (updater: (prev: string[]) => string[]) => void;
  appliedStartTime: string;
  appliedEndTime: string;
  getEffectiveTimes: () => [string, string];
  stacksNum: number;
  graphView: GraphViewMode;
  autoRefreshMs: AutoRefreshInterval;
};

function isAbortError(err: unknown): boolean {
  return (
    err instanceof DOMException && err.name === "AbortError"
  );
}

export function useProfilingData({
  selectedService,
  profileType,
  pinnedFunction,
  onSelectDefaultService,
  selectedFilters,
  onReconcileFilters,
  appliedStartTime,
  appliedEndTime,
  getEffectiveTimes,
  stacksNum,
  graphView,
  autoRefreshMs
}: UseProfilingDataParams) {
  const [services, setServices] = useState<ServiceResponse[]>([]);
  const [loadingServices, setLoadingServices] = useState(true);
  const [availableProfileTypes, setAvailableProfileTypes] = useState<
    ProfileType[]
  >(["cpu"]);

  const [graphData, setGraphData] = useState<FlamegraphResponse | null>(null);
  const [loadingGraph, setLoadingGraph] = useState(false);

  const [filterOptions, setFilterOptions] = useState<FilterGroup[]>([]);
  const [allFilterOptions, setAllFilterOptions] = useState<FilterGroup[]>([]);
  const [loadingFilters, setLoadingFilters] = useState(false);

  const [sampleCounts, setSampleCounts] = useState<SamplePoint[]>([]);
  const [loadingSamples, setLoadingSamples] = useState(false);

  const [functionTimeline, setFunctionTimeline] = useState<FunctionTimePoint[]>(
    []
  );
  const [loadingFunctionTimeline, setLoadingFunctionTimeline] = useState(false);

  const [metricsGraph, setMetricsGraph] = useState<MetricsSummary[]>([]);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  const [summaryStats, setSummaryStats] = useState<SummaryStats | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const servicesAbortRef = useRef<AbortController | null>(null);
  const dataAbortRef = useRef<AbortController | null>(null);
  const allFiltersCacheKeyRef = useRef<string>("");

  const loadServices = useCallback(async () => {
    servicesAbortRef.current?.abort();
    const controller = new AbortController();
    servicesAbortRef.current = controller;

    setLoadingServices(true);
    try {
      const [start, end] = getEffectiveTimes();
      const result = await fetchServices(start, end, controller.signal);
      if (controller.signal.aborted) return;
      setServices(result);
      if (!selectedService && result.length > 0) {
        onSelectDefaultService(result[0]);
      }
    } catch (err) {
      if (isAbortError(err)) return;
      setServices([]);
      setError(err instanceof Error ? err.message : "Failed to load services");
    } finally {
      if (!controller.signal.aborted) {
        setLoadingServices(false);
      }
    }
  }, [getEffectiveTimes, selectedService, onSelectDefaultService]);

  const loadServiceData = useCallback(async () => {
    if (!selectedService) {
      setGraphData(null);
      setFilterOptions([]);
      setAllFilterOptions([]);
      allFiltersCacheKeyRef.current = "";
      setSampleCounts([]);
      setMetricsGraph([]);
      setSummaryStats(null);
      setAvailableProfileTypes(["cpu"]);
      return;
    }

    dataAbortRef.current?.abort();
    const controller = new AbortController();
    dataAbortRef.current = controller;

    const [start, end] = getEffectiveTimes();
    const baseParams = {
      service: selectedService,
      profileType,
      start,
      end,
      filters: selectedFilters
    };

    setError(null);
    setLoadingGraph(true);
    setLoadingFilters(true);
    setLoadingSamples(true);
    setLoadingSummary(true);
    if (graphView !== "samples") {
      setLoadingMetrics(true);
    }

    const profileTypesTask = fetchProfileTypes(
      { service: selectedService, start, end, filters: selectedFilters },
      controller.signal
    )
      .then((types) => {
        if (!controller.signal.aborted) {
          setAvailableProfileTypes(types);
        }
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setAvailableProfileTypes(["cpu"]);
      });

    const flamegraphTask = fetchFlamegraph(
      { ...baseParams, stacksNum },
      controller.signal
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setGraphData(data);
        }
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setGraphData(null);
        setError(err instanceof Error ? err.message : "Failed to load flamegraph");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingGraph(false);
      });

    const allFiltersCacheKey = `${selectedService}|${profileType}|${appliedStartTime}|${appliedEndTime}`;
    const needUnscopedFetch =
      selectedFilters.length > 0 &&
      allFiltersCacheKeyRef.current !== allFiltersCacheKey;

    const reconcileWithGroups = (groups: FilterGroup[]) => {
      onReconcileFilters((prev) => {
        if (prev.length === 0) return prev;
        const allowed = new Set(
          groups.flatMap((group) => group.items.map((item) => item.value))
        );
        const next = prev.filter((val) => allowed.has(val));
        if (
          next.length === prev.length &&
          next.every((val, i) => val === prev[i])
        ) {
          return prev;
        }
        return next;
      });
    };

    const filtersTask = Promise.all([
      fetchFilterOptions(baseParams, controller.signal),
      needUnscopedFetch
        ? fetchFilterOptions({ ...baseParams, filters: [] }, controller.signal)
        : Promise.resolve(null)
    ])
      .then(([scopedGroups, unscopedGroups]) => {
        if (controller.signal.aborted) return;
        setFilterOptions(scopedGroups);
        if (selectedFilters.length === 0) {
          setAllFilterOptions(scopedGroups);
          allFiltersCacheKeyRef.current = allFiltersCacheKey;
        } else if (unscopedGroups) {
          setAllFilterOptions(unscopedGroups);
          allFiltersCacheKeyRef.current = allFiltersCacheKey;
          reconcileWithGroups(unscopedGroups);
        }
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setFilterOptions([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingFilters(false);
      });

    const samplesTask = fetchSampleCounts(baseParams, controller.signal)
      .then((pts) => {
        if (!controller.signal.aborted) setSampleCounts(pts);
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setSampleCounts([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSamples(false);
      });

    const summaryTask = fetchSummaryStats(baseParams, controller.signal)
      .then((stats) => {
        if (!controller.signal.aborted) setSummaryStats(stats);
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setSummaryStats(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSummary(false);
      });

    const metricsTask =
      graphView === "cpu" || graphView === "memory" || graphView === "psi"
        ? fetchMetricsGraph(baseParams, controller.signal)
            .then((pts) => {
              if (!controller.signal.aborted) setMetricsGraph(pts);
            })
            .catch((err) => {
              if (isAbortError(err)) return;
              setMetricsGraph([]);
            })
            .finally(() => {
              if (!controller.signal.aborted) setLoadingMetrics(false);
            })
        : Promise.resolve();

    let fnTask: Promise<void> = Promise.resolve();
    if (pinnedFunction) {
      setLoadingFunctionTimeline(true);
      fnTask = fetchFunctionTimeline(
        { ...baseParams, functionName: pinnedFunction },
        controller.signal
      )
        .then((pts) => {
          if (!controller.signal.aborted) setFunctionTimeline(pts);
        })
        .catch((err) => {
          if (isAbortError(err)) return;
          setFunctionTimeline([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoadingFunctionTimeline(false);
        });
    } else {
      setFunctionTimeline([]);
    }

    await Promise.all([
      profileTypesTask,
      flamegraphTask,
      filtersTask,
      samplesTask,
      summaryTask,
      metricsTask,
      fnTask
    ]);

    if (!controller.signal.aborted) {
      setLastUpdated(new Date());
    }
  }, [
    selectedService,
    profileType,
    pinnedFunction,
    selectedFilters,
    appliedStartTime,
    appliedEndTime,
    stacksNum,
    graphView,
    getEffectiveTimes,
    onReconcileFilters
  ]);

  // Load services when time window changes
  useEffect(() => {
    loadServices();
    return () => {
      servicesAbortRef.current?.abort();
    };
  }, [loadServices, appliedStartTime, appliedEndTime]);

  // Auto-select first service when services arrive
  useEffect(() => {
    if (!selectedService && services.length > 0) {
      onSelectDefaultService(services[0]);
    }
  }, [selectedService, services, onSelectDefaultService]);

  // Load profiling data whenever query parameters change
  useEffect(() => {
    loadServiceData();
    return () => {
      dataAbortRef.current?.abort();
    };
  }, [loadServiceData, appliedStartTime, appliedEndTime]);

  // Optional auto-refresh
  useEffect(() => {
    if (!autoRefreshMs || !selectedService) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        loadServiceData();
      }
    }, autoRefreshMs);
    return () => window.clearInterval(id);
  }, [autoRefreshMs, selectedService, loadServiceData]);

  const refreshAll = useCallback(() => {
    allFiltersCacheKeyRef.current = "";
    loadServices();
    loadServiceData();
  }, [loadServices, loadServiceData]);

  return {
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
    lastUpdated,
    refreshAll,
    refreshServices: loadServices,
    refreshData: loadServiceData
  };
}
