import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  createFrameMatcher,
  runtimeColors,
  shortenSymbolName
} from "../lib/flamegraph";
import { formatProfileValueCompact } from "../lib/format";
import type { DiffFunctionRow } from "../lib/diff";
import type { ProfileType } from "../types";

type DiffFilter = "all" | "regressions" | "improvements" | "new_removed";
type DiffSortField =
  | "selfDeltaPct"
  | "totalDeltaPct"
  | "compSelfPct"
  | "baseSelfPct"
  | "name";

type DiffTableProps = {
  rows: DiffFunctionRow[];
  profileType: ProfileType;
  searchTerm: string;
  useRegex?: boolean;
  shortNames?: boolean;
  onSelectFunction: (name: string) => void;
};

function formatDelta(val: number) {
  if (!Number.isFinite(val) || Math.abs(val) < 0.05) return "0.0 pp";
  return `${val > 0 ? "+" : ""}${val.toFixed(1)} pp`;
}

function DiffTable({
  rows,
  profileType,
  searchTerm,
  useRegex = false,
  shortNames = false,
  onSelectFunction
}: DiffTableProps) {
  const [filter, setFilter] = useState<DiffFilter>("all");
  const [sortField, setSortField] = useState<DiffSortField>("selfDeltaPct");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState(150);

  const toggleSort = (field: DiffSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortField(field);
      setSortDir(field === "name" ? "asc" : "desc");
    }
  };

  const counts = useMemo(() => {
    let regressions = 0;
    let improvements = 0;
    let newRemoved = 0;
    for (const r of rows) {
      if (r.status === "regression" || r.status === "new") regressions++;
      if (r.status === "improvement" || r.status === "removed") improvements++;
      if (r.status === "new" || r.status === "removed") newRemoved++;
    }
    return { all: rows.length, regressions, improvements, newRemoved };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const { matcher } = createFrameMatcher(searchTerm, useRegex);
    const list = rows.filter((r) => {
      if (matcher && !matcher(r.name) && !matcher(r.language)) return false;
      if (filter === "regressions") {
        return r.status === "regression" || r.status === "new";
      }
      if (filter === "improvements") {
        return r.status === "improvement" || r.status === "removed";
      }
      if (filter === "new_removed") {
        return r.status === "new" || r.status === "removed";
      }
      return true;
    });

    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortField === "name") return a.name.localeCompare(b.name) * dir;
      return (a[sortField] - b[sortField]) * dir;
    });
  }, [rows, searchTerm, useRegex, filter, sortField, sortDir]);

  const renderSortIcon = (field: DiffSortField) => {
    if (sortField !== field) return <ArrowUpDown size={12} />;
    return sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />;
  };

  return (
    <div className="top-table-wrap">
      <div className="top-table-subheader">
        <span className="top-table-subheader-label">Filter</span>
        <div className="timeline-tabs" role="tablist" aria-label="Diff filter">
          {(
            [
              { id: "all", label: `All (${counts.all})` },
              { id: "regressions", label: `Regressions (${counts.regressions})` },
              { id: "improvements", label: `Improvements (${counts.improvements})` },
              { id: "new_removed", label: `New / Removed (${counts.newRemoved})` }
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              className={`timeline-tab ${filter === tab.id ? "active" : ""}`}
              style={{ padding: "3px 9px", fontSize: 11.5 }}
              onClick={() => setFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <table className="top-table">
        <thead>
          <tr>
            <th>
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "name" ? "active" : ""}`}
                onClick={() => toggleSort("name")}
              >
                Function ({filteredRows.length})
                {renderSortIcon("name")}
              </button>
            </th>
            <th>Status</th>
            <th className="numeric">
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "baseSelfPct" ? "active" : ""}`}
                onClick={() => toggleSort("baseSelfPct")}
              >
                Base Self
                {renderSortIcon("baseSelfPct")}
              </button>
            </th>
            <th className="numeric">
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "compSelfPct" ? "active" : ""}`}
                onClick={() => toggleSort("compSelfPct")}
              >
                Comp Self
                {renderSortIcon("compSelfPct")}
              </button>
            </th>
            <th className="numeric">
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "selfDeltaPct" ? "active" : ""}`}
                onClick={() => toggleSort("selfDeltaPct")}
              >
                Δ Self
                {renderSortIcon("selfDeltaPct")}
              </button>
            </th>
            <th className="numeric">
              <button
                type="button"
                className={`top-table-sort-btn ${sortField === "totalDeltaPct" ? "active" : ""}`}
                onClick={() => toggleSort("totalDeltaPct")}
              >
                Δ Total
                {renderSortIcon("totalDeltaPct")}
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {filteredRows.slice(0, limit).map((row) => (
            <tr
              key={row.name}
              onClick={() => onSelectFunction(row.name)}
              title={`${row.name}\nClick to highlight in Diff Flamegraph`}
            >
              <td>
                <div className="top-table-fn">
                  <span
                    className="runtime-dot"
                    style={{ background: runtimeColors[row.runtimeKey] }}
                  />
                  <span className="top-table-fn-text">
                    {shortNames ? shortenSymbolName(row.name) : row.name}
                  </span>
                </div>
              </td>
              <td>
                <span className={`diff-status-badge ${row.status}`}>
                  {row.status}
                </span>
              </td>
              <td className="top-table-num">
                {row.baseSelfPct.toFixed(1)}%{" "}
                <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                  ({formatProfileValueCompact(row.baseSelf, profileType)})
                </span>
              </td>
              <td className="top-table-num">
                {row.compSelfPct.toFixed(1)}%{" "}
                <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                  ({formatProfileValueCompact(row.compSelf, profileType)})
                </span>
              </td>
              <td className="top-table-num">
                <span
                  className={`diff-delta-pill ${
                    row.selfDeltaPct > 0.05
                      ? "pos"
                      : row.selfDeltaPct < -0.05
                        ? "neg"
                        : "flat"
                  }`}
                >
                  {formatDelta(row.selfDeltaPct)}
                </span>
              </td>
              <td className="top-table-num">
                <span
                  className={`diff-delta-pill ${
                    row.totalDeltaPct > 0.05
                      ? "pos"
                      : row.totalDeltaPct < -0.05
                        ? "neg"
                        : "flat"
                  }`}
                >
                  {formatDelta(row.totalDeltaPct)}
                </span>
              </td>
            </tr>
          ))}
          {filteredRows.length === 0 ? (
            <tr>
              <td
                colSpan={6}
                style={{
                  textAlign: "center",
                  padding: "32px 12px",
                  color: "var(--text-muted)"
                }}
              >
                No matching functions
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {filteredRows.length > limit ? (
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
            onClick={() => setLimit((prev) => prev + 200)}
          >
            Show more ({filteredRows.length - limit} remaining)
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default DiffTable;
