//
// Copyright (C) 2026 Tim Sleptsov
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//    http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//

package db_test

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"runtime"
	"sort"
	"testing"
	"time"

	"vihren/internal/config"
	"vihren/internal/db"
	"vihren/internal/indexer"
	"vihren/internal/model/request"

	_ "github.com/chdb-io/chdb-go/chdb/driver"
)

const collapsedFile1 = `#{"metadata":{"hostname":"host-1","cloud_info":{"instance_type":"m5.large"},"run_arguments":{"service_name":"web-api","profile_api_version":"v2"}},"application_metadata_enabled":false}
app-container;main;handleRequest;processData 10
app-container;main;handleRequest;parseJSON 5
app-container;main;serveHTTP 3
`

const collapsedFile2 = `#{"metadata":{"hostname":"host-2","cloud_info":{"instance_type":"c5.xlarge"},"run_arguments":{"service_name":"web-api","profile_api_version":"v2"}},"application_metadata_enabled":false}
worker;main;handleRequest;processData 8
worker;main;handleRequest;sendResponse 4
`

const collapsedFile3 = `#{"metadata":{"hostname":"host-3","cloud_info":{"instance_type":"m5.large"},"run_arguments":{"service_name":"batch-job","profile_api_version":"v2"}},"application_metadata_enabled":false}
runner;main;runBatch;compute 20
`

// dbSink implements indexer.BlockSink by calling db.InsertStacks directly.
type dbSink struct {
	client *db.ChDBClient
}

func (s *dbSink) WriteProfileBlock(ctx context.Context, b db.ProfileBlock) error {
	if len(b.Stacks) > 0 {
		if err := s.client.InsertStacks(ctx, b.Stacks); err != nil {
			return err
		}
	}
	if b.Metrics != nil {
		if err := s.client.InsertMetrics(ctx, []db.MetricRecord{*b.Metrics}); err != nil {
			return err
		}
	}
	return nil
}

func schemaPath() string {
	_, thisFile, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(thisFile), "..", "..", "sql", "create_ch_schema.sql")
}

// ingestCollapsed runs the full ProfilesWriter pipeline: parse → aggregate → DB insert.
func ingestCollapsed(t *testing.T, client *db.ChDBClient, collapsed string, service string, ts time.Time) {
	t.Helper()
	writer := indexer.NewProfilesWriterWithSink(&dbSink{client: client}, nil)
	task := indexer.Task{
		Service:   service,
		Timestamp: ts,
	}
	if err := writer.ProcessStackFrameFileCtx(context.Background(), task, []byte(collapsed)); err != nil {
		t.Fatalf("ProcessStackFrameFileCtx: %v", err)
	}
}

func TestIntegration(t *testing.T) {
	ctx := context.Background()
	ts := time.Now().UTC().Truncate(time.Hour)

	// Step 1: Seed a legacy schema (pre-ProfileType, UInt32 NumSamples, no ExtMetrics)
	// in the session directory before opening via NewChDBClientWithSchema, so we verify
	// non-destructive in-place migration AND full query functionality on the migrated DB.
	dbFile := filepath.Join(t.TempDir(), "testdb")
	seedLegacyDB(t, dbFile, ts)

	cfg := config.ChDBConfig{
		Filename:       dbFile,
		WriteBatchSize: 1,
		FlushEvery:     time.Second,
	}
	client, err := db.NewChDBClientWithSchema(cfg, schemaPath())
	if err != nil {
		t.Fatalf("NewChDBClientWithSchema (migration): %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })

	ingestCollapsed(t, client, collapsedFile1, "web-api", ts)
	ingestCollapsed(t, client, collapsedFile2, "web-api", ts)
	ingestCollapsed(t, client, collapsedFile3, "batch-job", ts)

	const cpuOrdersFile = `#{"profiling_mode":"cpu","metadata":{"hostname":"host-1","cloud_info":{"instance_type":"m5.large"},"run_arguments":{"service_name":"orders","profile_api_version":"v2"}},"metrics":{"cpu_avg":22.5,"mem_avg":48.0},"ext_metrics":{"psi.cpu.some":0.42,"psi.io.some":1.15,"psi.io.full":0.30,"psi.memory.some":0.0,"psi.memory.full":0.0},"application_metadata_enabled":false}
orders-app;main;handleOrder 120
`
	// Exceeds math.MaxUint32 (4,294,967,295) to verify UInt64/Int64 non-overflow!
	const offcpuOrdersFile = `#{"profiling_mode":"offcpu","sampling_event":"off-cpu","metadata":{"hostname":"host-1","cloud_info":{"instance_type":"m5.large"},"offcpu_unit":"microseconds","run_arguments":{"service_name":"orders","profile_api_version":"v2"}},"metrics":{"cpu_avg":22.5,"mem_avg":48.0},"application_metadata_enabled":false}
orders-app;main;handleOrder;futex_wait_[k] 5000000000
`
	const offcpuLegacySvcFile = `#{"profiling_mode":"offcpu","metadata":{"hostname":"host-1","run_arguments":{"service_name":"legacy-svc","profile_api_version":"v2"}},"application_metadata_enabled":false}
app;main;sleep 4500000000
`

	ingestCollapsed(t, client, cpuOrdersFile, "orders", ts)
	ingestCollapsed(t, client, offcpuOrdersFile, "orders", ts)
	ingestCollapsed(t, client, offcpuLegacySvcFile, "legacy-svc", ts)

	// Force materialized view merges to verify SummingMergeTree never merges cpu + offcpu.
	for _, tbl := range []string{"samples", "samples_1min", "samples_1hour_all", "samples_1hour", "samples_1day_all", "samples_1day"} {
		if err := client.Exec(ctx, fmt.Sprintf("OPTIMIZE TABLE flamedb.%s FINAL", tbl)); err != nil {
			t.Fatalf("optimize %s: %v", tbl, err)
		}
	}

	timeRange := request.TimeRangeQuery{
		StartTime: ts.Add(-time.Hour),
		EndTime:   ts.Add(2 * time.Hour),
	}

	t.Run("RawQuery", func(t *testing.T) {
		params := request.FlameGraphQuery{
			TimeRangeQuery: timeRange,
			Service:        "web-api",
			StacksNum:      10000,
			Resolution:     "raw",
		}
		graph, err := client.GetTopFrames(ctx, params, "")
		if err != nil {
			t.Fatalf("GetTopFrames: %v", err)
		}
		var rootSamples int64
		for _, f := range graph.Frames {
			if f.IsRoot {
				rootSamples += f.Samples
			}
		}
		if rootSamples != 30 {
			t.Errorf("root samples = %d, want 30", rootSamples)
		}
	})

	t.Run("ServiceDiscovery", func(t *testing.T) {
		params := request.ServicesQuery{TimeRangeQuery: timeRange}
		services, err := client.FetchServices(ctx, params)
		if err != nil {
			t.Fatalf("FetchServices: %v", err)
		}
		sort.Strings(services)
		want := []string{"batch-job", "legacy-svc", "orders", "web-api"}
		if fmt.Sprintf("%v", services) != fmt.Sprintf("%v", want) {
			t.Errorf("services = %v, want %v", services, want)
		}
	})

	t.Run("FilterByHostname", func(t *testing.T) {
		params := request.FlameGraphQuery{
			TimeRangeQuery: timeRange,
			FiltersQuery:   request.FiltersQuery{HostName: []string{"host-1"}},
			Service:        "web-api",
			StacksNum:      10000,
			Resolution:     "raw",
		}
		graph, err := client.GetTopFrames(ctx, params, "")
		if err != nil {
			t.Fatalf("GetTopFrames: %v", err)
		}
		var rootSamples int64
		for _, f := range graph.Frames {
			if f.IsRoot {
				rootSamples += f.Samples
			}
		}
		if rootSamples != 18 {
			t.Errorf("root samples = %d, want 18", rootSamples)
		}
	})

	t.Run("FilterByInstanceType", func(t *testing.T) {
		params := request.FlameGraphQuery{
			TimeRangeQuery: timeRange,
			FiltersQuery:   request.FiltersQuery{InstanceType: []string{"c5.xlarge"}},
			Service:        "web-api",
			StacksNum:      10000,
			Resolution:     "raw",
		}
		graph, err := client.GetTopFrames(ctx, params, "")
		if err != nil {
			t.Fatalf("GetTopFrames: %v", err)
		}
		var rootSamples int64
		for _, f := range graph.Frames {
			if f.IsRoot {
				rootSamples += f.Samples
			}
		}
		if rootSamples != 12 {
			t.Errorf("root samples = %d, want 12", rootSamples)
		}
	})

	t.Run("FieldValues", func(t *testing.T) {
		params := request.QueryMetaQuery{
			TimeRangeQuery: timeRange,
			Service:        "web-api",
			LookupTarget:   "hostname",
		}
		values, err := client.FetchFieldValues(ctx, "HostName", params, "")
		if err != nil {
			t.Fatalf("FetchFieldValues: %v", err)
		}
		sort.Strings(values)
		want := []string{"host-1", "host-2"}
		if fmt.Sprintf("%v", values) != fmt.Sprintf("%v", want) {
			t.Errorf("values = %v, want %v", values, want)
		}
	})

	t.Run("SummaryStats", func(t *testing.T) {
		params := request.SummaryQuery{
			TimeRangeQuery: timeRange,
			Service:        "web-api",
		}
		stats, err := client.FetchSummaryStats(ctx, params, "")
		if err != nil {
			t.Fatalf("FetchSummaryStats: %v", err)
		}
		if stats.Samples != 30 {
			t.Errorf("samples = %d, want 30", stats.Samples)
		}
		if stats.Nodes != 2 {
			t.Errorf("nodes = %d, want 2", stats.Nodes)
		}
	})

	t.Run("SampleCount", func(t *testing.T) {
		params := request.QueryMetaQuery{
			TimeRangeQuery: timeRange,
			Service:        "web-api",
			LookupTarget:   "samples",
		}
		points, err := client.FetchSampleCount(ctx, params, "")
		if err != nil {
			t.Fatalf("FetchSampleCount: %v", err)
		}
		if len(points) == 0 {
			t.Fatal("expected non-empty sample points")
		}
		var total int64
		for _, p := range points {
			total += p.Samples
		}
		if total != 30 {
			t.Errorf("total samples = %d, want 30", total)
		}
	})

	t.Run("SessionsCount", func(t *testing.T) {
		params := request.SessionsCountQuery{
			TimeRangeQuery: timeRange,
			Service:        "web-api",
		}
		count, err := client.FetchSessionsCount(ctx, params, "")
		if err != nil {
			t.Fatalf("FetchSessionsCount: %v", err)
		}
		if count == 0 {
			t.Error("expected non-zero sessions count")
		}
	})

	t.Run("CrossServiceIsolation", func(t *testing.T) {
		params := request.FlameGraphQuery{
			TimeRangeQuery: timeRange,
			Service:        "batch-job",
			StacksNum:      10000,
			Resolution:     "raw",
		}
		graph, err := client.GetTopFrames(ctx, params, "")
		if err != nil {
			t.Fatalf("GetTopFrames: %v", err)
		}
		var rootSamples int64
		for _, f := range graph.Frames {
			if f.IsRoot {
				rootSamples += f.Samples
			}
		}
		if rootSamples != 20 {
			t.Errorf("root samples = %d, want 20", rootSamples)
		}
		for _, f := range graph.Frames {
			if f.Name == "handleRequest" || f.Name == "parseJSON" || f.Name == "serveHTTP" {
				t.Errorf("unexpected web-api frame %q in batch-job graph", f.Name)
			}
		}
	})

	t.Run("ProfileTypeIsolationAndLargeOffCPU", func(t *testing.T) {
		types, err := client.FetchProfileTypes(ctx, request.QueryMetaQuery{
			TimeRangeQuery: timeRange,
			Service:        "orders",
			LookupTarget:   "profile_type",
		}, "")
		if err != nil {
			t.Fatalf("FetchProfileTypes: %v", err)
		}
		if fmt.Sprintf("%v", types) != "[cpu offcpu]" {
			t.Fatalf("profile types = %v, want [cpu offcpu]", types)
		}

		cpuGraph, err := client.GetTopFrames(ctx, request.FlameGraphQuery{
			TimeRangeQuery: timeRange,
			Service:        "orders",
			ProfileType:    "cpu",
			StacksNum:      10000,
			Resolution:     "raw",
		}, "")
		if err != nil {
			t.Fatalf("GetTopFrames cpu: %v", err)
		}
		var cpuRoot int64
		for _, f := range cpuGraph.Frames {
			if f.IsRoot {
				cpuRoot += f.Samples
			}
		}
		if cpuRoot != 120 {
			t.Errorf("cpu root samples = %d, want 120", cpuRoot)
		}

		for _, res := range []string{"raw", "hour"} {
			offGraph, err := client.GetTopFrames(ctx, request.FlameGraphQuery{
				TimeRangeQuery: timeRange,
				Service:        "orders",
				ProfileType:    "offcpu",
				StacksNum:      10000,
				Resolution:     res,
			}, "")
			if err != nil {
				t.Fatalf("GetTopFrames offcpu (%s): %v", res, err)
			}
			var offRoot int64
			for _, f := range offGraph.Frames {
				if f.IsRoot {
					offRoot += f.Samples
				}
			}
			if offRoot != 5_000_000_000 {
				t.Errorf("offcpu (%s) root samples = %d, want 5000000000", res, offRoot)
			}
		}

		offSummary, err := client.FetchSummaryStats(ctx, request.SummaryQuery{
			TimeRangeQuery: timeRange,
			Service:        "orders",
			ProfileType:    "offcpu",
		}, "")
		if err != nil {
			t.Fatalf("FetchSummaryStats offcpu: %v", err)
		}
		if offSummary.Samples != 5_000_000_000 {
			t.Errorf("offcpu summary samples = %d, want 5000000000", offSummary.Samples)
		}
	})

	t.Run("LegacyMigrationPreservesCPUAndIsolatesOffCPU", func(t *testing.T) {
		cpuStats, err := client.FetchSummaryStats(ctx, request.SummaryQuery{
			TimeRangeQuery: timeRange,
			Service:        "legacy-svc",
			ProfileType:    "cpu",
		}, "")
		if err != nil {
			t.Fatalf("FetchSummaryStats legacy cpu: %v", err)
		}
		if cpuStats.Samples != 42 {
			t.Errorf("migrated legacy cpu samples = %d, want 42", cpuStats.Samples)
		}

		offStats, err := client.FetchSummaryStats(ctx, request.SummaryQuery{
			TimeRangeQuery: timeRange,
			Service:        "legacy-svc",
			ProfileType:    "offcpu",
		}, "")
		if err != nil {
			t.Fatalf("FetchSummaryStats legacy offcpu: %v", err)
		}
		if offStats.Samples != 4_500_000_000 {
			t.Errorf("migrated offcpu samples = %d, want 4500000000", offStats.Samples)
		}
	})

	t.Run("PSIExtMetricsRoundTrip", func(t *testing.T) {
		metricsPoints, err := client.FetchMetricsGraph(ctx, request.MetricsSummaryQuery{
			TimeRangeQuery: timeRange,
			Service:        "orders",
			Percentile:     90,
			Interval:       "1 hour",
		}, "")
		if err != nil {
			t.Fatalf("FetchMetricsGraph: %v", err)
		}
		foundPSI := false
		for _, pt := range metricsPoints {
			if pt.ExtMetrics != nil && pt.ExtMetrics["psi.io.some"] == 1.15 && pt.ExtMetrics["psi.cpu.some"] == 0.42 {
				foundPSI = true
				break
			}
		}
		if !foundPSI {
			t.Errorf("expected PSI ext_metrics in FetchMetricsGraph response, got: %+v", metricsPoints)
		}
	})

	t.Run("FunctionTimelineCPUAndOffCPU", func(t *testing.T) {
		// web-api has 30 total samples; processData has 10 (host-1) + 8 (host-2) = 18 => 60%
		pts, err := client.FetchFunctionTimeline(ctx, request.QueryMetaQuery{
			TimeRangeQuery: timeRange,
			Service:        "web-api",
			ProfileType:    "cpu",
			FunctionName:   "processData",
			LookupTarget:   "function_timeline",
			Interval:       "1 hour",
		}, "")
		if err != nil {
			t.Fatalf("FetchFunctionTimeline cpu: %v", err)
		}
		var matched *struct {
			samples, total int64
			pct            float64
		}
		for _, pt := range pts {
			if pt.Samples > 0 {
				matched = &struct {
					samples, total int64
					pct            float64
				}{pt.Samples, pt.Total, pt.Percentage}
				break
			}
		}
		if matched == nil || matched.samples != 18 || matched.total != 30 || matched.pct < 59.9 || matched.pct > 60.1 {
			t.Errorf("unexpected function timeline for processData: %+v (all: %+v)", matched, pts)
		}

		// Off-CPU suffixed frame: UI passes truncated "futex_wait" and DB stores "futex_wait_[k]"
		offPts, err := client.FetchFunctionTimeline(ctx, request.QueryMetaQuery{
			TimeRangeQuery: timeRange,
			Service:        "orders",
			ProfileType:    "offcpu",
			FunctionName:   "futex_wait",
			LookupTarget:   "function_timeline",
			Interval:       "1 hour",
		}, "")
		if err != nil {
			t.Fatalf("FetchFunctionTimeline offcpu: %v", err)
		}
		foundOff := false
		for _, pt := range offPts {
			if pt.Samples == 5_000_000_000 && pt.Percentage == 100 {
				foundOff = true
				break
			}
		}
		if !foundOff {
			t.Errorf("expected offcpu futex_wait timeline with 5e9 us (100%%), got: %+v", offPts)
		}
	})

	t.Run("ServicesOverview", func(t *testing.T) {
		overviews, err := client.FetchServicesOverview(ctx, request.ServicesQuery{
			TimeRangeQuery: timeRange,
		})
		if err != nil {
			t.Fatalf("FetchServicesOverview: %v", err)
		}
		bySvc := make(map[string]struct {
			cpu   int64
			off   int64
			nodes int
			types string
			psiIo float64
		})
		for _, o := range overviews {
			bySvc[o.Service] = struct {
				cpu   int64
				off   int64
				nodes int
				types string
				psiIo float64
			}{o.CPUSamples, o.OffCPUUs, o.Nodes, fmt.Sprintf("%v", o.ProfileTypes), o.MaxPsiIo}
		}
		orders, ok := bySvc["orders"]
		if !ok {
			t.Fatalf("missing orders in FetchServicesOverview: %+v", overviews)
		}
		if orders.cpu != 120 || orders.off != 5_000_000_000 || orders.types != "[cpu offcpu]" || orders.psiIo != 1.15 {
			t.Errorf("unexpected orders overview: %+v", orders)
		}
		web, ok := bySvc["web-api"]
		if !ok || web.cpu != 30 || web.nodes != 2 {
			t.Errorf("unexpected web-api overview: %+v", web)
		}
	})
}

func seedLegacyDB(t *testing.T, dbFile string, ts time.Time) {
	t.Helper()
	const legacySQL = `
CREATE DATABASE IF NOT EXISTS flamedb;
CREATE TABLE flamedb.samples_in (Timestamp DateTime('UTC'), Service LowCardinality(String), InstanceType LowCardinality(String), ContainerEnvName LowCardinality(String), HostName LowCardinality(String), ContainerName LowCardinality(String), NumSamples UInt32, CallStackHash Int64, CallStackName String, CallStackParent Int64) ENGINE = Null();
CREATE TABLE flamedb.samples (Timestamp DateTime('UTC'), Service LowCardinality(String), InstanceType LowCardinality(String), ContainerEnvName LowCardinality(String), HostName LowCardinality(String), ContainerName LowCardinality(String), NumSamples UInt32, CallStackHash Int64, CallStackParent Int64) ENGINE = MergeTree PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Service, InstanceType, ContainerEnvName, HostName, Timestamp);
CREATE MATERIALIZED VIEW flamedb.samples_mv TO flamedb.samples AS SELECT Timestamp, Service, InstanceType, ContainerEnvName, HostName, ContainerName, NumSamples, CallStackHash, CallStackParent FROM flamedb.samples_in;
CREATE TABLE flamedb.samples_name (Timestamp DateTime('UTC'), Service LowCardinality(String), CallStackHash Int64, CallStackName String CODEC(ZSTD)) ENGINE = ReplacingMergeTree PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Timestamp, Service, CallStackHash);
CREATE MATERIALIZED VIEW flamedb.samples_name_mv TO flamedb.samples_name AS SELECT toStartOfDay(Timestamp) AS Timestamp, Service, CallStackHash, any(CallStackName) AS CallStackName FROM flamedb.samples_in GROUP BY Service, CallStackHash, Timestamp;
CREATE TABLE flamedb.metrics (Timestamp DateTime('UTC'), Service LowCardinality(String), InstanceType LowCardinality(String), HostName LowCardinality(String), CPUAverageUsedPercent Float64, MemoryAverageUsedPercent Float64) ENGINE = MergeTree PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Service, InstanceType, HostName, Timestamp);
CREATE TABLE flamedb.samples_1hour_all (Timestamp DateTime('UTC'), Service LowCardinality(String), CallStackHash Int64, CallStackParent Int64, NumSamples Int64) ENGINE = SummingMergeTree(NumSamples) PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Service, Timestamp, CallStackHash, CallStackParent);
CREATE MATERIALIZED VIEW flamedb.samples_1hour_all_mv TO flamedb.samples_1hour_all AS SELECT toStartOfHour(Timestamp) AS Timestamp, Service, CallStackHash, CallStackParent, sum(NumSamples) AS NumSamples FROM flamedb.samples GROUP BY Service, CallStackHash, CallStackParent, Timestamp;
CREATE TABLE flamedb.samples_1hour (Timestamp DateTime('UTC'), Service LowCardinality(String), InstanceType LowCardinality(String), ContainerEnvName LowCardinality(String), HostName LowCardinality(String), ContainerName LowCardinality(String), CallStackHash Int64, CallStackParent Int64, NumSamples Int64) ENGINE = SummingMergeTree(NumSamples) PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Service, ContainerEnvName, InstanceType, HostName, ContainerName, Timestamp, CallStackHash, CallStackParent);
CREATE MATERIALIZED VIEW flamedb.samples_1hour_mv TO flamedb.samples_1hour AS SELECT toStartOfHour(Timestamp) AS Timestamp, Service, ContainerEnvName, InstanceType, HostName, ContainerName, CallStackHash, CallStackParent, sum(NumSamples) AS NumSamples FROM flamedb.samples GROUP BY Service, InstanceType, ContainerEnvName, HostName, ContainerName, CallStackHash, CallStackParent, Timestamp;
CREATE TABLE flamedb.samples_1day_all (Timestamp DateTime('UTC'), Service LowCardinality(String), CallStackHash Int64, CallStackParent Int64, NumSamples Int64) ENGINE = SummingMergeTree(NumSamples) PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Service, Timestamp, CallStackHash, CallStackParent);
CREATE MATERIALIZED VIEW flamedb.samples_1day_all_mv TO flamedb.samples_1day_all AS SELECT toStartOfDay(Timestamp) AS Timestamp, Service, CallStackHash, CallStackParent, sum(NumSamples) AS NumSamples FROM flamedb.samples GROUP BY Service, CallStackHash, CallStackParent, Timestamp;
CREATE TABLE flamedb.samples_1day (Timestamp DateTime('UTC'), Service LowCardinality(String), InstanceType LowCardinality(String), ContainerEnvName LowCardinality(String), HostName LowCardinality(String), ContainerName LowCardinality(String), CallStackHash Int64, CallStackParent Int64, NumSamples Int64) ENGINE = SummingMergeTree(NumSamples) PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Service, ContainerEnvName, InstanceType, HostName, ContainerName, Timestamp, CallStackHash, CallStackParent);
CREATE MATERIALIZED VIEW flamedb.samples_1day_mv TO flamedb.samples_1day AS SELECT toStartOfDay(Timestamp) AS Timestamp, Service, ContainerEnvName, InstanceType, HostName, ContainerName, CallStackHash, CallStackParent, sum(NumSamples) AS NumSamples FROM flamedb.samples GROUP BY Service, InstanceType, ContainerEnvName, HostName, ContainerName, CallStackHash, CallStackParent, Timestamp;
CREATE TABLE flamedb.samples_1min (Timestamp DateTime('UTC'), Service LowCardinality(String), InstanceType LowCardinality(String), ContainerEnvName LowCardinality(String), HostName LowCardinality(String), ContainerName LowCardinality(String), NumSamples Int64) ENGINE = SummingMergeTree(NumSamples) PARTITION BY toYYYYMMDD(Timestamp) ORDER BY (Service, ContainerEnvName, InstanceType, ContainerName, HostName, Timestamp);
CREATE MATERIALIZED VIEW flamedb.samples_1min_mv TO flamedb.samples_1min AS SELECT toStartOfMinute(Timestamp) AS Timestamp, Service, InstanceType, ContainerEnvName, HostName, ContainerName, sum(NumSamples) AS NumSamples FROM flamedb.samples WHERE CallStackParent = 0 GROUP BY Service, InstanceType, ContainerEnvName, HostName, ContainerName, Timestamp;
`
	rawDB, err := sql.Open("chdb", "session="+dbFile)
	if err != nil {
		t.Fatalf("open legacy chdb: %v", err)
	}
	defer func() { _ = rawDB.Close() }()

	if _, err := rawDB.Exec(legacySQL); err != nil {
		t.Fatalf("create legacy schema: %v", err)
	}
	if _, err := rawDB.Exec(
		`INSERT INTO flamedb.samples_in (Timestamp, Service, InstanceType, ContainerEnvName, HostName, ContainerName, NumSamples, CallStackHash, CallStackName, CallStackParent) VALUES (?, 'legacy-svc', 'm5.large', '', 'host-1', 'app', 42, 1001, 'main', 0)`,
		ts.UTC().Truncate(time.Second),
	); err != nil {
		t.Fatalf("seed legacy sample: %v", err)
	}
	if _, err := rawDB.Exec(`OPTIMIZE TABLE flamedb.samples_1min FINAL`); err != nil {
		t.Fatalf("optimize legacy samples_1min: %v", err)
	}
}
