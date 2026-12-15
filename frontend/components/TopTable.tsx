import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  EyeOff,
  GitFork,
  TrendingUp
} from "lucide-react";
import {
  createFrameMatcher,
  runtimeColors,
  shortenSymbolName,
  type TopFunctionRow
} from "../lib/flamegraph";
import { formatProfileValueCompact } from "../lib/format";
import type { ProfileType, TableGroupBy } from "../types";

type SortField = "selfValue" | "totalValue" | "name";
type SortDir = "asc" | "desc";

type TopTableProps = {
  rows: TopFunctionRow[];
  profileType?: ProfileType;
  searchTerm: string;
  useRegex?: boolean;
  shortNames?: boolean;
  groupBy?: TableGroupBy;
  onGroupByChange?: (groupBy: TableGroupBy) => void;
  onSelectFunction: (name: string) => void;
  onInspectFunction?: (name: string) => void;
  onHideFrame?: (name: string) => void;
  onPinFunction?: (name: string) => void;
};

function formatPct(value: number) {
  if (!Number.isFinite(value)) return "0.0%";
  if (value > 0 && value < 0.05) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

function TopTable({
  rows,
  profileType = "cpu",
  searchTerm,
  useRegex = false,
  shortNames = false,
  groupBy = "function",
  onGroupByChange,
  onSelectFunction,
  onInspectFunction,
  onHideFrame,
  onPinFunction
}: TopTableProps) {
  const [sortField, setSortField] = useState<SortField>("selfValue");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [visibleLimit, setVisibleLimit] = useState(150);
  const [copiedName, setCopiedName] = useState<string | null>(null);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortField(field);
      setSortDir(field === "name" ? "asc" : "desc");
    }
  };

  const term = searchTerm.trim().toLowerCase();

  const sortedRows = useMemo(() => {
    const { matcher } = createFrameMatcher(searchTerm, useRegex);
    const filtered = matcher
      ? rows.filter((row) => matcher(row.name) || matcher(row.language))
      : rows;

    return [...filtered].sort((a, b) => {
      const dir = sortDir === "asc" ? 1 : -1;
      if (sortField === "name") {
        return a.name.localeCompare(b.name) * dir;
      }
      return (a[sortField] - b[sortField]) * dir;
    });
  }, [rows, searchTerm, useRegex, sortField, sortDir]);

  const displayedRows = sortedRows.slice(0, visibleLimit);

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown size={12} />;
    return sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />;
  };

  const entityLabel =
    groupBy === "package"
      ? "Package"
      : groupBy === "runtime"
        ? "Runtime"
        : "Function";

  const showRowTools = groupBy === "function";

  return (
    <div className="top-table-wrap">
      {onGroupByChange ? (
        <div className="top-table-subheader">
          <span className="top-table-subheader-label">Group by</span>
          <div className="timeline-tabs" role="tablist" aria-label="Table grouping">
            {(
              [
                { value: "function", label: "Functions" },
                { value: "package", label: "Packages" },
                { value: "runtime", label: "Runtimes" }
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={groupBy === opt.value}
                className={`timeline-tab ${groupBy === opt.value ? "active" : ""}`}
                onClick={() => onGroupByChange(opt.value)}
                style={{ padding: "3px 9px", fontSize: 11.5 }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <table className="top-table">
        <thead>
          <tr>
            <th>
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "name" ? "active" : ""}`}
                onClick={() => toggleSort("name")}
              >
                {entityLabel} ({sortedRows.length})
                {renderSortIcon("name")}
              </button>
            </th>
            <th className="numeric">
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "selfValue" ? "active" : ""}`}
                onClick={() => toggleSort("selfValue")}
              >
                Self
                {renderSortIcon("selfValue")}
              </button>
            </th>
            <th className="numeric">
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "totalValue" ? "active" : ""}`}
                onClick={() => toggleSort("totalValue")}
              >
                Total
                {renderSortIcon("totalValue")}
              </button>
            </th>
            <th style={{ width: showRowTools ? 98 : 34 }}></th>
          </tr>
        </thead>
        <tbody>
          {displayedRows.map((row) => {
            const isExactMatch = term.length > 0 && row.name.toLowerCase() === term;
            const color = runtimeColors[row.runtimeKey];
            const displayName =
              shortNames && groupBy === "function"
                ? shortenSymbolName(row.name)
                : row.name;

            return (
              <tr
                key={row.name}
                className={isExactMatch ? "matched" : ""}
                onClick={() => onSelectFunction(row.name)}
                title={`${row.name}\nRuntime: ${row.language}\nOccurrences: ${row.occurrences}\nClick to highlight in flamegraph`}
              >
                <td>
                  <div className="top-table-fn">
                    <span
                      className="runtime-dot"
                      style={{ background: color }}
                      title={row.language}
                    />
                    <span className="top-table-fn-text">{displayName}</span>
                  </div>
                </td>
                <td className="top-table-num">
                  <div className="top-table-bar-cell">
                    <span>
                      <strong>{formatPct(row.selfPercent)}</strong>{" "}
                      <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                        ({formatProfileValueCompact(row.selfValue, profileType)})
                      </span>
                    </span>
                    <div className="top-table-bar">
                      <div
                        className="top-table-bar-fill"
                        style={{
                          width: `${Math.min(100, row.selfPercent)}%`,
                          background: color
                        }}
                      />
                    </div>
                  </div>
                </td>
                <td className="top-table-num">
                  <div className="top-table-bar-cell">
                    <span>
                      <strong>{formatPct(row.totalPercent)}</strong>{" "}
                      <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                        ({formatProfileValueCompact(row.totalValue, profileType)})
                      </span>
                    </span>
                    <div className="top-table-bar">
                      <div
                        className="top-table-bar-fill"
                        style={{
                          width: `${Math.min(100, row.totalPercent)}%`,
                          background: "var(--accent-chart)"
                        }}
                      />
                    </div>
                  </div>
                </td>
                <td>
                  <div className="top-table-row-actions">
                    {showRowTools && onInspectFunction ? (
                      <button
                        type="button"
                        className="filter-chip-remove"
                        aria-label={`Inspect ${row.name} callers and callees`}
                        title="Inspect callers & callees (Sandwich view)"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectFunction(row.name);
                        }}
                      >
                        <GitFork size={13} />
                      </button>
                    ) : null}
                    {showRowTools && onPinFunction ? (
                      <button
                        type="button"
                        className="filter-chip-remove"
                        aria-label={`Plot ${row.name} over time`}
                        title="Plot function over time on timeline"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPinFunction(row.name);
                        }}
                      >
                        <TrendingUp size={13} />
                      </button>
                    ) : null}
                    {showRowTools && onHideFrame ? (
                      <button
                        type="button"
                        className="filter-chip-remove"
                        aria-label={`Hide ${row.name}`}
                        title="Hide frame & re-normalize"
                        onClick={(e) => {
                          e.stopPropagation();
                          onHideFrame(row.name);
                        }}
                      >
                        <EyeOff size={13} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="filter-chip-remove"
                      aria-label={`Copy ${row.name}`}
                      title="Copy name"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigator.clipboard?.writeText(row.name);
                        setCopiedName(row.name);
                        setTimeout(() => setCopiedName(null), 1200);
                      }}
                    >
                      {copiedName === row.name ? (
                        <Check size={13} color="var(--success)" />
                      ) : (
                        <Copy size={13} />
                      )}
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
          {sortedRows.length === 0 ? (
            <tr>
              <td
                colSpan={4}
                style={{
                  textAlign: "center",
                  padding: "32px 12px",
                  color: "var(--text-muted)"
                }}
              >
                No matching {entityLabel.toLowerCase()}s
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {sortedRows.length > visibleLimit ? (
        <div
          style={{
            padding: "10px",
            textAlign: "center",
            borderTop: "1px solid var(--border-subtle)"
          }}
        >
          <button
            type="button"
            className="export-button"
            onClick={() => setVisibleLimit((prev) => prev + 200)}
          >
            Show more ({sortedRows.length - visibleLimit} remaining)
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default TopTable;
