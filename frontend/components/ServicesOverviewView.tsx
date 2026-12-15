import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader, Text, TextInput } from "@mantine/core";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Clock,
  Cpu,
  Flame,
  GitCompareArrows,
  Layers,
  RefreshCw,
  Search,
  Server
} from "lucide-react";
import { fetchServicesOverview } from "../lib/api";
import {
  formatDurationUs,
  formatProfileValueCompact,
  getProfileTypeLabel
} from "../lib/format";
import {
  formatDateTimeLocal,
  formatFullDateTime,
  parseRangeToMs
} from "../lib/time";
import type { ProfileType, ServiceOverview } from "../types";

type ServicesOverviewViewProps = {
  onOpenService: (service: string, profileType: ProfileType) => void;
  onCompareService: (service: string, profileType: ProfileType) => void;
};

type SortField = "service" | "avg_cpu" | "avg_memory" | "cpu_samples" | "nodes";

const FLEET_RANGES = [
  { label: "1h", value: "1h" },
  { label: "3h", value: "3h" },
  { label: "12h", value: "12h" },
  { label: "1d", value: "1d" },
  { label: "7d", value: "7d" }
];

function ServicesOverviewView({
  onOpenService,
  onCompareService
}: ServicesOverviewViewProps) {
  const [range, setRange] = useState("1h");
  const [rows, setRows] = useState<ServiceOverview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("cpu_samples");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const load = useCallback(async () => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    try {
      const now = new Date();
      const start = formatDateTimeLocal(
        new Date(now.getTime() - parseRangeToMs(range))
      );
      const end = formatDateTimeLocal(now);
      const data = await fetchServicesOverview(start, end, controller.signal);
      setRows(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(
        err instanceof Error ? err.message : "Failed to load services overview"
      );
    } finally {
      setLoading(false);
    }
    return () => controller.abort();
  }, [range]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortField(field);
      setSortDir(field === "service" ? "asc" : "desc");
    }
  };

  const totals = useMemo(() => {
    let nodes = 0;
    let cpuSamples = 0;
    let offcpuUs = 0;
    for (const r of rows) {
      nodes += r.nodes;
      cpuSamples += r.cpu_samples;
      offcpuUs += r.offcpu_us;
    }
    return { count: rows.length, nodes, cpuSamples, offcpuUs };
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? rows.filter((r) => r.service.toLowerCase().includes(q))
      : rows;
    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortField === "service") return a.service.localeCompare(b.service) * dir;
      return (a[sortField] - b[sortField]) * dir;
    });
  }, [rows, search, sortField, sortDir]);

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown size={12} />;
    return sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />;
  };

  return (
    <div className="storage-page">
      <div className="storage-header">
        <div>
          <Text size="lg" fw={700}>
            Services Overview
          </Text>
          <Text size="xs" c="dimmed">
            Fleet-wide profiling health, CPU &amp; memory utilization, off-CPU
            activity, and Linux PSI pressure
          </Text>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <TextInput
            placeholder="Filter services…"
            leftSection={<Search size={14} />}
            size="xs"
            w={200}
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
          />
          <div className="timeline-tabs" role="tablist" aria-label="Overview window">
            {FLEET_RANGES.map((r) => (
              <button
                key={r.value}
                type="button"
                role="tab"
                aria-selected={range === r.value}
                className={`timeline-tab ${range === r.value ? "active" : ""}`}
                onClick={() => setRange(r.value)}
                style={{ padding: "4px 9px" }}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="icon-btn"
            style={{ height: 32 }}
            onClick={load}
            disabled={loading}
          >
            <RefreshCw size={14} className={loading ? "spin" : ""} />
            Refresh
          </button>
        </div>
      </div>

      {error ? (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="export-button" onClick={load}>
            Retry
          </button>
        </div>
      ) : null}

      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-label">
            <Layers size={14} />
            Reporting Services
          </div>
          <div className="stat-primary">{loading ? "—" : totals.count}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">
            <Server size={14} />
            Service-Host Pairs
          </div>
          <div className="stat-primary">{loading ? "—" : totals.nodes}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">
            <Activity size={14} />
            CPU Samples ({range})
          </div>
          <div className="stat-primary">
            {loading ? "—" : formatProfileValueCompact(totals.cpuSamples, "cpu")}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">
            <Clock size={14} />
            Off-CPU Time ({range})
          </div>
          <div className="stat-primary">
            {loading ? "—" : formatDurationUs(totals.offcpuUs)}
          </div>
        </div>
      </div>

      <div className="storage-card">
        {loading && rows.length === 0 ? (
          <div className="empty-state">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              Loading fleet services…
            </Text>
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              <Layers size={22} />
            </div>
            <Text size="sm" fw={600}>
              No reporting services found
            </Text>
            <Text size="xs" c="dimmed">
              Try expanding the time window or check gProfiler agents.
            </Text>
          </div>
        ) : (
          <div className="top-table-wrap">
            <table className="top-table">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      className={`top-table-sort-btn ${sortField === "service" ? "active" : ""}`}
                      onClick={() => toggleSort("service")}
                    >
                      Service ({filtered.length})
                      {renderSortIcon("service")}
                    </button>
                  </th>
                  <th>Profiles</th>
                  <th className="numeric">
                    <button
                      type="button"
                      className={`top-table-sort-btn ${sortField === "nodes" ? "active" : ""}`}
                      onClick={() => toggleSort("nodes")}
                    >
                      Nodes
                      {renderSortIcon("nodes")}
                    </button>
                  </th>
                  <th className="numeric">
                    <button
                      type="button"
                      className={`top-table-sort-btn ${sortField === "avg_cpu" ? "active" : ""}`}
                      onClick={() => toggleSort("avg_cpu")}
                    >
                      CPU (avg / max)
                      {renderSortIcon("avg_cpu")}
                    </button>
                  </th>
                  <th className="numeric">
                    <button
                      type="button"
                      className={`top-table-sort-btn ${sortField === "avg_memory" ? "active" : ""}`}
                      onClick={() => toggleSort("avg_memory")}
                    >
                      Memory (avg / max)
                      {renderSortIcon("avg_memory")}
                    </button>
                  </th>
                  <th className="numeric">PSI Peak</th>
                  <th className="numeric">
                    <button
                      type="button"
                      className={`top-table-sort-btn ${sortField === "cpu_samples" ? "active" : ""}`}
                      onClick={() => toggleSort("cpu_samples")}
                    >
                      Volume
                      {renderSortIcon("cpu_samples")}
                    </button>
                  </th>
                  <th style={{ width: 150, textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const defaultPt: ProfileType =
                    row.profile_types[0] || "cpu";
                  const peakPsi = Math.max(
                    row.max_psi_cpu ?? 0,
                    row.max_psi_io ?? 0,
                    row.max_psi_memory ?? 0
                  );
                  const lastSeenDate = row.last_seen
                    ? new Date(row.last_seen)
                    : null;

                  return (
                    <tr
                      key={row.service}
                      onClick={() => onOpenService(row.service, defaultPt)}
                    >
                      <td>
                        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                          <span style={{ fontWeight: 600 }}>{row.service}</span>
                          {lastSeenDate && !Number.isNaN(lastSeenDate.getTime()) ? (
                            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                              Last seen {formatFullDateTime(lastSeenDate)}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {row.profile_types.map((pt) => (
                            <button
                              key={pt}
                              type="button"
                              className="export-button"
                              style={{ padding: "2px 8px", fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenService(row.service, pt);
                              }}
                              title={`Open ${row.service} in ${getProfileTypeLabel(pt)} profiler`}
                            >
                              {pt === "offcpu" ? (
                                <Clock size={11} />
                              ) : (
                                <Cpu size={11} />
                              )}
                              {getProfileTypeLabel(pt)}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td className="top-table-num">{row.nodes}</td>
                      <td className="top-table-num">
                        <div className="top-table-bar-cell">
                          <span>
                            <strong>{row.avg_cpu.toFixed(1)}%</strong>{" "}
                            <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                              / {row.max_cpu.toFixed(1)}%
                            </span>
                          </span>
                          <div className="top-table-bar">
                            <div
                              className="top-table-bar-fill"
                              style={{
                                width: `${Math.min(100, row.avg_cpu)}%`,
                                background: "var(--accent-chart)"
                              }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="top-table-num">
                        <div className="top-table-bar-cell">
                          <span>
                            <strong>{row.avg_memory.toFixed(1)}%</strong>{" "}
                            <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                              / {row.max_memory.toFixed(1)}%
                            </span>
                          </span>
                          <div className="top-table-bar">
                            <div
                              className="top-table-bar-fill"
                              style={{
                                width: `${Math.min(100, row.avg_memory)}%`,
                                background: "var(--success)"
                              }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="top-table-num">
                        {peakPsi > 0 ? (
                          <span
                            className={`diff-delta-pill ${
                              peakPsi >= 10
                                ? "pos"
                                : peakPsi >= 2
                                  ? "flat"
                                  : "neg"
                            }`}
                            title={`CPU some: ${(row.max_psi_cpu ?? 0).toFixed(2)}% · I/O some: ${(row.max_psi_io ?? 0).toFixed(2)}% · Mem some: ${(row.max_psi_memory ?? 0).toFixed(2)}%`}
                          >
                            {peakPsi.toFixed(1)}%
                          </span>
                        ) : (
                          <span style={{ color: "var(--text-muted)" }}>—</span>
                        )}
                      </td>
                      <td className="top-table-num">
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                          <span>
                            {formatProfileValueCompact(row.cpu_samples, "cpu")}{" "}
                            <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                              samples
                            </span>
                          </span>
                          {row.offcpu_us > 0 ? (
                            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                              {formatDurationUs(row.offcpu_us)} off-CPU
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <button
                            type="button"
                            className="export-button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenService(row.service, defaultPt);
                            }}
                          >
                            <Flame size={12} />
                            Explore
                          </button>
                          <button
                            type="button"
                            className="export-button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onCompareService(row.service, defaultPt);
                            }}
                            title="Open Diff / Compare for this service"
                          >
                            <GitCompareArrows size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default ServicesOverviewView;
