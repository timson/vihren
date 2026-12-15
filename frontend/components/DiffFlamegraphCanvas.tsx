import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { Copy, RotateCcw, Search, ZoomIn } from "lucide-react";
import { useContainerWidth } from "../hooks/useContainerWidth";
import {
  getDiffFrameColor,
  type DiffFlamegraphLayout,
  type DiffLayoutFrame
} from "../lib/diff";
import { createFrameMatcher, shortenSymbolName } from "../lib/flamegraph";
import { formatProfileValueCompact } from "../lib/format";
import type { FlamegraphOrientation, ProfileType } from "../types";

type DiffFlamegraphCanvasProps = {
  layout: DiffFlamegraphLayout;
  profileType: ProfileType;
  focusFrameId: number | null;
  onFocusFrame: (id: number | null) => void;
  searchTerm: string;
  useRegex?: boolean;
  orientation: FlamegraphOrientation;
  shortNames?: boolean;
  isDark: boolean;
  onSearchFrame: (name: string) => void;
};

const ROW_HEIGHT = 22;
const ROW_GAP = 2;
const ROW_STEP = ROW_HEIGHT + ROW_GAP;
const CANVAS_PAD_Y = 4;
const MIN_VISIBLE_PX = 1.25;
const TEXT_PAD_X = 6;
const MIN_TEXT_WIDTH = 34;

function formatDelta(delta: number) {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.05) return "0.0 pp";
  return `${delta > 0 ? "+" : ""}${delta.toFixed(1)} pp`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  if (radius <= 0.5) {
    ctx.fillRect(x, y, w, h);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
}

function strokeRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  if (radius <= 0.5) {
    ctx.strokeRect(x, y, w, h);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.stroke();
}

function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  avgCharWidth: number
): string {
  if (maxWidth <= 8) return "";
  if (text.length * avgCharWidth <= maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
  }
  const ellipsis = "…";
  const target = maxWidth - ctx.measureText(ellipsis).width;
  if (target <= 4) return "";
  let lo = 1;
  let hi = Math.min(
    text.length,
    Math.ceil(target / Math.max(avgCharWidth * 0.55, 1))
  );
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width <= target) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best > 0 ? text.slice(0, best) + ellipsis : "";
}

type VisibleDiffRect = {
  frame: DiffLayoutFrame;
  x: number;
  y: number;
  w: number;
  isAncestor: boolean;
};

function DiffFlamegraphCanvas({
  layout,
  profileType,
  focusFrameId,
  onFocusFrame,
  searchTerm,
  useRegex = false,
  orientation,
  shortNames = false,
  isDark,
  onSearchFrame
}: DiffFlamegraphCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const width = useContainerWidth(wrapRef);

  const [hovered, setHovered] = useState<{
    frame: DiffLayoutFrame;
    clientX: number;
    clientY: number;
  } | null>(null);

  const [contextMenu, setContextMenu] = useState<{
    frame: DiffLayoutFrame;
    x: number;
    y: number;
  } | null>(null);

  const focusFrame = useMemo(
    () => (focusFrameId !== null ? layout.frames[focusFrameId] ?? null : null),
    [layout, focusFrameId]
  );

  const ancestorIds = useMemo(() => {
    const set = new Set<number>();
    if (focusFrameId === null) return set;
    let cur: DiffLayoutFrame | undefined = layout.frames[focusFrameId];
    while (cur && cur.parentId !== null) {
      set.add(cur.parentId);
      cur = layout.frames[cur.parentId];
    }
    return set;
  }, [layout, focusFrameId]);

  const matchedIds = useMemo(() => {
    const { matcher } = createFrameMatcher(searchTerm, useRegex);
    const ids = new Set<number>();
    if (!matcher) return ids;
    for (const f of layout.frames) {
      if (!f.isRoot && matcher(f.name)) ids.add(f.id);
    }
    return ids;
  }, [layout, searchTerm, useRegex]);

  const canvasHeight = useMemo(() => {
    const rows = layout.maxDepth + 1;
    return Math.max(220, rows * ROW_STEP + CANVAS_PAD_Y * 2);
  }, [layout.maxDepth]);

  const visibleRects = useMemo<VisibleDiffRect[]>(() => {
    if (width <= 0) return [];
    const minX = focusFrame ? focusFrame.xStart : 0;
    const span = focusFrame
      ? Math.max(focusFrame.xEnd - focusFrame.xStart, 1e-9)
      : 1;
    const focusDepth = focusFrame ? focusFrame.depth : 0;
    const maxDepth = layout.maxDepth;

    const rects: VisibleDiffRect[] = [];
    for (const frame of layout.frames) {
      const isAncestor = ancestorIds.has(frame.id);
      let x: number;
      let w: number;
      if (isAncestor) {
        x = 0;
        w = width;
      } else {
        if (frame.depth < focusDepth) continue;
        if (frame.xEnd <= minX || frame.xStart >= minX + span) continue;
        const relStart = (frame.xStart - minX) / span;
        const relEnd = (frame.xEnd - minX) / span;
        x = relStart * width;
        w = (relEnd - relStart) * width;
        if (w < MIN_VISIBLE_PX) continue;
      }
      const rowIndex =
        orientation === "icicle" ? frame.depth : maxDepth - frame.depth;
      const y = CANVAS_PAD_Y + rowIndex * ROW_STEP;
      rects.push({ frame, x, y, w, isAncestor });
    }
    return rects;
  }, [layout, focusFrame, ancestorIds, width, orientation]);

  const rectsByRow = useMemo(() => {
    const map = new Map<number, VisibleDiffRect[]>();
    for (const r of visibleRects) {
      const row = Math.round((r.y - CANVAS_PAD_Y) / ROW_STEP);
      let list = map.get(row);
      if (!list) {
        list = [];
        map.set(row, list);
      }
      list.push(r);
    }
    return map;
  }, [visibleRects]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(canvasHeight * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${canvasHeight}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, canvasHeight);

    const hasSearch = searchTerm.trim().length > 0;
    const hoveredId = hovered?.frame.id ?? null;

    ctx.font =
      "500 11.5px 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    const avgCharWidth = ctx.measureText("m").width;
    const dimColor = isDark ? "#1a2030" : "#e2e8f0";
    const matchStroke = isDark ? "#fbbf24" : "#d97706";
    const hoverStroke = isDark ? "#f8fafc" : "#0f172a";

    for (const item of visibleRects) {
      const { frame, x, y, w, isAncestor } = item;
      const drawW = Math.max(1, w - 1);
      const isMatched = hasSearch && matchedIds.has(frame.id);
      const isDimmed = hasSearch && !isMatched && !frame.isRoot;

      ctx.save();
      if (isAncestor) ctx.globalAlpha = 0.48;
      else if (isDimmed) ctx.globalAlpha = 0.5;

      ctx.fillStyle = isDimmed ? dimColor : getDiffFrameColor(frame, isDark);
      drawRoundedRect(ctx, x, y, drawW, ROW_HEIGHT, 3);

      if (isMatched) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = matchStroke;
        strokeRoundedRect(ctx, x + 0.75, y + 0.75, drawW - 1.5, ROW_HEIGHT - 1.5, 3);
      }

      if (hoveredId === frame.id) {
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = hoverStroke;
        strokeRoundedRect(ctx, x + 0.75, y + 0.75, drawW - 1.5, ROW_HEIGHT - 1.5, 3);
      }

      if (drawW >= MIN_TEXT_WIDTH) {
        const baseName =
          shortNames && !frame.isRoot && !frame.isAppLevel
            ? shortenSymbolName(frame.name)
            : frame.name;
        const deltaSuffix =
          !frame.isRoot && Math.abs(frame.deltaPct) >= 0.2
            ? ` (${frame.deltaPct > 0 ? "+" : ""}${frame.deltaPct.toFixed(1)}%)`
            : "";
        const rawLabel =
          drawW > 140 ? `${baseName}${deltaSuffix}` : baseName;
        const label = fitText(
          ctx,
          rawLabel,
          drawW - TEXT_PAD_X * 2,
          avgCharWidth
        );
        if (label) {
          ctx.fillStyle = frame.isRoot
            ? "#f8fafc"
            : isDimmed
              ? "#64748b"
              : isDark
                ? "#f8fafc"
                : "#0f172a";
          ctx.fillText(label, x + TEXT_PAD_X, y + ROW_HEIGHT / 2 + 0.5);
        }
      }

      ctx.restore();
    }

    ctx.restore();
  }, [
    width,
    canvasHeight,
    visibleRects,
    isDark,
    searchTerm,
    matchedIds,
    hovered,
    shortNames
  ]);

  const findFrameAt = useCallback(
    (clientX: number, clientY: number): DiffLayoutFrame | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const row = Math.floor((y - CANVAS_PAD_Y) / ROW_STEP);
      const rowOffset = y - CANVAS_PAD_Y - row * ROW_STEP;
      if (row < 0 || rowOffset < 0 || rowOffset > ROW_HEIGHT) return null;
      const candidates = rectsByRow.get(row);
      if (!candidates) return null;
      for (const item of candidates) {
        if (x >= item.x && x <= item.x + item.w) return item.frame;
      }
      return null;
    },
    [rectsByRow]
  );

  useEffect(() => {
    if (!contextMenu) return;
    const handleClick = () => setContextMenu(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", handleClick);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("click", handleClick);
      window.removeEventListener("keydown", handleKey);
    };
  }, [contextMenu]);

  const tooltipStyle = useMemo(() => {
    if (!hovered || contextMenu) return null;
    const margin = 14;
    const tipW = 360;
    const tipH = 165;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    let left = hovered.clientX + margin;
    let top = hovered.clientY + margin;
    if (left + tipW > vw - 12) left = Math.max(12, hovered.clientX - tipW - margin);
    if (top + tipH > vh - 12) top = Math.max(12, hovered.clientY - tipH - margin);
    return { left, top };
  }, [hovered, contextMenu]);

  const menuStyle = useMemo(() => {
    if (!contextMenu) return null;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    return {
      left: Math.min(contextMenu.x, vw - 210),
      top: Math.min(contextMenu.y, vh - 160)
    };
  }, [contextMenu]);

  return (
    <div className="flamegraph-canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="flamegraph-canvas-el"
        aria-label="Differential flamegraph visualization"
        onMouseMove={(e) => {
          if (contextMenu) return;
          const frame = findFrameAt(e.clientX, e.clientY);
          setHovered(
            frame ? { frame, clientX: e.clientX, clientY: e.clientY } : null
          );
        }}
        onMouseLeave={() => setHovered(null)}
        onClick={(e) => {
          if (contextMenu) {
            setContextMenu(null);
            return;
          }
          const frame = findFrameAt(e.clientX, e.clientY);
          if (!frame) return;
          onFocusFrame(frame.isRoot ? null : frame.id);
        }}
        onContextMenu={(e) => {
          const frame = findFrameAt(e.clientX, e.clientY);
          if (!frame || frame.isRoot) return;
          e.preventDefault();
          setHovered(null);
          setContextMenu({ frame, x: e.clientX, y: e.clientY });
        }}
      />

      {hovered && tooltipStyle ? (
        <div className="flamegraph-tooltip" style={tooltipStyle}>
          <div className="fg-tip-name">{hovered.frame.name}</div>
          <div className="fg-tip-grid">
            <span className="fg-tip-label">Baseline (A)</span>
            <span className="fg-tip-val">
              {hovered.frame.basePct.toFixed(1)}% (
              {formatProfileValueCompact(hovered.frame.baseValue, profileType)})
            </span>
            <span className="fg-tip-label">Comparison (B)</span>
            <span className="fg-tip-val">
              {hovered.frame.compPct.toFixed(1)}% (
              {formatProfileValueCompact(hovered.frame.compValue, profileType)})
            </span>
            <span className="fg-tip-label">Total Delta</span>
            <span
              className="fg-tip-val"
              style={{
                color:
                  hovered.frame.deltaPct > 0.05
                    ? "#f87171"
                    : hovered.frame.deltaPct < -0.05
                      ? "#34d399"
                      : undefined
              }}
            >
              {formatDelta(hovered.frame.deltaPct)}
            </span>
            <span className="fg-tip-label">Self Delta</span>
            <span className="fg-tip-val">
              {formatDelta(hovered.frame.selfDeltaPct)}
            </span>
          </div>
          <div className="fg-tip-footer">
            <span className={`diff-status-badge ${hovered.frame.status}`}>
              {hovered.frame.status.toUpperCase()}
            </span>
            <span>Click to zoom · Right-click for actions</span>
          </div>
        </div>
      ) : null}

      {contextMenu && menuStyle ? (
        <div
          className="flamegraph-context-menu"
          style={menuStyle}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(contextMenu.frame.name);
              setContextMenu(null);
            }}
          >
            <Copy size={14} />
            Copy frame name
          </button>
          <button
            type="button"
            onClick={() => {
              onFocusFrame(contextMenu.frame.id);
              setContextMenu(null);
            }}
          >
            <ZoomIn size={14} />
            Zoom into frame
          </button>
          <button
            type="button"
            onClick={() => {
              onSearchFrame(contextMenu.frame.name);
              setContextMenu(null);
            }}
          >
            <Search size={14} />
            Highlight occurrences
          </button>
          {focusFrameId !== null ? (
            <button
              type="button"
              onClick={() => {
                onFocusFrame(null);
                setContextMenu(null);
              }}
            >
              <RotateCcw size={14} />
              Reset zoom
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default DiffFlamegraphCanvas;
