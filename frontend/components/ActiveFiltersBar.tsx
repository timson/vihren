import { EyeOff, X } from "lucide-react";
import { allRuntimeKeys, legendItems, shortenSymbolName } from "../lib/flamegraph";
import type { RuntimeKey } from "../types";

type ActiveFiltersBarProps = {
  selectedFilters: string[];
  onRemoveFilter: (value: string) => void;
  onClearAllFilters: () => void;
  selectedRootFrame: string;
  onClearRootFrame: () => void;
  enabledRuntimes: RuntimeKey[];
  onResetRuntimes: () => void;
  hiddenFrames?: string[];
  onRestoreHiddenFrame?: (name: string) => void;
  onClearHiddenFrames?: () => void;
};

const keyLabels: Record<string, string> = {
  namespace: "Namespace",
  hostname: "Host",
  container: "Container",
  workload: "Workload",
  instance_type: "Instance"
};

function ActiveFiltersBar({
  selectedFilters,
  onRemoveFilter,
  onClearAllFilters,
  selectedRootFrame,
  onClearRootFrame,
  enabledRuntimes,
  onResetRuntimes,
  hiddenFrames = [],
  onRestoreHiddenFrame,
  onClearHiddenFrames
}: ActiveFiltersBarProps) {
  const hasRuntimeFilter = enabledRuntimes.length < allRuntimeKeys.length;
  const hasAny =
    selectedFilters.length > 0 ||
    Boolean(selectedRootFrame) ||
    hasRuntimeFilter ||
    hiddenFrames.length > 0;

  if (!hasAny) {
    return null;
  }

  const runtimeLabel = enabledRuntimes
    .map((k) => legendItems.find((i) => i.key === k)?.label ?? k)
    .join(", ");

  return (
    <div className="active-filters-bar" role="region" aria-label="Active filters">
      {selectedFilters.map((filter) => {
        const sep = filter.indexOf(":");
        const key = sep > 0 ? filter.slice(0, sep) : "Filter";
        const val = sep > 0 ? filter.slice(sep + 1) : filter;
        return (
          <span key={filter} className="filter-chip">
            <span className="filter-chip-key">{keyLabels[key] ?? key}:</span>
            <span className="mono" style={{ fontSize: 11.5 }}>
              {val}
            </span>
            <button
              type="button"
              className="filter-chip-remove"
              aria-label={`Remove filter ${filter}`}
              onClick={() => onRemoveFilter(filter)}
            >
              <X size={12} />
            </button>
          </span>
        );
      })}

      {selectedRootFrame ? (
        <span className="filter-chip">
          <span className="filter-chip-key">App:</span>
          <span className="mono" style={{ fontSize: 11.5 }}>
            {selectedRootFrame}
          </span>
          <button
            type="button"
            className="filter-chip-remove"
            aria-label="Clear app filter"
            onClick={onClearRootFrame}
          >
            <X size={12} />
          </button>
        </span>
      ) : null}

      {hasRuntimeFilter ? (
        <span className="filter-chip">
          <span className="filter-chip-key">Runtimes:</span>
          <span>{runtimeLabel}</span>
          <button
            type="button"
            className="filter-chip-remove"
            aria-label="Show all runtimes"
            onClick={onResetRuntimes}
          >
            <X size={12} />
          </button>
        </span>
      ) : null}

      {hiddenFrames.map((frameName) => (
        <span
          key={`hidden:${frameName}`}
          className="filter-chip filter-chip-hidden"
          title={`Pruned from flamegraph & re-normalized: ${frameName}`}
        >
          <EyeOff size={11} aria-hidden="true" />
          <span className="filter-chip-key">Hidden:</span>
          <span className="mono" style={{ fontSize: 11.5 }}>
            {shortenSymbolName(frameName)}
          </span>
          {onRestoreHiddenFrame ? (
            <button
              type="button"
              className="filter-chip-remove"
              aria-label={`Restore hidden frame ${frameName}`}
              onClick={() => onRestoreHiddenFrame(frameName)}
            >
              <X size={12} />
            </button>
          ) : null}
        </span>
      ))}

      <button
        type="button"
        className="search-reset"
        onClick={() => {
          onClearAllFilters();
          onClearRootFrame();
          onResetRuntimes();
          onClearHiddenFrames?.();
        }}
      >
        Clear all
      </button>
    </div>
  );
}

export default ActiveFiltersBar;
