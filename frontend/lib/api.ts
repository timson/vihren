import { formatForApi } from "./time";
import type {
  DBStatus,
  DBStatusResponse,
  FilterGroup,
  FilterValue,
  FlamegraphResponse,
  FunctionTimePoint,
  FunctionTimelineResponse,
  MetricsGraphResponse,
  MetricsSummary,
  ProfileType,
  QueryMetaResponse,
  SampleCountResponse,
  SamplePoint,
  ServiceOverview,
  ServiceResponse,
  ServicesOverviewResponse,
  SummaryResponse,
  SummaryStats
} from "../types";

export const API = {
  services: "/api/v1/services",
  servicesOverview: "/api/v1/services/overview",
  flamegraph: "/api/v1/flamegraph",
  queryMeta: "/api/v1/query",
  metricsGraph: "/api/v1/metrics/graph",
  summary: "/api/v1/summary",
  dbStatus: "/api/v1/flamedb/status"
} as const;

export const META_TARGETS = [
  { label: "Namespace", lookupFor: "namespace" },
  { label: "Workload", lookupFor: "workload" },
  { label: "Container", lookupFor: "container" },
  { label: "Hostname", lookupFor: "hostname" },
  { label: "Instance Type", lookupFor: "instance_type" }
] as const;

const METRICS_FILTER_KEYS = new Set(["hostname", "instance_type"]);

export function appendFiltersToUrl(url: URL, selectedFilters: string[]) {
  for (const value of selectedFilters) {
    const sep = value.indexOf(":");
    if (sep <= 0) continue;
    const key = value.slice(0, sep);
    const item = value.slice(sep + 1);
    if (item) {
      url.searchParams.append(key, item);
    }
  }
}

export function appendMetricsFiltersToUrl(url: URL, selectedFilters: string[]) {
  for (const value of selectedFilters) {
    const sep = value.indexOf(":");
    if (sep <= 0) continue;
    const key = value.slice(0, sep);
    const item = value.slice(sep + 1);
    if (item && METRICS_FILTER_KEYS.has(key)) {
      url.searchParams.append(key, item);
    }
  }
}

export function buildFlamegraphUrl(params: {
  service: string;
  profileType?: ProfileType;
  start: string;
  end: string;
  stacksNum: number;
  filters: string[];
  format?: "svg" | "collapsed_file";
}): string {
  const url = new URL(API.flamegraph, window.location.origin);
  url.searchParams.set("service", params.service);
  url.searchParams.set("profile_type", params.profileType || "cpu");
  url.searchParams.set("start_datetime", formatForApi(params.start));
  url.searchParams.set("end_datetime", formatForApi(params.end));
  url.searchParams.set("stacks_num", String(params.stacksNum));
  appendFiltersToUrl(url, params.filters);
  if (params.format) {
    url.searchParams.set("format", params.format);
  }
  return url.toString();
}

export async function fetchServices(
  start: string,
  end: string,
  signal?: AbortSignal
): Promise<ServiceResponse[]> {
  const url = new URL(API.services, window.location.origin);
  url.searchParams.set("start_datetime", formatForApi(start));
  url.searchParams.set("end_datetime", formatForApi(end));
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) {
    throw new Error(`Failed to load services (${res.status})`);
  }
  const payload = await res.json();
  return Array.isArray(payload?.result) ? payload.result : [];
}

export async function fetchServicesOverview(
  start: string,
  end: string,
  signal?: AbortSignal
): Promise<ServiceOverview[]> {
  const url = new URL(API.servicesOverview, window.location.origin);
  url.searchParams.set("start_datetime", formatForApi(start));
  url.searchParams.set("end_datetime", formatForApi(end));
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) {
    throw new Error(`Failed to load services overview (${res.status})`);
  }
  const payload = (await res.json()) as ServicesOverviewResponse;
  return Array.isArray(payload?.result) ? payload.result : [];
}

export async function fetchFunctionTimeline(
  params: {
    service: string;
    profileType?: ProfileType;
    functionName: string;
    start: string;
    end: string;
    filters: string[];
  },
  signal?: AbortSignal
): Promise<FunctionTimePoint[]> {
  const url = new URL(API.queryMeta, window.location.origin);
  url.searchParams.set("service", params.service);
  url.searchParams.set("profile_type", params.profileType || "cpu");
  url.searchParams.set("function_name", params.functionName);
  url.searchParams.set("start_datetime", formatForApi(params.start));
  url.searchParams.set("end_datetime", formatForApi(params.end));
  url.searchParams.set("lookup_for", "function_timeline");
  appendFiltersToUrl(url, params.filters);

  const res = await fetch(url.toString(), { signal });
  if (!res.ok) {
    throw new Error(`Failed to load function timeline (${res.status})`);
  }
  const payload = (await res.json()) as FunctionTimelineResponse;
  const result = Array.isArray(payload?.result) ? payload.result : [];
  return [...result].sort(
    (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()
  );
}

export async function fetchFlamegraph(
  params: {
    service: string;
    profileType?: ProfileType;
    start: string;
    end: string;
    stacksNum: number;
    filters: string[];
  },
  signal?: AbortSignal
): Promise<FlamegraphResponse> {
  const res = await fetch(buildFlamegraphUrl(params), { signal });
  if (!res.ok) {
    throw new Error(`Failed to load flamegraph (${res.status})`);
  }
  return (await res.json()) as FlamegraphResponse;
}

export async function fetchProfileTypes(
  params: {
    service: string;
    start: string;
    end: string;
    filters: string[];
  },
  signal?: AbortSignal
): Promise<ProfileType[]> {
  const url = new URL(API.queryMeta, window.location.origin);
  url.searchParams.set("service", params.service);
  url.searchParams.set("start_datetime", formatForApi(params.start));
  url.searchParams.set("end_datetime", formatForApi(params.end));
  url.searchParams.set("lookup_for", "profile_type");
  appendFiltersToUrl(url, params.filters);

  const res = await fetch(url.toString(), { signal });
  if (!res.ok) {
    return ["cpu"];
  }
  const payload = (await res.json()) as QueryMetaResponse;
  const raw = Array.isArray(payload?.result) ? payload.result : [];
  const types = raw
    .map((item) => (typeof item === "string" ? item : item?.name))
    .filter((v): v is ProfileType => Boolean(v));
  return types.length > 0 ? types : ["cpu"];
}

export async function fetchFilterOptions(
  params: {
    service: string;
    profileType?: ProfileType;
    start: string;
    end: string;
    filters: string[];
  },
  signal?: AbortSignal
): Promise<FilterGroup[]> {
  const groups = await Promise.all(
    META_TARGETS.map(async (target) => {
      const url = new URL(API.queryMeta, window.location.origin);
      url.searchParams.set("service", params.service);
      url.searchParams.set("profile_type", params.profileType || "cpu");
      url.searchParams.set("start_datetime", formatForApi(params.start));
      url.searchParams.set("end_datetime", formatForApi(params.end));
      url.searchParams.set("lookup_for", target.lookupFor);

      // Standard faceted search (OR within a facet, AND across facets):
      // exclude filters belonging to this same facet so selecting one value
      // (e.g. a container or host) never hides its sibling options.
      const selfPrefix = `${target.lookupFor}:`;
      const otherFacetFilters = params.filters.filter(
        (f) => !f.startsWith(selfPrefix)
      );
      appendFiltersToUrl(url, otherFacetFilters);

      const res = await fetch(url.toString(), { signal });
      if (!res.ok) {
        return { group: target.label, lookupFor: target.lookupFor, items: [] };
      }
      const payload = (await res.json()) as QueryMetaResponse;
      const rawValues = Array.isArray(payload?.result) ? payload.result : [];
      const names = rawValues
        .map((item) =>
          typeof item === "string" ? item : (item as FilterValue)?.name
        )
        .filter((value): value is string => Boolean(value));
      return {
        group: target.label,
        lookupFor: target.lookupFor,
        items: names.map((name) => ({
          value: `${target.lookupFor}:${name}`,
          label: name
        }))
      };
    })
  );
  return groups.filter((group) => group.items.length > 0);
}

export async function fetchSampleCounts(
  params: {
    service: string;
    profileType?: ProfileType;
    start: string;
    end: string;
    filters: string[];
  },
  signal?: AbortSignal
): Promise<SamplePoint[]> {
  const url = new URL(API.queryMeta, window.location.origin);
  url.searchParams.set("service", params.service);
  url.searchParams.set("profile_type", params.profileType || "cpu");
  url.searchParams.set("start_datetime", formatForApi(params.start));
  url.searchParams.set("end_datetime", formatForApi(params.end));
  url.searchParams.set("lookup_for", "samples");
  appendFiltersToUrl(url, params.filters);

  const res = await fetch(url.toString(), { signal });
  if (!res.ok) {
    throw new Error(`Failed to load sample counts (${res.status})`);
  }
  const payload = (await res.json()) as SampleCountResponse;
  const result = Array.isArray(payload?.result) ? payload.result : [];
  return [...result].sort(
    (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()
  );
}

export async function fetchMetricsGraph(
  params: {
    service: string;
    start: string;
    end: string;
    filters: string[];
  },
  signal?: AbortSignal
): Promise<MetricsSummary[]> {
  const url = new URL(API.metricsGraph, window.location.origin);
  url.searchParams.set("service", params.service);
  url.searchParams.set("start_datetime", formatForApi(params.start));
  url.searchParams.set("end_datetime", formatForApi(params.end));
  appendMetricsFiltersToUrl(url, params.filters);

  const res = await fetch(url.toString(), { signal });
  if (res.status === 204) {
    return [];
  }
  if (!res.ok) {
    throw new Error(`Failed to load metrics (${res.status})`);
  }
  const payload = (await res.json()) as MetricsGraphResponse;
  const result = Array.isArray(payload?.result) ? payload.result : [];
  return [...result].sort(
    (a, b) =>
      new Date(a.time ?? 0).getTime() - new Date(b.time ?? 0).getTime()
  );
}

export async function fetchSummaryStats(
  params: {
    service: string;
    profileType?: ProfileType;
    start: string;
    end: string;
    filters: string[];
  },
  signal?: AbortSignal
): Promise<SummaryStats | null> {
  const url = new URL(API.summary, window.location.origin);
  url.searchParams.set("service", params.service);
  url.searchParams.set("profile_type", params.profileType || "cpu");
  url.searchParams.set("start_datetime", formatForApi(params.start));
  url.searchParams.set("end_datetime", formatForApi(params.end));
  appendFiltersToUrl(url, params.filters);

  const res = await fetch(url.toString(), { signal });
  if (res.status === 204) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Failed to load summary (${res.status})`);
  }
  const payload = (await res.json()) as SummaryResponse;
  return payload?.result ?? null;
}

export async function fetchDBStatus(
  signal?: AbortSignal
): Promise<DBStatus | null> {
  const url = new URL(API.dbStatus, window.location.origin);
  const res = await fetch(url.toString(), { signal });
  if (res.status === 204) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Failed to load storage status (${res.status})`);
  }
  const payload = (await res.json()) as DBStatusResponse;
  return payload?.result ?? null;
}
