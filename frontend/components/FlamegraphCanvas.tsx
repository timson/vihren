import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from "react";
import { Copy, EyeOff, GitFork, RotateCcw, Search, TrendingUp, ZoomIn } from "lucide-react";
import { useContainerWidth } from "../hooks/useContainerWidth";
import {
  getAncestorIds,
  getFrameFillColor,
  runtimeColors,
  runtimeColorsDark,
  shortenSymbolName,
  type FlamegraphLayout,
  type LayoutFrame
} from "../lib/flamegraph";
import { downloadBlob } from "../lib/export";
import {
  formatProfileValueCompact,
  formatProfileValueDetailed
} from "../lib/format";
import type {
  FlamegraphColorMode,
  FlamegraphOrientation,
  ProfileType
} from "../types";

export type FlamegraphCanvasHandle = {
  exportPng: (filename: string) => void;
};

type FlamegraphCanvasProps = {
  layout: FlamegraphLayout;
  profileType?: ProfileType;
  focusFrameId: number | null;
  onFocusFrame: (id: number | null) => void;
  searchTerm: string;
  matchedIds: Set<number>;
  orientation: FlamegraphOrientation;
  colorMode: FlamegraphColorMode;
  shortNames?: boolean;
  minHeight?: number;
  isDark: boolean;
  onSearchFrame: (frameName: string) => void;
  onInspectFrame?: (frameName: string) => void;
  onHideFrame?: (frameName: string) => void;
  onPinFrame?: (frameName: string) => void;
};

const ROW_HEIGHT = 22;
const ROW_GAP = 2;
const ROW_STEP = ROW_HEIGHT + ROW_GAP;
const CANVAS_PAD_Y = 4;
const MIN_VISIBLE_PX = 1.25;
const TEXT_PAD_X = 6;
const MIN_TEXT_WIDTH = 34;

const compactFmt = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1
});

const intFmt = new Intl.NumberFormat("en");

function formatPct(value: number) {
  if (!Number.isFinite(value)) return "0.0%";
  if (value > 0 && value < 0.05) return "<0.1%";
  return `${value.toFixed(1)}%`;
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
  const ellipsisWidth = ctx.measureText(ellipsis).width;
  const target = maxWidth - ellipsisWidth;
  if (target <= 4) return "";

  let lo = 1;
  let hi = Math.min(text.length, Math.ceil(target / Math.max(avgCharWidth * 0.55, 1)));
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

type VisibleRect = {
  frame: LayoutFrame;
  x: number;
  y: number;
  w: number;
  isAncestor: boolean;
};

const FlamegraphCanvas = forwardRef<FlamegraphCanvasHandle, FlamegraphCanvasProps>(
  function FlamegraphCanvas(
    {
      layout,
      profileType = "cpu",
      focusFrameId,
      onFocusFrame,
      searchTerm,
      matchedIds,
      orientation,
      colorMode,
      shortNames = false,
      minHeight = 220,
      isDark,
      onSearchFrame,
      onInspectFrame,
      onHideFrame,
      onPinFrame
    },
    ref
  ) {
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const width = useContainerWidth(wrapRef);

    const [hovered, setHovered] = useState<{
      frame: LayoutFrame;
      clientX: number;
      clientY: number;
    } | null>(null);

    const [contextMenu, setContextMenu] = useState<{
      frame: LayoutFrame;
      x: number;
      y: number;
    } | null>(null);

    const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const focusFrame = useMemo(
      () =>
        focusFrameId !== null ? layout.frames[focusFrameId] ?? null : null,
      [layout, focusFrameId]
    );

    const ancestorIds = useMemo(
      () => getAncestorIds(layout.frames, focusFrameId),
      [layout, focusFrameId]
    );

    const maxSelfValue = useMemo(() => {
      let max = 0;
      for (const f of layout.frames) {
        if (!f.isRoot && f.selfValue > max) max = f.selfValue;
      }
      return max || 1;
    }, [layout]);

    const canvasHeight = useMemo(() => {
      const rows = layout.maxDepth + 1;
      return Math.max(minHeight, rows * ROW_STEP + CANVAS_PAD_Y * 2);
    }, [layout.maxDepth, minHeight]);

    const visibleRects = useMemo<VisibleRect[]>(() => {
      if (width <= 0) return [];
      const minX = focusFrame ? focusFrame.xStart : 0;
      const span = focusFrame
        ? Math.max(focusFrame.xEnd - focusFrame.xStart, 1e-9)
        : 1;
      const focusDepth = focusFrame ? focusFrame.depth : 0;
      const maxDepth = layout.maxDepth;

      const rects: VisibleRect[] = [];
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

    // Index visible rects by row for O(log N) hover/click hit-testing
    const rectsByRow = useMemo(() => {
      const map = new Map<number, VisibleRect[]>();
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

    const drawToContext = useCallback(
      (
        ctx: CanvasRenderingContext2D,
        drawWidth: number,
        drawHeight: number,
        fillBg: boolean
      ) => {
        if (fillBg) {
          ctx.fillStyle = isDark ? "#111622" : "#ffffff";
          ctx.fillRect(0, 0, drawWidth, drawHeight);
        } else {
          ctx.clearRect(0, 0, drawWidth, drawHeight);
        }

        const hasSearch = searchTerm.trim().length > 0;
        const hoveredId = hovered?.frame.id ?? null;

        ctx.font =
          "500 11.5px 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textBaseline = "middle";
        const avgCharWidth = ctx.measureText("m").width;

        const dimColor = isDark ? "#1c2436" : "#e2e8f0";
        const matchStroke = isDark ? "#fbbf24" : "#d97706";
        const hoverStroke = isDark ? "#f8fafc" : "#0f172a";

        for (const item of visibleRects) {
          const { frame, x, y, w, isAncestor } = item;
          const drawW = Math.max(1, w - 1);
          const isMatched = hasSearch && matchedIds.has(frame.id);
          const isDimmedBySearch = hasSearch && !isMatched && !frame.isRoot;

          let fill: string;
          if (isDimmedBySearch) {
            fill = dimColor;
          } else {
            fill = getFrameFillColor(frame, colorMode, isDark, maxSelfValue);
          }

          ctx.save();
          if (isAncestor) {
            ctx.globalAlpha = 0.48;
          } else if (isDimmedBySearch) {
            ctx.globalAlpha = isDark ? 0.55 : 0.72;
          }

          ctx.fillStyle = fill;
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

          // Label text
          if (drawW >= MIN_TEXT_WIDTH) {
            const rawLabel =
              shortNames && !frame.isRoot && !frame.isAppLevel
                ? shortenSymbolName(frame.name)
                : frame.name;
            const label = fitText(
              ctx,
              rawLabel,
              drawW - TEXT_PAD_X * 2,
              avgCharWidth
            );
            if (label) {
              if (frame.isRoot) {
                ctx.fillStyle = "#f8fafc";
              } else if (isDimmedBySearch) {
                ctx.fillStyle = isDark ? "#64748b" : "#64748b";
              } else {
                ctx.fillStyle = isDark ? "#f8fafc" : "#0f172a";
              }
              ctx.fillText(label, x + TEXT_PAD_X, y + ROW_HEIGHT / 2 + 0.5);
            }
          }

          ctx.restore();
        }
      },
      [
        visibleRects,
        isDark,
        searchTerm,
        matchedIds,
        hovered,
        colorMode,
        maxSelfValue,
        shortNames
      ]
    );

    // Draw on canvas whenever layout/theme/hover/zoom/search changes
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
      drawToContext(ctx, width, canvasHeight, false);
      ctx.restore();
    }, [width, canvasHeight, drawToContext]);

    // Expose crisp PNG export using offscreen HiDPI canvas
    useImperativeHandle(
      ref,
      () => ({
        exportPng: (filename: string) => {
          const exportWidth = Math.max(width, 960);
          const scale = 2;
          const offscreen = document.createElement("canvas");
          offscreen.width = exportWidth * scale;
          offscreen.height = canvasHeight * scale;
          const ctx = offscreen.getContext("2d");
          if (!ctx) return;
          ctx.scale(scale, scale);
          drawToContext(ctx, exportWidth, canvasHeight, true);
          offscreen.toBlob((blob) => {
            if (blob) downloadBlob(blob, filename);
          }, "image/png");
        }
      }),
      [width, canvasHeight, drawToContext]
    );

    const findFrameAt = useCallback(
      (clientX: number, clientY: number): LayoutFrame | null => {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        const row = Math.floor((y - CANVAS_PAD_Y) / ROW_STEP);
        const rowOffset = y - CANVAS_PAD_Y - row * ROW_STEP;
        if (row < 0 || rowOffset < 0 || rowOffset > ROW_HEIGHT) {
          return null;
        }
        const candidates = rectsByRow.get(row);
        if (!candidates) return null;
        for (const item of candidates) {
          if (x >= item.x && x <= item.x + item.w) {
            return item.frame;
          }
        }
        return null;
      },
      [rectsByRow]
    );

    // Close context menu on outside click / Escape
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

    // Calculate viewport-clamped tooltip position
    const tooltipStyle = useMemo(() => {
      if (!hovered || contextMenu) return null;
      const margin = 14;
      const tipW = 360;
      const tipH = 140;
      const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
      const vh = typeof window !== "undefined" ? window.innerHeight : 800;

      let left = hovered.clientX + margin;
      let top = hovered.clientY + margin;
      if (left + tipW > vw - 12) {
        left = Math.max(12, hovered.clientX - tipW - margin);
      }
      if (top + tipH > vh - 12) {
        top = Math.max(12, hovered.clientY - tipH - margin);
      }
      return { left, top };
    }, [hovered, contextMenu]);

    const menuStyle = useMemo(() => {
      if (!contextMenu) return null;
      const menuW = 200;
      const menuH = 150;
      const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
      const vh = typeof window !== "undefined" ? window.innerHeight : 800;
      return {
        left: Math.min(contextMenu.x, vw - menuW - 12),
        top: Math.min(contextMenu.y, vh - menuH - 12)
      };
    }, [contextMenu]);

    const focusTotal = focusFrame ? focusFrame.value : layout.totalValue;
    const activePalette = isDark ? runtimeColorsDark : runtimeColors;

    return (
      <div className="flamegraph-canvas-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="flamegraph-canvas-el"
          aria-label="CPU flamegraph visualization"
          onMouseMove={(e) => {
            if (contextMenu) return;
            const frame = findFrameAt(e.clientX, e.clientY);
            if (!frame) {
              setHovered(null);
            } else {
              setHovered({ frame, clientX: e.clientX, clientY: e.clientY });
            }
          }}
          onMouseLeave={() => setHovered(null)}
          onClick={(e) => {
            if (contextMenu) {
              setContextMenu(null);
              return;
            }
            const frame = findFrameAt(e.clientX, e.clientY);
            if (!frame) return;
            if (frame.isRoot) {
              onFocusFrame(null);
            } else {
              onFocusFrame(frame.id);
            }
          }}
          onDoubleClick={(e) => {
            const frame = findFrameAt(e.clientX, e.clientY);
            if (!frame) onFocusFrame(null);
          }}
          onContextMenu={(e) => {
            const frame = findFrameAt(e.clientX, e.clientY);
            if (!frame || frame.isRoot) return;
            e.preventDefault();
            setHovered(null);
            setContextMenu({ frame, x: e.clientX, y: e.clientY });
          }}
          onTouchStart={(e) => {
            const touch = e.touches[0];
            if (!touch) return;
            const frame = findFrameAt(touch.clientX, touch.clientY);
            if (!frame || frame.isRoot) return;
            const x = touch.clientX;
            const y = touch.clientY;
            longPressTimerRef.current = setTimeout(() => {
              setHovered(null);
              setContextMenu({ frame, x, y });
            }, 450);
          }}
          onTouchEnd={() => {
            if (longPressTimerRef.current) {
              clearTimeout(longPressTimerRef.current);
              longPressTimerRef.current = null;
            }
          }}
          onTouchMove={() => {
            if (longPressTimerRef.current) {
              clearTimeout(longPressTimerRef.current);
              longPressTimerRef.current = null;
            }
          }}
        />

        {hovered && tooltipStyle ? (
          <div className="flamegraph-tooltip" style={tooltipStyle}>
            <div className="fg-tip-name">{hovered.frame.name}</div>
            <div className="fg-tip-grid">
              <span className="fg-tip-label">
                {profileType === "offcpu"
                  ? "Total off-CPU"
                  : profileType === "allocation"
                    ? "Total allocated"
                    : "Total"}
              </span>
              <span className="fg-tip-val">
                {formatProfileValueDetailed(hovered.frame.value, profileType)} (
                {formatPct((hovered.frame.value / layout.totalValue) * 100)})
              </span>
              {focusFrame && hovered.frame.id !== focusFrame.id ? (
                <>
                  <span className="fg-tip-label">In zoomed view</span>
                  <span className="fg-tip-val">
                    {formatPct((hovered.frame.value / focusTotal) * 100)}
                  </span>
                </>
              ) : null}
              <span className="fg-tip-label">Self</span>
              <span className="fg-tip-val">
                {formatProfileValueCompact(hovered.frame.selfValue, profileType)} (
                {formatPct((hovered.frame.selfValue / layout.totalValue) * 100)})
              </span>
            </div>
            <div className="fg-tip-footer">
              <span className="fg-tip-runtime">
                <span
                  className="runtime-dot"
                  style={{
                    background: hovered.frame.isRoot
                      ? "#64748b"
                      : activePalette[hovered.frame.runtimeKey]
                  }}
                />
                {hovered.frame.isRoot ? "Root" : hovered.frame.language}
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
              Highlight all occurrences
            </button>
            {onInspectFrame ? (
              <button
                type="button"
                onClick={() => {
                  onInspectFrame(contextMenu.frame.name);
                  setContextMenu(null);
                }}
              >
                <GitFork size={14} />
                Inspect Callers &amp; Callees
              </button>
            ) : null}
            {onPinFrame ? (
              <button
                type="button"
                onClick={() => {
                  onPinFrame(contextMenu.frame.name);
                  setContextMenu(null);
                }}
              >
                <TrendingUp size={14} />
                Plot over time (Timeline)
              </button>
            ) : null}
            {onHideFrame ? (
              <button
                type="button"
                onClick={() => {
                  onHideFrame(contextMenu.frame.name);
                  setContextMenu(null);
                }}
              >
                <EyeOff size={14} />
                Hide frame (re-normalize)
              </button>
            ) : null}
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
);

export default FlamegraphCanvas;
