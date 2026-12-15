import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  HardDrive,
  MemoryStick,
  Server
} from "lucide-react";
import { formatProfileValueCompact, formatProfileValueDetailed } from "../lib/format";
import { formatLatency } from "../lib/time";
import type { ProfileType, SummaryStats } from "../types";

type StatsBarProps = {
  summary?: SummaryStats | null;
  loading?: boolean;
  queryExecTime?: number;
  profileType?: ProfileType;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
};

const compactNumber = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1
});

const exactNumber = new Intl.NumberFormat("en");

const formatPercent = (value: number) => {
  if (!Number.isFinite(value)) {
    return "0.0%";
  }
  return `${value.toFixed(1)}%`;
};

const formatSamples = (value: number) => {
  if (!Number.isFinite(value)) {
    return "0";
  }
  return compactNumber.format(value);
};

function StatsBar({
  summary,
  loading,
  queryExecTime,
  profileType = "cpu",
  collapsed = false,
  onToggleCollapse
}: StatsBarProps) {
  const isReady = Boolean(summary) && !loading;
  const safeSummary = summary ?? {
    samples: 0,
    avg_cpu: 0,
    max_cpu: 0,
    current_cpu: 0,
    avg_memory: 0,
    max_memory: 0,
    current_memory: 0,
    nodes: 0
  };

  const latency = formatLatency(queryExecTime);
  const primaryLabel =
    profileType === "offcpu"
      ? "Off-CPU time"
      : profileType === "allocation"
        ? "Allocated memory"
        : "Samples collected";
  const primaryIcon =
    profileType === "offcpu" ? (
      <Clock size={14} aria-hidden="true" />
    ) : profileType === "allocation" ? (
      <HardDrive size={14} aria-hidden="true" />
    ) : (
      <Activity size={14} aria-hidden="true" />
    );

  const primaryValue = isReady
    ? profileType === "cpu"
      ? formatSamples(safeSummary.samples)
      : formatProfileValueCompact(safeSummary.samples, profileType)
    : "—";

  if (collapsed) {
    return (
      <div
        className="stats-collapsed-bar"
        role="region"
        aria-label="Summary metrics"
      >
        <div className="stats-collapsed-items">
          <span className="stats-collapsed-item">
            {primaryIcon}
            <span className="stats-collapsed-label">{primaryLabel}:</span>
            <strong>{primaryValue}</strong>
            {latency ? <span className="stat-sub">({latency})</span> : null}
          </span>
          <span className="stats-collapsed-sep" aria-hidden="true">·</span>
          <span className="stats-collapsed-item">
            <Cpu size={13} aria-hidden="true" />
            <span className="stats-collapsed-label">CPU:</span>
            <strong>{isReady ? `${formatPercent(safeSummary.avg_cpu)} avg` : "—"}</strong>
            {isReady ? (
              <span className="stat-sub">max {formatPercent(safeSummary.max_cpu)}</span>
            ) : null}
          </span>
          <span className="stats-collapsed-sep" aria-hidden="true">·</span>
          <span className="stats-collapsed-item">
            <MemoryStick size={13} aria-hidden="true" />
            <span className="stats-collapsed-label">Memory:</span>
            <strong>{isReady ? `${formatPercent(safeSummary.avg_memory)} avg` : "—"}</strong>
            {isReady ? (
              <span className="stat-sub">max {formatPercent(safeSummary.max_memory)}</span>
            ) : null}
          </span>
          <span className="stats-collapsed-sep" aria-hidden="true">·</span>
          <span className="stats-collapsed-item">
            <Server size={13} aria-hidden="true" />
            <strong>{isReady ? String(safeSummary.nodes) : "—"}</strong>
            <span className="stats-collapsed-label">
              {safeSummary.nodes === 1 ? "node" : "nodes"}
            </span>
          </span>
        </div>
        {onToggleCollapse ? (
          <button
            type="button"
            className="collapse-toggle-btn"
            aria-label="Expand summary metrics"
            aria-expanded={false}
            title="Expand summary cards"
            onClick={onToggleCollapse}
          >
            <ChevronDown size={14} />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="stats-grid" role="region" aria-label="Summary metrics">
      <div
        className="stat-card"
        title={
          isReady
            ? profileType === "offcpu"
              ? `${exactNumber.format(safeSummary.samples)} µs total off-CPU`
              : `${exactNumber.format(safeSummary.samples)} ${profileType === "allocation" ? "bytes" : "samples"}`
            : undefined
        }
      >
        <div className="stat-card-header">
          <span className="stat-label">
            {primaryIcon}
            {primaryLabel}
          </span>
          {latency ? (
            <span className="stat-sub" title="Flamegraph query time">
              {latency}
            </span>
          ) : null}
        </div>
        <div className="stat-value-row">
          <span className="stat-primary">
            {isReady
              ? profileType === "cpu"
                ? formatSamples(safeSummary.samples)
                : formatProfileValueCompact(safeSummary.samples, profileType)
              : "—"}
          </span>
          {isReady ? (
            <span className="stat-sub">
              {profileType === "offcpu"
                ? `${exactNumber.format(safeSummary.samples)} µs`
                : profileType === "allocation"
                  ? `${formatProfileValueDetailed(safeSummary.samples, profileType)} total`
                  : `${exactNumber.format(safeSummary.samples)} total`}
            </span>
          ) : null}
        </div>
      </div>

      <div className="stat-card">
        <div className="stat-card-header">
          <span className="stat-label">
            <Cpu size={14} aria-hidden="true" />
            CPU Utilization
          </span>
          {isReady ? (
            <span className="stat-sub">
              now {formatPercent(safeSummary.current_cpu)}
            </span>
          ) : null}
        </div>
        <div className="stat-value-row">
          <span className="stat-primary">
            {isReady ? `${formatPercent(safeSummary.avg_cpu)} avg` : "—"}
          </span>
          {isReady ? (
            <span className="stat-sub">
              max {formatPercent(safeSummary.max_cpu)}
            </span>
          ) : null}
        </div>
        <div className="stat-bar-track" aria-hidden="true">
          <div
            className="stat-bar-fill"
            style={{
              width: `${isReady ? Math.min(100, Math.max(0, safeSummary.avg_cpu)) : 0}%`,
              background: "var(--accent-chart)"
            }}
          />
          {isReady && safeSummary.max_cpu > 0 ? (
            <div
              className="stat-bar-peak"
              style={{
                left: `${Math.min(99, Math.max(0, safeSummary.max_cpu))}%`
              }}
            />
          ) : null}
        </div>
      </div>

      <div className="stat-card">
        <div className="stat-card-header">
          <span className="stat-label">
            <MemoryStick size={14} aria-hidden="true" />
            Memory utilization
          </span>
          {isReady ? (
            <span className="stat-sub">
              now {formatPercent(safeSummary.current_memory)}
            </span>
          ) : null}
        </div>
        <div className="stat-value-row">
          <span className="stat-primary">
            {isReady ? `${formatPercent(safeSummary.avg_memory)} avg` : "—"}
          </span>
          {isReady ? (
            <span className="stat-sub">
              max {formatPercent(safeSummary.max_memory)}
            </span>
          ) : null}
        </div>
        <div className="stat-bar-track" aria-hidden="true">
          <div
            className="stat-bar-fill"
            style={{
              width: `${isReady ? Math.min(100, Math.max(0, safeSummary.avg_memory)) : 0}%`,
              background: "var(--success)"
            }}
          />
          {isReady && safeSummary.max_memory > 0 ? (
            <div
              className="stat-bar-peak"
              style={{
                left: `${Math.min(99, Math.max(0, safeSummary.max_memory))}%`
              }}
            />
          ) : null}
        </div>
      </div>

      <div className="stat-card">
        <div className="stat-card-header">
          <span className="stat-label">
            <Server size={14} aria-hidden="true" />
            Nodes
          </span>
          {onToggleCollapse ? (
            <button
              type="button"
              className="collapse-toggle-btn"
              aria-label="Collapse summary metrics"
              aria-expanded={true}
              title="Collapse summary row to expand flamegraph area"
              onClick={onToggleCollapse}
            >
              <ChevronUp size={14} />
            </button>
          ) : null}
        </div>
        <div className="stat-value-row">
          <span className="stat-primary">
            {isReady ? String(safeSummary.nodes) : "—"}
          </span>
          {isReady ? (
            <span className="stat-sub">
              {safeSummary.nodes === 1 ? "host reporting" : "hosts reporting"}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default StatsBar;
