export type ServiceResponse = string;

export type FilterValue = {
  name: string;
  samples?: number;
};

export type FilterGroup = {
  group: string;
  lookupFor: string;
  items: { value: string; label: string }[];
};

export type QueryMetaResponse = {
  result?: (FilterValue | string)[];
  exec_time?: number;
};

export type SamplePoint = {
  time: string;
  samples: number;
};

export type SampleCountResponse = {
  result?: SamplePoint[];
  exec_time?: number;
};

export type FunctionTimePoint = {
  time: string;
  samples: number;
  total: number;
  percentage: number;
};

export type FunctionTimelineResponse = {
  result?: FunctionTimePoint[];
  exec_time?: number;
};

export type ServiceOverview = {
  service: string;
  profile_types: ProfileType[];
  nodes: number;
  cpu_samples: number;
  offcpu_us: number;
  avg_cpu: number;
  max_cpu: number;
  current_cpu: number;
  avg_memory: number;
  max_memory: number;
  current_memory: number;
  max_psi_cpu?: number;
  max_psi_io?: number;
  max_psi_memory?: number;
  last_seen: string;
};

export type ServicesOverviewResponse = {
  result?: ServiceOverview[];
  exec_time?: number;
};

export type ProfileType = "cpu" | "offcpu" | "allocation" | (string & {});

export type ProfileUnit = "samples" | "us" | "bytes";

export type MetricsSummary = {
  time?: string;
  avg_cpu: number;
  max_cpu: number;
  avg_memory: number;
  max_memory: number;
  percentile_memory: number;
  ext_metrics?: Record<string, number>;
};

export type MetricsGraphResponse = {
  result?: MetricsSummary[];
  exec_time?: number;
};

export type SummaryStats = {
  samples: number;
  avg_cpu: number;
  max_cpu: number;
  current_cpu: number;
  avg_memory: number;
  max_memory: number;
  current_memory: number;
  nodes: number;
};

export type SummaryResponse = {
  result?: SummaryStats;
  exec_time?: number;
};

export type FlamegraphNode = {
  name: string;
  value?: number;
  language?: string;
  children?: FlamegraphNode[];
};

export type FlamegraphResponse = FlamegraphNode & {
  profile_type?: ProfileType;
  unit?: ProfileUnit;
  olap_time?: number;
  exec_time?: number;
  percentiles?: Record<string, string>;
};

export type TableStatus = {
  name: string;
  rows: number;
  bytes_on_disk: number;
  bytes_on_disk_human: string;
  data_uncompressed_bytes: number;
  data_uncompressed_human: string;
  compression_ratio: number;
  min_timestamp?: string;
  max_timestamp?: string;
};

export type DBStatus = {
  total_rows: number;
  total_bytes: number;
  total_bytes_human: string;
  tables: TableStatus[];
};

export type DBStatusResponse = {
  result?: DBStatus;
  exec_time?: number;
};

export type RuntimeKey =
  | "appid"
  | "java"
  | "python"
  | "php"
  | "ruby"
  | "node"
  | "dotnet"
  | "cpp"
  | "kernel"
  | "go"
  | "rust"
  | "other";

export type LegendItem = {
  key: RuntimeKey;
  label: string;
  color: string;
};

export type TimeRangeOption = {
  label: string;
  shortLabel?: string;
  value: string;
};

export type GraphViewMode = "samples" | "cpu" | "memory" | "psi" | "function";
export type ExplorerViewMode = "flamegraph" | "table" | "split" | "sandwich";
export type FlamegraphOrientation = "icicle" | "flame";
export type FlamegraphColorMode = "runtime" | "heat" | "package";
export type FlamegraphSortOrder = "left-heavy" | "alphabetical";
export type TableGroupBy = "function" | "package" | "runtime";
export type ActivePage = "services" | "profiler" | "compare" | "storage";
export type AutoRefreshInterval = 0 | 15000 | 30000 | 60000 | 300000;
