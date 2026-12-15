import { useCallback, useEffect, useState } from "react";
import { Loader, Text } from "@mantine/core";
import {
  Database,
  HardDrive,
  Layers,
  RefreshCw,
  TableProperties
} from "lucide-react";
import { fetchDBStatus } from "../lib/api";
import { formatFullDateTime } from "../lib/time";
import type { DBStatus } from "../types";

const intFmt = new Intl.NumberFormat("en");

function formatTimestamp(ts?: string) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return formatFullDateTime(d);
}

function StorageStatusView() {
  const [status, setStatus] = useState<DBStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    try {
      const data = await fetchDBStatus(controller.signal);
      setStatus(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to fetch storage status"
      );
    } finally {
      setLoading(false);
    }
    return () => controller.abort();
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const totalUncompressed = (status?.tables ?? []).reduce(
    (sum, t) => sum + (t.data_uncompressed_bytes ?? 0),
    0
  );
  const overallRatio =
    status && status.total_bytes > 0 && totalUncompressed > 0
      ? totalUncompressed / status.total_bytes
      : null;

  return (
    <div className="storage-page">
      <div className="storage-header">
        <div>
          <Text size="lg" fw={700}>
            Storage &amp; ClickHouse Status
          </Text>
          <Text size="xs" c="dimmed">
            Embedded FlameDB table metrics, compression ratios, and retention
            bounds
          </Text>
        </div>

        <button
          type="button"
          className="icon-btn"
          onClick={load}
          disabled={loading}
        >
          <RefreshCw size={14} className={loading ? "spin" : ""} />
          Refresh
        </button>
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
            <HardDrive size={14} />
            Disk Usage
          </div>
          <div className="stat-primary">
            {loading ? "—" : status?.total_bytes_human || "0 B"}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">
            <TableProperties size={14} />
            Total Rows
          </div>
          <div className="stat-primary">
            {loading ? "—" : intFmt.format(status?.total_rows ?? 0)}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">
            <Layers size={14} />
            Tables
          </div>
          <div className="stat-primary">
            {loading ? "—" : String(status?.tables?.length ?? 0)}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">
            <Database size={14} />
            Compression Ratio
          </div>
          <div className="stat-primary">
            {loading
              ? "—"
              : overallRatio
                ? `${overallRatio.toFixed(1)}x`
                : "—"}
          </div>
        </div>
      </div>

      <div className="storage-card">
        {loading && !status ? (
          <div className="empty-state">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              Querying ClickHouse storage status…
            </Text>
          </div>
        ) : !status || status.tables.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              <Database size={22} />
            </div>
            <Text size="sm" fw={600}>
              No table statistics available
            </Text>
          </div>
        ) : (
          <div className="top-table-wrap">
            <table className="top-table">
              <thead>
                <tr>
                  <th>Table</th>
                  <th className="numeric">Rows</th>
                  <th className="numeric">On Disk</th>
                  <th className="numeric">Uncompressed</th>
                  <th className="numeric">Ratio</th>
                  <th>Oldest Record</th>
                  <th>Latest Record</th>
                </tr>
              </thead>
              <tbody>
                {status.tables.map((t) => (
                  <tr key={t.name} style={{ cursor: "default" }}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {t.name}
                    </td>
                    <td className="top-table-num">{intFmt.format(t.rows)}</td>
                    <td className="top-table-num">{t.bytes_on_disk_human}</td>
                    <td className="top-table-num">
                      {t.data_uncompressed_human}
                    </td>
                    <td className="top-table-num">
                      {t.compression_ratio > 0
                        ? `${t.compression_ratio.toFixed(1)}x`
                        : "—"}
                    </td>
                    <td style={{ color: "var(--text-muted)", fontSize: 12 }}>
                      {formatTimestamp(t.min_timestamp)}
                    </td>
                    <td style={{ color: "var(--text-muted)", fontSize: 12 }}>
                      {formatTimestamp(t.max_timestamp)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default StorageStatusView;
