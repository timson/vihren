import { useEffect, useMemo, useRef, useState } from "react";
import { useContainerWidth } from "../hooks/useContainerWidth";
import { shortenSymbolName } from "../lib/flamegraph";
import {
  formatProfileUnitLabel,
  formatProfileValueCompact
} from "../lib/format";
import { formatAxisTime, formatFullDateTime } from "../lib/time";
import ChartTooltip from "./chartTooltip";
import type { FunctionTimePoint, ProfileType } from "../types";

type FunctionTimelineProps = {
  functionName: string;
  points: FunctionTimePoint[];
  loading: boolean;
  profileType: ProfileType;
  expanded: boolean;
  resetKey: number;
  onSelectRange: (start: Date, end: Date) => void;
};

const axisHeight = 24;
const chartPadding = 8;
const yAxisWidth = 42;
const minLabelPx = 76;

type SeriesItem = {
  ts: number;
  time: Date;
  samples: number;
  total: number;
  pct: number;
};

function FunctionTimeline({
  functionName,
  points,
  loading,
  profileType,
  expanded,
  resetKey,
  onSelectRange
}: FunctionTimelineProps) {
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
    point: SeriesItem;
  } | null>(null);

  useEffect(() => {
    setSelection(null);
  }, [resetKey]);

  const innerWidth = Math.max(0, width - chartPadding * 2 - leftPadding);

  const series = useMemo<SeriesItem[]>(
    () =>
      points.map((p) => {
        const d = new Date(p.time);
        return {
          ts: d.getTime(),
          time: d,
          samples: p.samples,
          total: p.total,
          pct: p.percentage
        };
      }),
    [points]
  );

  const [minTs, maxTs] = useMemo(() => {
    if (series.length === 0) return [0, 1];
    const first = series[0].ts;
    const last = series[series.length - 1].ts;
    return first === last ? [first - 30000, last + 30000] : [first, last];
  }, [series]);

  const maxY = useMemo(() => {
    const hi = series.reduce((m, p) => (p.pct > m ? p.pct : m), 0);
    if (hi <= 0) return 10;
    return Math.min(100, Math.max(2, hi * 1.15));
  }, [series]);

  const xOf = (ts: number) =>
    innerWidth <= 0 ? 0 : ((ts - minTs) / (maxTs - minTs)) * innerWidth;
  const yOf = (val: number) =>
    plotHeight - (val / Math.max(0.1, maxY)) * (plotHeight - 4) - 2;

  const yGridLines = useMemo(() => {
    const count = expanded ? 4 : 2;
    const out = [];
    for (let i = 0; i <= count; i++) {
      const val = (maxY * i) / count;
      out.push({
        y: yOf(val),
        label: maxY < 10 ? `${val.toFixed(1)}%` : `${val.toFixed(0)}%`
      });
    }
    return out;
  }, [maxY, expanded, plotHeight]);

  const ticks = useMemo(() => {
    if (series.length === 0 || innerWidth === 0) return [];
    const maxLabels = Math.max(1, Math.floor(innerWidth / minLabelPx));
    const step = Math.max(1, Math.ceil(series.length / maxLabels));
    return series.filter((_, i) => i % step === 0);
  }, [series, innerWidth]);

  const { linePath, areaPath } = useMemo(() => {
    if (series.length === 0 || innerWidth <= 0) {
      return { linePath: "", areaPath: "" };
    }
    const coords = series.map(
      (p) => `${xOf(p.ts).toFixed(1)},${yOf(p.pct).toFixed(1)}`
    );
    const lp = `M${coords.join(" L")}`;
    const firstX = xOf(series[0].ts).toFixed(1);
    const lastX = xOf(series[series.length - 1].ts).toFixed(1);
    return {
      linePath: lp,
      areaPath: `${lp} L${lastX},${plotHeight} L${firstX},${plotHeight} Z`
    };
  }, [series, innerWidth, minTs, maxTs, maxY, plotHeight]);

  const getTsFromClientX = (clientX: number) => {
    if (!svgRef.current || innerWidth <= 0) return minTs;
    const rect = svgRef.current.getBoundingClientRect();
    const x = clientX - rect.left - chartPadding - leftPadding;
    const clamped = Math.max(0, Math.min(innerWidth, x));
    return minTs + (clamped / innerWidth) * (maxTs - minTs);
  };

  const findNearest = (ts: number): SeriesItem | null => {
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

  return (
    <div className="timeline-chart-wrap" ref={containerRef}>
      <svg
        className="timeline-svg"
        width="100%"
        height={plotHeight + axisHeight}
        role="img"
        aria-label={`Timeline for ${functionName}`}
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

          {areaPath ? (
            <path d={areaPath} fill="rgba(245, 158, 11, 0.16)" />
          ) : null}
          {linePath ? (
            <path
              d={linePath}
              fill="none"
              stroke="var(--warning)"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null}

          {hovered ? (
            <>
              <line
                className="metrics-crosshair"
                x1={xOf(hovered.point.ts)}
                x2={xOf(hovered.point.ts)}
                y1={0}
                y2={plotHeight}
              />
              <circle
                cx={xOf(hovered.point.ts)}
                cy={yOf(hovered.point.pct)}
                r={3.5}
                fill="var(--warning)"
                stroke="var(--bg-surface)"
                strokeWidth={1.5}
              />
            </>
          ) : null}

          {ticks.map((pt, idx) => (
            <g key={`${pt.ts}-${idx}`}>
              <line
                className="samples-tick-mark"
                x1={xOf(pt.ts)}
                x2={xOf(pt.ts)}
                y1={plotHeight}
                y2={plotHeight + 5}
              />
              <text
                className="samples-tick-label"
                x={xOf(pt.ts)}
                y={plotHeight + 16}
                textAnchor="middle"
                dominantBaseline="middle"
              >
                {formatAxisTime(pt.time, spanMs)}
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
            onPointerDown={(e) => {
              if (series.length === 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              const ts = getTsFromClientX(e.clientX);
              setHovered(null);
              setSelection({ startTs: ts, endTs: ts, active: true });
            }}
            onPointerMove={(e) => {
              if (selection?.active) {
                const ts = getTsFromClientX(e.clientX);
                setSelection((prev) =>
                  prev && prev.active ? { ...prev, endTs: ts } : prev
                );
                return;
              }
              if (series.length === 0 || !svgRef.current) return;
              const ts = getTsFromClientX(e.clientX);
              const nearest = findNearest(ts);
              if (!nearest) return;
              const rect = svgRef.current.getBoundingClientRect();
              setHovered({
                x: chartPadding + leftPadding + xOf(nearest.ts),
                y: Math.max(4, Math.min(plotHeight, e.clientY - rect.top)),
                point: nearest
              });
            }}
            onPointerUp={(e) => {
              if (!selection?.active) return;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
              finishSelection();
            }}
            onPointerLeave={() => setHovered(null)}
          />
        </g>
      </svg>

      {hovered ? (
        <ChartTooltip
          x={hovered.x}
          y={hovered.y}
          containerWidth={width}
          lines={[
            `${shortenSymbolName(functionName)}: ${hovered.point.pct.toFixed(1)}%`,
            `${formatProfileValueCompact(hovered.point.samples, profileType)} / ${formatProfileValueCompact(hovered.point.total, profileType)} ${profileType === "cpu" ? formatProfileUnitLabel(profileType) : ""}`,
            formatFullDateTime(hovered.point.time)
          ]}
        />
      ) : null}

      {loading && series.length === 0 ? (
        <div className="timeline-loading">
          Loading timeline for {shortenSymbolName(functionName)}…
        </div>
      ) : null}
    </div>
  );
}

export default FunctionTimeline;
