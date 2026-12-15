# Vihren
<img src="frontend/assets/vihren.png" alt="Vihren" width="128">

**Vihren** is a lightweight continuous profiling backend, modern UI, and MCP server for [Intel gProfiler](https://github.com/intel/gprofiler), designed for simple, self-contained deployments in homelabs and Kubernetes clusters.

> [!NOTE]
> **Vihren** is the highest peak in the Pirin Mountains of Bulgaria.

## Motivation
[Intel gProfiler](https://github.com/intel/gprofiler) is a great continuous profiling agent and is easy to run in local environments or Kubernetes. However, its backend, Intel Performance Studio, requires additional infrastructure such as a database, S3, SQS, and other services.

Vihren is a lightweight backend for Intel gProfiler designed for simpler deployments. It is based on [Intel Performance Studio](https://github.com/intel/gprofiler-performance-studio), but replaces external dependencies with a local queue and embedded `chdb`, making it easy to run in homelabs, local environments, and small Kubernetes setups.

## Features

- **Embedded ClickHouse** — no external database to manage; data is stored locally via [chdb](https://github.com/chdb-io/chdb-go) with automatic schema migration
- **CPU & eBPF Off-CPU Profiling** — first-class `cpu`, `offcpu` (microsecond durations with `UInt64` sample totals), and `allocation` profile types with automatic runtime/language detection (Go, Python 3.12+ perf trampolines, Rust demangling, C++, Java, Node.js, .NET, Kernel)
- **Host Metrics & Linux PSI** — CPU, memory, and Linux Pressure Stall Information (`psi.cpu.some`, `psi.io.some/full`, `psi.memory.some/full`) timelines alongside profiling samples
- **Modern Profiling UI** — Light/Dark/System themes, high-performance HTML5 Canvas flamegraph (Icicle/Flame, Left-Heavy sort, Regex search, Hide/Prune frames with re-normalization, floating bottom runtime legend, collapsible panels & maximize mode), Top Table (Functions / Packages / Runtimes), Sandwich View (Callers & Callees), Differential / Compare Mode, Function Over Time timelines, Services Overview fleet dashboard, and ClickHouse Storage Status
- **Built-in MCP Server (`/mcp`)** — stateless Streamable HTTP [Model Context Protocol](https://modelcontextprotocol.io) server exposing 11 read-only profiling/metrics tools, 2 live resources, and 3 diagnostic prompts for AI-assisted root-cause analysis
- **Multi-resolution Aggregation** — raw, 1-minute, hourly, and daily rollups with automatic 7-day TTL retention
- **Docker & Helm Ready** — single container deployment with bundled Helm charts for both Vihren and gProfiler

## UI Screenshots

### Flamegraph & Timeline Explorer
![Vihren Flamegraph UI](vihren_ui.png)

### Differential / Compare Mode
![Vihren Differential Flamegraph](docs/vihren_compare.png)

### Services Fleet Overview
![Vihren Services Overview](docs/vihren_services.png)

## Quick Start

```sh
docker run -p 8080:8080 ghcr.io/timson/vihren
```

Open [http://localhost:8080/ui](http://localhost:8080/ui) in your browser.

Point a [gProfiler](https://github.com/intel/gprofiler) agent at the server:

```sh
docker run --name granulate-gprofiler -d --restart=on-failure:10 --pid=host --userns=host \
  --privileged intel/gprofiler:latest -cu --token="1234" --service-name=<server_name> \
  --server-host=http://<ip:port> --glogger-server=http://<ip:port> --no-verify
```

## Helm

Install Vihren into a Kubernetes cluster using the bundled Helm chart:

```sh
helm install vihren ./charts/vihren -n vihren --create-namespace
```

This uses the cluster's default storage class with a 5Gi volume. To customize, override values:

```sh
helm install vihren ./charts/vihren -n vihren --create-namespace \
  --set storage.size=10Gi
```

See [`charts/vihren/values.yaml`](charts/vihren/values.yaml) for all available options.

Deploy [gProfiler](https://github.com/intel/gprofiler) as a DaemonSet to send CPU profiles to Vihren:

```sh
helm install gprofiler ./charts/gprofiler -n vihren \
  --set gprofiler.token="1234" \
  --set gprofiler.serviceHost=http://vihren.vihren.svc:8080 \
  --set gprofiler.serviceName="my-service"
```

To also run an eBPF off-CPU profiling DaemonSet (with optional extra agent flags):

```sh
helm install gprofiler-offcpu ./charts/gprofiler -n vihren \
  --set gprofiler.mode=offcpu \
  --set gprofiler.token="1234" \
  --set gprofiler.serviceHost=http://vihren.vihren.svc:8080 \
  --set gprofiler.serviceName="my-service"
```

See [`charts/gprofiler/values.yaml`](charts/gprofiler/values.yaml) for all available options (`mode`, `offcpuMinBlockUs`, `offcpuMaxBlockUs`, `offcpuState`, `extraArguments`).

## MCP Server (AI Profiling Assistant)

Vihren exposes a built-in stateless Streamable HTTP MCP endpoint at `/mcp` backed directly by embedded ClickHouse.

Add it to any MCP-compatible client (Claude Code, Cursor, Antigravity, etc.):

```json
{
  "mcpServers": {
    "vihren": {
      "url": "http://localhost:8080/mcp"
    }
  }
}
```

### Exposed Capabilities
- **Tools (read-only)**:
  - `get_services_overview` — fleet health across services (nodes, CPU/memory avg & max, CPU samples, off-CPU µs, profile types, PSI peaks)
  - `get_profile_summary` — service KPIs and available `profile_types`
  - `list_filter_values` — discover `hostname`, `container`, `workload`, `instance_type`, and `profile_type` values
  - `get_top_functions` — top CPU / off-CPU / allocation hotspots (`self` or `total`), regex/runtime filters, and `hide_frames` re-normalization
  - `get_flamegraph_hot_paths` — hottest full `root -> ... -> leaf` call stacks with optional `focus_function`
  - `get_function_sandwich` — callers & callees breakdown for a function
  - `compare_profiles` — normalized differential profiling between two time windows and/or filters (regressions, improvements, new/removed functions)
  - `get_function_timeline` — track a function's `%` share and volume over time
  - `get_metrics_timeline` — CPU, memory, and Linux PSI pressure time series + peaks
  - `get_sample_volume_timeline` — profiling sample / off-CPU volume over time
  - `get_storage_status` — embedded ClickHouse (`flamedb`) storage, compression ratios, and retention bounds
- **Resources**: `vihren://services`, `vihren://storage/status`
- **Prompts**: `investigate_cpu_spike`, `investigate_offcpu_blocking`, `compare_windows`

## Configuration

All settings are configured via environment variables with the `VIHREN_` prefix.

| Variable | Default | Description |
|---|---|---|
| `VIHREN_SERVER_PORT` | `8080` | HTTP server port |
| `VIHREN_DB_FILENAME` | `flamedb` | chdb session directory (data storage path) |
| `VIHREN_DB_WRITE_BATCH_SIZE` | `100000` | Batch size for ClickHouse bulk inserts |
| `VIHREN_INDEXER_WORKERS` | `2` | Number of indexer worker goroutines |

> **Note:** All profiling data has a TTL of 7 days. Older data is automatically removed by ClickHouse.

### API Endpoints

- `GET /api/v1/services/overview` — fleet-wide service health, profile types, and PSI peaks
- `GET /api/v1/flamegraph` — flamegraph JSON, collapsed stacks, or SVG (`profile_type=cpu|offcpu|allocation`)
- `GET /api/v1/query` — metadata lookups, sample volume, available `profile_type`, and `function_timeline`
- `GET /api/v1/metrics/graph` — CPU, memory, and Linux PSI `ext_metrics` time series
- `GET /api/v1/summary` — summary KPIs for a service
- `GET /api/v1/flamedb/status` — ClickHouse table row counts, disk usage, compression ratio, and retention range:

```sh
curl -s http://localhost:8080/api/v1/flamedb/status | jq
```

## License

Apache License 2.0 — see [LICENSE](LICENSE).

This project includes code from Intel's [gprofiler-performance-studio](https://github.com/intel/gprofiler-performance-studio). See [NOTICE](NOTICE) for details.
