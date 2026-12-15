import { useEffect, useMemo, useRef, useState } from "react";
import { useContainerWidth } from "../hooks/useContainerWidth";
import {
  formatProfileUnitLabel,
  formatProfileValueDetailed
} from "../lib/format";
import { formatAxisTime, formatFullDateTime } from "../lib/time";
import ChartTooltip from "./chartTooltip";
import type { ProfileType } from "../types";

export type SampleBin = {
  startTs: number;
  endTs: number;
  centerTs: number;
  value: number;
};

type SamplesTimelineProps = {
  bins: SampleBin[];
  loading: boolean;
  expanded: boolean;
  profileType?: ProfileType;
  onSelectRange: (start: Date, end: Date) => void;
  resetKey: number;
};

const axisHeight = 24;
const minLabelPx = 76;
const chartPadding = 8;
const barMaxWidth = 8;
const barMinWidth = 2;

const intFmt = new Intl.NumberFormat("en");

function SamplesTimeline({
  bins,
  loading,
  expanded,
  profileType = "cpu",
  onSelectRange,
  resetKey
}: SamplesTimelineProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const width = useContainerWidth(containerRef);
  const plotHeight = expanded ? 120 : 52;

  const [selection, setSelection] = useState<{
    startIndex: number;
    endIndex: number;
    active: boolean;
  } | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number } | null>(
    null
  );

  useEffect(() => {
    setSelection(null);
  }, [resetKey]);

  const innerWidth = Math.max(0, width - chartPadding * 2);

  const maxValue = useMemo(
    () => bins.reduce((max, bin) => (bin.value > max ? bin.value : max), 0),
    [bins]
  );

  const spanMs = useMemo(() => {
    if (bins.length < 2) return 0;
    return bins[bins.length - 1].centerTs - bins[0].centerTs;
  }, [bins]);

  const binWidth = bins.length > 0 ? innerWidth / bins.length : 0;

  const barWidth = useMemo(() => {
    if (bins.length === 0) return barMinWidth;
    return Math.max(barMinWidth, Math.min(barMaxWidth, binWidth * 0.68));
  }, [bins.length, binWidth]);

  const tickIndices = useMemo(() => {
    if (bins.length === 0 || innerWidth === 0) return [];
    const maxLabels = Math.max(1, Math.floor(innerWidth / minLabelPx));
    const step = Math.max(1, Math.ceil(bins.length / maxLabels));
    const result: number[] = [];
    for (let i = 0; i < bins.length; i += step) {
      result.push(i);
    }
    return result;
  }, [bins.length, innerWidth]);

  const getIndexFromClientX = (clientX: number) => {
    if (!svgRef.current || bins.length === 0 || binWidth <= 0) return 0;
    const rect = svgRef.current.getBoundingClientRect();
    const x = clientX - rect.left - chartPadding;
    const raw = Math.floor(x / binWidth);
    return Math.max(0, Math.min(bins.length - 1, raw));
  };

  const finishSelection = () => {
    setSelection((prev) => {
      if (!prev || !prev.active || bins.length === 0) return prev;
      const minIndex = Math.min(prev.startIndex, prev.endIndex);
      const maxIndex = Math.max(prev.startIndex, prev.endIndex);
      const startTs = bins[minIndex]?.startTs ?? bins[minIndex]?.centerTs;
      const endTs = bins[maxIndex]?.endTs ?? bins[maxIndex]?.centerTs;
      if (startTs && endTs) {
        onSelectRange(new Date(startTs), new Date(endTs));
      }
      return { ...prev, active: false };
    });
  };

  const selectionBounds = useMemo(() => {
    if (!selection) return null;
    return {
      minIndex: Math.min(selection.startIndex, selection.endIndex),
      maxIndex: Math.max(selection.startIndex, selection.endIndex)
    };
  }, [selection]);

  return (
    <div className="timeline-chart-wrap" ref={containerRef}>
      <svg
        className="timeline-svg"
        width="100%"
        height={plotHeight + axisHeight}
        role="img"
        aria-label="Samples timeline"
        ref={svgRef}
      >
        <g transform={`translate(${chartPadding}, 0)`}>
          {tickIndices.map((index) => {
            const center = (index + 0.5) * binWidth;
            return (
              <line
                key={`grid-${index}`}
                className="samples-gridline"
                x1={center}
                x2={center}
                y1={0}
                y2={plotHeight}
              />
            );
          })}

          {bins.map((bin, index) => {
            const ratio = maxValue > 0 ? bin.value / maxValue : 0;
            const barHeight = Math.max(2, ratio * (plotHeight - 4));
            const center = (index + 0.5) * binWidth;
            return (
              <rect
                key={`${bin.centerTs}-${index}`}
                className={`sample-bar ${hoverIndex === index ? "hovered" : ""}`}
                x={center - barWidth / 2}
                y={plotHeight - barHeight}
                width={barWidth}
                height={barHeight}
                rx={2}
                ry={2}
              />
            );
          })}

          {selectionBounds ? (
            <rect
              className="samples-selection"
              x={selectionBounds.minIndex * binWidth}
              y={0}
              width={
                (selectionBounds.maxIndex - selectionBounds.minIndex + 1) *
                binWidth
              }
              height={plotHeight}
              rx={4}
              ry={4}
            />
          ) : null}

          {tickIndices.map((index) => {
            const center = (index + 0.5) * binWidth;
            const bin = bins[index];
            const label = bin
              ? formatAxisTime(new Date(bin.centerTs), spanMs)
              : "";
            return (
              <g key={`tick-${index}`} transform={`translate(${center}, 0)`}>
                <line
                  className="samples-tick-mark"
                  x1={0}
                  x2={0}
                  y1={plotHeight}
                  y2={plotHeight + 5}
                />
                <text
                  className="samples-tick-label"
                  x={0}
                  y={plotHeight + 16}
                  textAnchor="middle"
                  dominantBaseline="middle"
                >
                  {label}
                </text>
              </g>
            );
          })}

          <rect
            className="samples-overlay"
            x={0}
            y={0}
            width={innerWidth}
            height={plotHeight}
            onPointerDown={(event) => {
              if (bins.length === 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              const idx = getIndexFromClientX(event.clientX);
              setHoverIndex(null);
              setHoverPoint(null);
              setSelection({ startIndex: idx, endIndex: idx, active: true });
            }}
            onPointerMove={(event) => {
              if (selection?.active) {
                const idx = getIndexFromClientX(event.clientX);
                setSelection((prev) =>
                  prev && prev.active && prev.endIndex !== idx
                    ? { ...prev, endIndex: idx }
                    : prev
                );
                return;
              }
              if (bins.length === 0 || !svgRef.current) return;
              const idx = getIndexFromClientX(event.clientX);
              const rect = svgRef.current.getBoundingClientRect();
              setHoverIndex(idx);
              setHoverPoint({
                x: event.clientX - rect.left,
                y: Math.max(4, event.clientY - rect.top)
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
              setHoverIndex(null);
              setHoverPoint(null);
            }}
          />
        </g>
      </svg>

      {hoverIndex !== null && hoverPoint && bins[hoverIndex] ? (
        <ChartTooltip
          x={hoverPoint.x}
          y={hoverPoint.y}
          containerWidth={width}
          lines={[
            `${formatProfileValueDetailed(bins[hoverIndex].value, profileType)} ${formatProfileUnitLabel(profileType)}`,
            formatFullDateTime(new Date(bins[hoverIndex].centerTs))
          ]}
        />
      ) : null}

      {loading && bins.length === 0 ? (
        <div className="timeline-loading">Loading samples timeline…</div>
      ) : null}
    </div>
  );
}

export default SamplesTimeline;
