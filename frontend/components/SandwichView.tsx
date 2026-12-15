import { useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  Check,
  Copy,
  EyeOff,
  Search,
  TrendingUp
} from "lucide-react";
import FlamegraphCanvas from "./FlamegraphCanvas";
import {
  buildFlamegraphLayout,
  runtimeColors,
  runtimeColorsDark,
  shortenSymbolName,
  type SandwichData
} from "../lib/flamegraph";
import {
  formatProfileValueCompact,
  formatProfileValueDetailed
} from "../lib/format";
import type {
  FlamegraphColorMode,
  FlamegraphSortOrder,
  ProfileType
} from "../types";

type SandwichViewProps = {
  data: SandwichData | null;
  profileType: ProfileType;
  colorMode: FlamegraphColorMode;
  sortOrder: FlamegraphSortOrder;
  shortNames: boolean;
  isDark: boolean;
  canGoBack: boolean;
  onGoBack: () => void;
  onSelectFunction: (name: string) => void;
  onHighlightInFlamegraph: (name: string) => void;
  onHideFrame: (name: string) => void;
  onPinFunction?: (name: string) => void;
};

function formatPct(value: number) {
  if (!Number.isFinite(value)) return "0.0%";
  if (value > 0 && value < 0.05) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

function SandwichView({
  data,
  profileType,
  colorMode,
  sortOrder,
  shortNames,
  isDark,
  canGoBack,
  onGoBack,
  onSelectFunction,
  onHighlightInFlamegraph,
  onHideFrame,
  onPinFunction
}: SandwichViewProps) {
  const [copied, setCopied] = useState(false);
  const [callersFocusId, setCallersFocusId] = useState<number | null>(null);
  const [calleesFocusId, setCalleesFocusId] = useState<number | null>(null);

  const callersLayout = useMemo(() => {
    setCallersFocusId(null);
    return data ? buildFlamegraphLayout(data.callersRoot, sortOrder) : null;
  }, [data, sortOrder]);

  const calleesLayout = useMemo(() => {
    setCalleesFocusId(null);
    return data ? buildFlamegraphLayout(data.calleesRoot, sortOrder) : null;
  }, [data, sortOrder]);

  const emptyMatched = useMemo(() => new Set<number>(), []);

  if (!data) {
    return (
      <div className="empty-state">
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>
          Select a function to inspect Callers &amp; Callees
        </div>
        <div style={{ fontSize: 12.5 }}>
          Right-click any frame in the Flamegraph or click the inspect icon in
          Top Table to open its Sandwich view.
        </div>
      </div>
    );
  }

  const palette = isDark ? runtimeColorsDark : runtimeColors;
  const dotColor = palette[data.runtimeKey];

  return (
    <div className="sandwich-wrap">
      <div className="sandwich-header">
        <div className="sandwich-title-block">
          <div className="sandwich-title-row">
            {canGoBack ? (
              <button
                type="button"
                className="icon-btn square"
                style={{ height: 28, width: 28 }}
                onClick={onGoBack}
                title="Back to previous inspected function"
                aria-label="Back to previous function"
              >
                <ArrowLeft size={14} />
              </button>
            ) : null}
            <span className="runtime-dot" style={{ background: dotColor }} />
            <span className="sandwich-fn-name mono" title={data.name}>
              {data.name}
            </span>
            <button
              type="button"
              className="filter-chip-remove"
              aria-label="Copy inspected function name"
              title="Copy full function name"
              onClick={() => {
                navigator.clipboard?.writeText(data.name);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              {copied ? (
                <Check size={13} color="var(--success)" />
              ) : (
                <Copy size={13} />
              )}
            </button>
          </div>

          <div className="sandwich-stats-row">
            <span className="sandwich-stat-pill">
              <span className="sandwich-stat-k">Total</span>
              <strong>{formatPct(data.totalPercent)}</strong>
              <span className="sandwich-stat-k">
                ({formatProfileValueDetailed(data.totalValue, profileType)})
              </span>
            </span>
            <span className="sandwich-stat-pill">
              <span className="sandwich-stat-k">Self</span>
              <strong>{formatPct(data.selfPercent)}</strong>
              <span className="sandwich-stat-k">
                ({formatProfileValueCompact(data.selfValue, profileType)})
              </span>
            </span>
            <span className="sandwich-stat-pill">
              <span className="sandwich-stat-k">Occurrences</span>
              <strong>{data.occurrences}</strong>
            </span>
            <span className="sandwich-stat-pill">
              <span className="sandwich-stat-k">Depth</span>
              <strong>
                {data.minDepth === data.maxDepth
                  ? data.minDepth
                  : `${data.minDepth}–${data.maxDepth}`}
              </strong>
            </span>
            <span className="sandwich-stat-pill">
              <span className="sandwich-stat-k">Runtime</span>
              <strong>{data.language}</strong>
            </span>
          </div>
        </div>

        <div className="sandwich-actions">
          {onPinFunction ? (
            <button
              type="button"
              className="export-button"
              onClick={() => onPinFunction(data.name)}
              title="Plot this function's share over time on the timeline"
            >
              <TrendingUp size={13} />
              Plot over time
            </button>
          ) : null}
          <button
            type="button"
            className="export-button"
            onClick={() => onHighlightInFlamegraph(data.name)}
            title="Switch to Flamegraph and highlight all occurrences"
          >
            <Search size={13} />
            Show in Flamegraph
          </button>
          <button
            type="button"
            className="export-button"
            onClick={() => onHideFrame(data.name)}
            title="Prune this frame and re-normalize percentages"
          >
            <EyeOff size={13} />
            Hide frame
          </button>
        </div>
      </div>

      <div className="sandwich-grid">
        <div className="sandwich-section">
          <div className="sandwich-section-header">
            <span className="sandwich-section-title">
              <ArrowUpRight size={14} />
              Callers ({data.directCallers.length} direct)
            </span>
            <span className="sandwich-section-hint">
              Click a caller to pivot
            </span>
          </div>

          {data.directCallers.length === 0 ? (
            <div className="sandwich-empty">Top-level entry point (no callers)</div>
          ) : (
            <>
              {callersLayout ? (
                <div className="sandwich-canvas-box">
                  <FlamegraphCanvas
                    layout={callersLayout}
                    profileType={profileType}
                    focusFrameId={callersFocusId}
                    onFocusFrame={setCallersFocusId}
                    searchTerm=""
                    matchedIds={emptyMatched}
                    orientation="flame"
                    colorMode={colorMode}
                    shortNames={shortNames}
                    minHeight={88}
                    isDark={isDark}
                    onSearchFrame={onHighlightInFlamegraph}
                    onInspectFrame={onSelectFunction}
                    onHideFrame={onHideFrame}
                  />
                </div>
              ) : null}

              <div className="sandwich-rel-list">
                {data.directCallers.slice(0, 12).map((rel) => (
                  <button
                    key={rel.name}
                    type="button"
                    className="sandwich-rel-row"
                    onClick={() => onSelectFunction(rel.name)}
                    title={`${rel.name}\nClick to inspect callers/callees of this function`}
                  >
                    <span className="sandwich-rel-name mono">
                      <span
                        className="runtime-dot"
                        style={{ background: palette[rel.runtimeKey] }}
                      />
                      <span className="top-table-fn-text">
                        {shortNames ? shortenSymbolName(rel.name) : rel.name}
                      </span>
                    </span>
                    <span className="sandwich-rel-metrics tabular-nums">
                      <strong>{formatPct(rel.percentOfFunction)}</strong>
                      <span style={{ color: "var(--text-muted)" }}>
                        ({formatProfileValueCompact(rel.value, profileType)})
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="sandwich-section">
          <div className="sandwich-section-header">
            <span className="sandwich-section-title">
              <ArrowDownRight size={14} />
              Callees ({data.directCallees.length} direct)
            </span>
            <span className="sandwich-section-hint">
              Click a callee to pivot
            </span>
          </div>

          {data.directCallees.length === 0 ? (
            <div className="sandwich-empty">Leaf function (100% self time)</div>
          ) : (
            <>
              {calleesLayout ? (
                <div className="sandwich-canvas-box">
                  <FlamegraphCanvas
                    layout={calleesLayout}
                    profileType={profileType}
                    focusFrameId={calleesFocusId}
                    onFocusFrame={setCalleesFocusId}
                    searchTerm=""
                    matchedIds={emptyMatched}
                    orientation="icicle"
                    colorMode={colorMode}
                    shortNames={shortNames}
                    minHeight={88}
                    isDark={isDark}
                    onSearchFrame={onHighlightInFlamegraph}
                    onInspectFrame={onSelectFunction}
                    onHideFrame={onHideFrame}
                  />
                </div>
              ) : null}

              <div className="sandwich-rel-list">
                {data.directCallees.slice(0, 12).map((rel) => (
                  <button
                    key={rel.name}
                    type="button"
                    className="sandwich-rel-row"
                    onClick={() => onSelectFunction(rel.name)}
                    title={`${rel.name}\nClick to inspect callers/callees of this function`}
                  >
                    <span className="sandwich-rel-name mono">
                      <span
                        className="runtime-dot"
                        style={{ background: palette[rel.runtimeKey] }}
                      />
                      <span className="top-table-fn-text">
                        {shortNames ? shortenSymbolName(rel.name) : rel.name}
                      </span>
                    </span>
                    <span className="sandwich-rel-metrics tabular-nums">
                      <strong>{formatPct(rel.percentOfFunction)}</strong>
                      <span style={{ color: "var(--text-muted)" }}>
                        ({formatProfileValueCompact(rel.value, profileType)})
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default SandwichView;
