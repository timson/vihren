import { useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronsUpDown,
  ChevronUp,
  Cpu,
  Gauge,
  MemoryStick,
  TrendingUp,
  X
} from "lucide-react";
import SamplesTimeline, { type SampleBin } from "./samplesTimeline";
import MetricsTimeline, { PSI_SERIES } from "./metricsTimeline";
import FunctionTimeline from "./FunctionTimeline";
import { shortenSymbolName } from "../lib/flamegraph";
import type {
  FunctionTimePoint,
  GraphViewMode,
  MetricsSummary,
  ProfileType
} from "../types";

type TimelinePanelProps = {
  graphView: GraphViewMode;
  onGraphViewChange: (mode: GraphViewMode) => void;
  profileType: ProfileType;
  sampleBins: SampleBin[];
  loadingSamples: boolean;
  metricsPoints: MetricsSummary[];
  loadingMetrics: boolean;
  pinnedFunction: string;
  functionTimeline: FunctionTimePoint[];
  loadingFunctionTimeline: boolean;
  onUnpinFunction: () => void;
  resetKey: number;
  onSelectRange: (start: Date, end: Date) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
};

function TimelinePanel({
  graphView,
  onGraphViewChange,
  profileType,
  sampleBins,
  loadingSamples,
  metricsPoints,
  loadingMetrics,
  pinnedFunction,
  functionTimeline,
  loadingFunctionTimeline,
  onUnpinFunction,
  resetKey,
  onSelectRange,
  collapsed = false,
  onToggleCollapse
}: TimelinePanelProps) {
  const [expanded, setExpanded] = useState(false);

  const handleSelectTab = (mode: GraphViewMode) => {
    onGraphViewChange(mode);
    if (collapsed && onToggleCollapse) {
      onToggleCollapse();
    }
  };

  const primaryTabLabel =
    profileType === "offcpu"
      ? "Off-CPU"
      : profileType === "allocation"
        ? "Allocations"
        : "Samples";

  return (
    <section
      className={`timeline-card ${collapsed ? "collapsed" : ""}`}
      aria-label="Activity timeline"
    >
      <div className="timeline-header">
        <div className="timeline-tabs" role="tablist" aria-label="Timeline metric">
          <button
            type="button"
            role="tab"
            aria-selected={graphView === "samples"}
            className={`timeline-tab ${graphView === "samples" ? "active" : ""}`}
            onClick={() => handleSelectTab("samples")}
          >
            <Activity size={13} aria-hidden="true" />
            {primaryTabLabel}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={graphView === "cpu"}
            className={`timeline-tab ${graphView === "cpu" ? "active" : ""}`}
            onClick={() => handleSelectTab("cpu")}
          >
            <Cpu size={13} aria-hidden="true" />
            CPU
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={graphView === "memory"}
            className={`timeline-tab ${graphView === "memory" ? "active" : ""}`}
            onClick={() => handleSelectTab("memory")}
          >
            <MemoryStick size={13} aria-hidden="true" />
            Memory
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={graphView === "psi"}
            className={`timeline-tab ${graphView === "psi" ? "active" : ""}`}
            onClick={() => handleSelectTab("psi")}
            title="Linux Pressure Stall Information (CPU / I/O / Memory)"
          >
            <Gauge size={13} aria-hidden="true" />
            PSI
          </button>
          {pinnedFunction ? (
            <button
              type="button"
              role="tab"
              aria-selected={graphView === "function"}
              className={`timeline-tab ${graphView === "function" ? "active" : ""}`}
              onClick={() => handleSelectTab("function")}
              title={`Pinned function: ${pinnedFunction}`}
              style={{ maxWidth: 260 }}
            >
              <TrendingUp size={13} color="var(--warning)" aria-hidden="true" />
              <span
                className="mono"
                style={{
                  fontSize: 11.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                }}
              >
                {shortenSymbolName(pinnedFunction)}
              </span>
              <span
                role="button"
                tabIndex={0}
                aria-label="Unpin function timeline"
                onClick={(e) => {
                  e.stopPropagation();
                  onUnpinFunction();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.stopPropagation();
                    onUnpinFunction();
                  }
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  marginLeft: 2,
                  opacity: 0.75
                }}
              >
                <X size={12} />
              </span>
            </button>
          ) : null}
        </div>

        <div className="timeline-meta">
          {graphView === "psi" ? (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap"
              }}
            >
              {PSI_SERIES.map((s) => (
                <span
                  key={s.key}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 2,
                      background: s.color,
                      display: "inline-block"
                    }}
                  />
                  {s.label}
                </span>
              ))}
            </span>
          ) : graphView === "cpu" || graphView === "memory" ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <span
                  style={{
                    width: 10,
                    height: 2,
                    background: "var(--accent-chart)",
                    display: "inline-block"
                  }}
                />
                Avg
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <span
                  style={{
                    width: 10,
                    height: 0,
                    borderTop: "1.5px dashed var(--accent-peak)",
                    display: "inline-block"
                  }}
                />
                Max
              </span>
            </span>
          ) : graphView === "function" ? (
            <span style={{ color: "var(--warning)", fontWeight: 500 }}>
              % of {primaryTabLabel}
            </span>
          ) : null}
          {!collapsed ? (
            <>
              <span>Drag to zoom range</span>
              <button
                type="button"
                className="collapse-toggle-btn"
                aria-label={expanded ? "Compact chart height" : "Tall chart height"}
                title={expanded ? "Switch to compact chart height" : "Switch to taller chart height"}
                onClick={() => setExpanded((prev) => !prev)}
              >
                <ChevronsUpDown size={14} />
              </button>
            </>
          ) : (
            <span>Chart collapsed</span>
          )}
          {onToggleCollapse ? (
            <button
              type="button"
              className="collapse-toggle-btn"
              aria-label={collapsed ? "Expand timeline chart" : "Collapse timeline chart"}
              aria-expanded={!collapsed}
              title={
                collapsed
                  ? "Show timeline chart"
                  : "Hide timeline chart to expand flamegraph area"
              }
              onClick={onToggleCollapse}
            >
              {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
          ) : null}
        </div>
      </div>

      {collapsed ? null : graphView === "samples" ? (
        <SamplesTimeline
          bins={sampleBins}
          loading={loadingSamples}
          expanded={expanded}
          profileType={profileType}
          resetKey={resetKey}
          onSelectRange={onSelectRange}
        />
      ) : graphView === "function" && pinnedFunction ? (
        <FunctionTimeline
          functionName={pinnedFunction}
          points={functionTimeline}
          loading={loadingFunctionTimeline}
          profileType={profileType}
          expanded={expanded}
          resetKey={resetKey}
          onSelectRange={onSelectRange}
        />
      ) : (
        <MetricsTimeline
          points={metricsPoints}
          loading={loadingMetrics}
          mode={graphView === "function" ? "cpu" : graphView}
          expanded={expanded}
          resetKey={resetKey}
          onSelectRange={onSelectRange}
        />
      )}
    </section>
  );
}

export default TimelinePanel;
