import { useEffect, useMemo, useRef, useState } from "react";
import { useContainerWidth } from "../hooks/useContainerWidth";
import { formatAxisTime, formatFullDateTime } from "../lib/time";
import ChartTooltip from "./chartTooltip";
import type { MetricsSummary } from "../types";

export const PSI_SERIES = [
  { key: "psi.cpu.some", label: "CPU some", color: "#6366f1" },
  { key: "psi.io.some", label: "I/O some", color: "#f59e0b" },
  { key: "psi.io.full", label: "I/O full", color: "#ef4444" },
  { key: "psi.memory.some", label: "Mem some", color: "#10b981" },
  { key: "psi.memory.full", label: "Mem full", color: "#a855f7" }
] as const;

type MetricsTimelineProps = {
  points: MetricsSummary[];
  loading: boolean;
  mode: "cpu" | "memory" | "psi";
  expanded: boolean;
  onSelectRange: (start: Date, end: Date) => void;
  resetKey: number;
};

const axisHeight = 24;
const chartPadding = 8;
const yAxisWidth = 42;
const minLabelPx = 76;

type SeriesPoint = {
  ts: number;
  time: Date;
  avg: number;
  max: number;
  ext?: Record<string, number>;
};

function MetricsTimeline({
  points,
  loading,
  mode,
  expanded,
  onSelectRange,
  resetKey
}: MetricsTimelineProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const width = useContainerWidth(containerRef);
  const plotHeight = expanded ? 132 : 56;
  const leftPadding = expanded ? yAxisWidth : 0;

  const [selection, setSelection] = useState<{
    startTs: number;
    endTs: number;
    active: boolean;
  } | null>(null);

  const [hovered, setHovered] = useState<{
    x: number;
    y: number;
    point: SeriesPoint;
  } | null>(null);

  useEffect(() => {
    setSelection(null);
  }, [resetKey]);

  const innerWidth = Math.max(0, width - chartPadding * 2 - leftPadding);

  const series = useMemo<SeriesPoint[]>(() => {
    const mapped = points
      .filter((p) => Boolean(p.time))
      .map((p) => {
        const d = new Date(p.time as string);
        return {
          ts: d.getTime(),
          time: d,
          avg: mode === "cpu" ? p.avg_cpu : p.avg_memory,
          max: mode === "cpu" ? p.max_cpu : p.max_memory,
          ext: p.ext_metrics
        };
      });

    if (mode === "psi") {
      return mapped.filter(
        (p) => p.ext && Object.keys(p.ext).length > 0
      );
    }
    return mapped;
  }, [points, mode]);

  const [minTs, maxTs] = useMemo(() => {
    if (series.length === 0) return [0, 1];
    const first = series[0].ts;
    const last = series[series.length - 1].ts;
    return first === last ? [first - 30000, last + 30000] : [first, last];
  }, [series]);

  const [minY, maxY] = useMemo(() => {
    if (series.length === 0) return [0, 100];
    if (mode === "psi") {
      let hi = 0;
      for (const p of series) {
        if (!p.ext) continue;
        for (const s of PSI_SERIES) {
          const val = p.ext[s.key];
          if (typeof val === "number" && val > hi) hi = val;
        }
      }
      const ceil = hi <= 1 ? 2 : Math.min(100, hi * 1.15);
      return [0, ceil];
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of series) {
      if (p.avg < lo) lo = p.avg;
      if (p.max > hi) hi = p.max;
      if (p.avg > hi) hi = p.avg;
    }
    const span = Math.max(2, hi - lo);
    const pad = span * 0.12;
    return [Math.max(0, lo - pad), Math.min(100, hi + pad)];
  }, [series, mode]);

  const xOf = (ts: number) =>
    innerWidth <= 0 ? 0 : ((ts - minTs) / (maxTs - minTs)) * innerWidth;

  const yOf = (val: number) => {
    const span = Math.max(0.1, maxY - minY);
    return plotHeight - ((val - minY) / span) * (plotHeight - 4) - 2;
  };

  const yGridLines = useMemo(() => {
    const count = expanded ? 4 : 2;
    const lines = [];
    for (let i = 0; i <= count; i++) {
      const value = minY + ((maxY - minY) * i) / count;
      const label =
        mode === "psi" && maxY < 10
          ? `${value.toFixed(1)}%`
          : `${value.toFixed(0)}%`;
      lines.push({ y: yOf(value), label });
    }
    return lines;
  }, [minY, maxY, expanded, plotHeight, mode]);

  const ticks = useMemo(() => {
    if (series.length === 0 || innerWidth === 0) return [];
    const maxLabels = Math.max(1, Math.floor(innerWidth / minLabelPx));
    const step = Math.max(1, Math.ceil(series.length / maxLabels));
    return series.filter((_, index) => index % step === 0);
  }, [series, innerWidth]);

  const { avgLinePath, avgAreaPath, maxLinePath, psiPaths } = useMemo(() => {
    if (series.length === 0 || innerWidth <= 0) {
      return {
        avgLinePath: "",
        avgAreaPath: "",
        maxLinePath: "",
        psiPaths: [] as { key: string; color: string; d: string }[]
      };
    }

    if (mode === "psi") {
      const paths = PSI_SERIES.map((s) => {
        const coords: string[] = [];
        for (const p of series) {
          const v = p.ext?.[s.key];
          if (typeof v === "number") {
            coords.push(`${xOf(p.ts).toFixed(1)},${yOf(v).toFixed(1)}`);
          }
        }
        return {
          key: s.key,
          color: s.color,
          d: coords.length > 0 ? `M${coords.join(" L")}` : ""
        };
      }).filter((p) => Boolean(p.d));

      return {
        avgLinePath: "",
        avgAreaPath: "",
        maxLinePath: "",
        psiPaths: paths
      };
    }

    const avgCoords = series.map(
      (p) => `${xOf(p.ts).toFixed(1)},${yOf(p.avg).toFixed(1)}`
    );
    const maxCoords = series.map(
      (p) => `${xOf(p.ts).toFixed(1)},${yOf(p.max).toFixed(1)}`
    );
    const avgLine = `M${avgCoords.join(" L")}`;
    const firstX = xOf(series[0].ts).toFixed(1);
    const lastX = xOf(series[series.length - 1].ts).toFixed(1);
    const avgArea = `${avgLine} L${lastX},${plotHeight} L${firstX},${plotHeight} Z`;
    const maxLine = `M${maxCoords.join(" L")}`;
    return {
      avgLinePath: avgLine,
      avgAreaPath: avgArea,
      maxLinePath: maxLine,
      psiPaths: [] as { key: string; color: string; d: string }[]
    };
  }, [series, innerWidth, minTs, maxTs, minY, maxY, plotHeight, mode]);

  const getTsFromClientX = (clientX: number) => {
    if (!svgRef.current || innerWidth <= 0) return minTs;
    const rect = svgRef.current.getBoundingClientRect();
    const x = clientX - rect.left - chartPadding - leftPadding;
    const clamped = Math.max(0, Math.min(innerWidth, x));
    return minTs + (clamped / innerWidth) * (maxTs - minTs);
  };

  const findNearestPoint = (ts: number): SeriesPoint | null => {
    if (series.length === 0) return null;
    let lo = 0;
    let hi = series.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (series[mid].ts < ts) lo = mid + 1;
      else hi = mid;
    }
    const prev = series[Math.max(0, lo - 1)];
    const cur = series[lo];
    return Math.abs(prev.ts - ts) <= Math.abs(cur.ts - ts) ? prev : cur;
  };

  const finishSelection = () => {
    setSelection((prev) => {
      if (!prev || !prev.active) return prev;
      const start = Math.min(prev.startTs, prev.endTs);
      const end = Math.max(prev.startTs, prev.endTs);
      if (end - start > 1000) {
        onSelectRange(new Date(start), new Date(end));
      }
      return { ...prev, active: false };
    });
  };

  const spanMs = maxTs - minTs;

  const tooltipLines = useMemo(() => {
    if (!hovered) return [];
    if (mode === "psi") {
      const lines: string[] = ["Linux PSI Pressure"];
      for (const s of PSI_SERIES) {
        const val = hovered.point.ext?.[s.key];
        if (typeof val === "number") {
          lines.push(`${s.label}: ${val.toFixed(2)}%`);
        }
      }
      lines.push(formatFullDateTime(hovered.point.time));
      return lines;
    }
    return [
      `${mode === "cpu" ? "CPU" : "Memory"}: ${hovered.point.avg.toFixed(1)}% avg · ${hovered.point.max.toFixed(1)}% max`,
      formatFullDateTime(hovered.point.time)
    ];
  }, [hovered, mode]);

  return (
    <div className="timeline-chart-wrap" ref={containerRef}>
      <svg
        className="timeline-svg"
        width="100%"
        height={plotHeight + axisHeight}
        role="img"
        aria-label={`${mode} timeline`}
        ref={svgRef}
      >
        <g transform={`translate(${chartPadding + leftPadding}, 0)`}>
          {yGridLines.map((gl, i) => (
            <g key={i}>
              <line
                className="metrics-gridline"
                x1={0}
                x2={innerWidth}
                y1={gl.y}
                y2={gl.y}
              />
              {expanded ? (
                <text
                  className="metrics-y-label"
                  x={-6}
                  y={gl.y}
                  textAnchor="end"
                  dominantBaseline="middle"
                >
                  {gl.label}
                </text>
              ) : null}
            </g>
          ))}

          {mode === "psi" ? (
            psiPaths.map((p) => (
              <path
                key={p.key}
                d={p.d}
                fill="none"
                stroke={p.color}
                strokeWidth={1.8}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))
          ) : (
            <>
              {avgAreaPath ? (
                <path className="metrics-area" d={avgAreaPath} />
              ) : null}
              {maxLinePath ? (
                <path className="metrics-peak-line" d={maxLinePath} fill="none" />
              ) : null}
              {avgLinePath ? (
                <path className="metrics-line" d={avgLinePath} fill="none" />
              ) : null}
            </>
          )}

          {hovered ? (
            <>
              <line
                className="metrics-crosshair"
                x1={xOf(hovered.point.ts)}
                x2={xOf(hovered.point.ts)}
                y1={0}
                y2={plotHeight}
              />
              {mode === "psi" ? (
                PSI_SERIES.map((s) => {
                  const val = hovered.point.ext?.[s.key];
                  if (typeof val !== "number") return null;
                  return (
                    <circle
                      key={s.key}
                      cx={xOf(hovered.point.ts)}
                      cy={yOf(val)}
                      r={3}
                      fill={s.color}
                      stroke="var(--bg-surface)"
                      strokeWidth={1.2}
                    />
                  );
                })
              ) : (
                <>
                  <circle
                    cx={xOf(hovered.point.ts)}
                    cy={yOf(hovered.point.avg)}
                    r={3.5}
                    fill="var(--accent)"
                    stroke="var(--bg-surface)"
                    strokeWidth={1.5}
                  />
                  <circle
                    cx={xOf(hovered.point.ts)}
                    cy={yOf(hovered.point.max)}
                    r={2.5}
                    fill="var(--accent-peak)"
                  />
                </>
              )}
            </>
          ) : null}

          {ticks.map((point, index) => (
            <g key={`${point.ts}-${index}`}>
              <line
                className="samples-tick-mark"
                x1={xOf(point.ts)}
                x2={xOf(point.ts)}
                y1={plotHeight}
                y2={plotHeight + 5}
              />
              <text
                className="samples-tick-label"
                x={xOf(point.ts)}
                y={plotHeight + 16}
                textAnchor="middle"
                dominantBaseline="middle"
              >
                {formatAxisTime(point.time, spanMs)}
              </text>
            </g>
          ))}

          {selection ? (
            <rect
              className="samples-selection"
              x={xOf(Math.min(selection.startTs, selection.endTs))}
              y={0}
              width={Math.abs(xOf(selection.endTs) - xOf(selection.startTs))}
              height={plotHeight}
              rx={4}
              ry={4}
            />
          ) : null}

          <rect
            className="samples-overlay"
            x={0}
            y={0}
            width={innerWidth}
            height={plotHeight}
            onPointerDown={(event) => {
              if (series.length === 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              const ts = getTsFromClientX(event.clientX);
              setHovered(null);
              setSelection({ startTs: ts, endTs: ts, active: true });
            }}
            onPointerMove={(event) => {
              if (selection?.active) {
                const ts = getTsFromClientX(event.clientX);
                setSelection((prev) =>
                  prev && prev.active ? { ...prev, endTs: ts } : prev
                );
                return;
              }
              if (series.length === 0 || !svgRef.current) return;
              const ts = getTsFromClientX(event.clientX);
              const nearest = findNearestPoint(ts);
              if (!nearest) return;
              const rect = svgRef.current.getBoundingClientRect();
              setHovered({
                x: chartPadding + leftPadding + xOf(nearest.ts),
                y: Math.max(4, Math.min(plotHeight, event.clientY - rect.top)),
                point: nearest
              });
            }}
            onPointerUp={(event) => {
              if (!selection?.active) return;
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
              finishSelection();
            }}
            onPointerLeave={() => {
              setHovered(null);
            }}
          />
        </g>
      </svg>

      {hovered ? (
        <ChartTooltip
          x={hovered.x}
          y={hovered.y}
          containerWidth={width}
          lines={tooltipLines}
        />
      ) : null}

      {loading && series.length === 0 ? (
        <div className="timeline-loading">
          Loading {mode === "psi" ? "PSI pressure" : mode} timeline…
        </div>
      ) : !loading && mode === "psi" && series.length === 0 ? (
        <div className="timeline-loading">
          No Linux PSI metrics reported in this time range
        </div>
      ) : null}
    </div>
  );
}

export default MetricsTimeline;
