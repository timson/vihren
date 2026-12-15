import type { LegendItem, RuntimeKey } from "../types";

export type RuntimeLegendProps = {
  items: LegendItem[];
  enabled: RuntimeKey[];
  onToggle: (key: RuntimeKey) => void;
  distribution?: Record<RuntimeKey, number>;
  totalSamples?: number;
  onResetAll?: () => void;
};

function RuntimeLegend({
  items,
  enabled,
  onToggle,
  distribution,
  totalSamples,
  onResetAll
}: RuntimeLegendProps) {
  const isFiltered = enabled.length < items.length;

  return (
    <div className="legend-group" role="group" aria-label="Filter by runtime">
      {items.map((item) => {
        const isActive = enabled.includes(item.key);
        const count = distribution?.[item.key] ?? 0;
        const pct =
          distribution && totalSamples && totalSamples > 0
            ? (count / totalSamples) * 100
            : null;
        return (
          <button
            key={item.key}
            type="button"
            className={`legend-item ${isActive ? "active" : "inactive"}`}
            onClick={() => onToggle(item.key)}
            aria-pressed={isActive}
            title={
              pct !== null
                ? `${item.label}: ${pct.toFixed(1)}% of samples (click to isolate/toggle)`
                : `Toggle ${item.label}`
            }
          >
            <span
              className="legend-dot"
              style={{ background: item.color }}
            ></span>
            <span>{item.label}</span>
            {pct !== null && pct >= 0.1 ? (
              <span className="legend-pct">{pct.toFixed(0)}%</span>
            ) : null}
          </button>
        );
      })}
      {isFiltered && onResetAll ? (
        <button
          type="button"
          className="search-reset"
          onClick={onResetAll}
          title="Show all runtimes"
        >
          Show all
        </button>
      ) : null}
    </div>
  );
}

export default RuntimeLegend;
