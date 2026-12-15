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
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"testing"
	"time"

	"vihren/internal/config"
	"vihren/internal/db"
	"vihren/internal/indexer"
	"vihren/internal/model/request"

	_ "github.com/chdb-io/chdb-go/v2/chdb/driver"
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
		Filename:         dbFile,
		WriteBatchSize:   1,
		FlushEvery:       time.Second,
		RetentionRawDays: 3,
		RetentionDays:    14,
	}
	client, err := db.NewChDBClientWithSchema(cfg, schemaPath())
	if err != nil {
		t.Fatalf("NewChDBClientWithSchema (v2 reset): %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })

	// Verify DROP DATABASE ... SYNC left no orphaned dropped table metadata on disk.
	if entries, err := os.ReadDir(filepath.Join(dbFile, "metadata_dropped")); err == nil && len(entries) > 0 {
		t.Errorf("expected metadata_dropped to be empty after SYNC drop, found %d entries", len(entries))
	}

	ingestCollapsed(t, client, collapsedFile1, "web-api", ts)
	ingestCollapsed(t, client, collapsedFile2, "web-api", ts)
	ingestCollapsed(t, client, collapsedFile3, "batch-job", ts)

	const cpuOrdersFile = `#{"profiling_mode":"cpu","metadata":{"hostname":"host-1","cloud_info":{"instance_type":"m5.large"},"run_arguments":{"service_name":"orders","profile_api_version":"v2"}},"metrics":{"cpu_avg":22.5,"mem_avg":48.0},"ext_metrics":{"psi.cpu.some":0.42,"psi.io.some":1.15,"psi.io.full":0.30,"psi.memory.some":0.0,"psi.memory.full":0.0},"application_metadata_enabled":false}
orders-app;main;handleOrder 120
`
	// Exceeds math.MaxUint32 (4,294,967,295) to verify UInt64 non-overflow!
	const offcpuOrdersFile = `#{"profiling_mode":"offcpu","sampling_event":"off-cpu","metadata":{"hostname":"host-1","cloud_info":{"instance_type":"m5.large"},"offcpu_unit":"microseconds","run_arguments":{"service_name":"orders","profile_api_version":"v2"}},"metrics":{"cpu_avg":22.5,"mem_avg":48.0},"application_metadata_enabled":false}
orders-app;main;handleOrder;futex_wait_[k] 5000000000
`
	const k8sXdrFile = `#{"profiling_mode":"cpu","metadata":{"hostname":"k8s-node-1","cloud_info":{"instance_type":"c6i.2xlarge"},"run_arguments":{"service_name":"xdr-cluster","profile_api_version":"v2"}},"application_metadata_enabled":false}
k8s_xql-engine_xdr-st-12345-xql-engine-6d8f9b7k4p-xk2p9_xdr-st_550e8400-e29b-41d4-a716-446655440000_0;main;executeQuery 75
k8s_alert-mgr_xdr-st-12345-alert-mgr-6d8f9b7k4p-9m4zr_xdr-st_550e8400-e29b-41d4-a716-446655440001_0;main;evalRule 25
`

	ingestCollapsed(t, client, cpuOrdersFile, "orders", ts)
	ingestCollapsed(t, client, offcpuOrdersFile, "orders", ts)
	ingestCollapsed(t, client, k8sXdrFile, "xdr-cluster", ts)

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
		want := []string{"batch-job", "orders", "web-api", "xdr-cluster"}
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

	t.Run("SchemaV2CleanResetAndNamespaceFilter", func(t *testing.T) {
		// Verify legacy v1 rows were cleanly wiped during v2 reset.
		legacyStats, err := client.FetchSummaryStats(ctx, request.SummaryQuery{
			TimeRangeQuery: timeRange,
			Service:        "legacy-svc",
			ProfileType:    "cpu",
		}, "")
		if err != nil {
			t.Fatalf("FetchSummaryStats legacy-svc: %v", err)
		}
		if legacyStats.Samples != 0 {
			t.Errorf("expected legacy-svc to be wiped on v2 reset, got %d samples", legacyStats.Samples)
		}

		// Verify first-class Namespace discovery and filtering.
		namespaces, err := client.FetchFieldValues(ctx, "Namespace", request.QueryMetaQuery{
			TimeRangeQuery: timeRange,
			Service:        "xdr-cluster",
			LookupTarget:   "namespace",
		}, "")
		if err != nil {
			t.Fatalf("FetchFieldValues(Namespace): %v", err)
		}
		if len(namespaces) != 1 || namespaces[0] != "xdr-st" {
			t.Fatalf("expected namespace [xdr-st], got %v", namespaces)
		}

		workloads, err := client.FetchFieldValues(ctx, "ContainerEnvName", request.QueryMetaQuery{
			TimeRangeQuery: timeRange,
			Service:        "xdr-cluster",
			LookupTarget:   "workload",
		}, "")
		if err != nil {
			t.Fatalf("FetchFieldValues(ContainerEnvName): %v", err)
		}
		sort.Strings(workloads)
		if len(workloads) != 2 || workloads[0] != "xdr-st/xdr-st-12345-alert-mgr" || workloads[1] != "xdr-st/xdr-st-12345-xql-engine" {
			t.Fatalf("unexpected k8s workloads: %v", workloads)
		}

		nsGraph, err := client.GetTopFrames(ctx, request.FlameGraphQuery{
			TimeRangeQuery: timeRange,
			FiltersQuery:   request.FiltersQuery{Namespace: []string{"xdr-st"}},
			Service:        "xdr-cluster",
			StacksNum:      10000,
			Resolution:     "raw",
		}, "")
		if err != nil {
			t.Fatalf("GetTopFrames(Namespace=xdr-st): %v", err)
		}
		var nsTotal int64
		for _, f := range nsGraph.Frames {
			if f.IsRoot {
				nsTotal += f.Samples
			}
		}
		if nsTotal != 100 {
			t.Errorf("expected namespace xdr-st total 100, got %d", nsTotal)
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

	t.Run("SamplesNameDedupAndHousekeeper", func(t *testing.T) {
		// Re-ingest the exact same stacks on the same day; Go daily cache should avoid duplicating samples_name rows.
		statusBefore, err := client.FetchDBStatus(ctx)
		if err != nil {
			t.Fatalf("FetchDBStatus before: %v", err)
		}
		var nameRowsBefore int64
		for _, tbl := range statusBefore.Tables {
			if tbl.Name == "samples_name" {
				nameRowsBefore = tbl.Rows
			}
		}
		ingestCollapsed(t, client, collapsedFile1, "web-api", ts)
		statusAfter, err := client.FetchDBStatus(ctx)
		if err != nil {
			t.Fatalf("FetchDBStatus after: %v", err)
		}
		var nameRowsAfter int64
		for _, tbl := range statusAfter.Tables {
			if tbl.Name == "samples_name" {
				nameRowsAfter = tbl.Rows
			}
		}
		if nameRowsAfter != nameRowsBefore {
			t.Errorf("expected samples_name rows unchanged (%d) after duplicate day insert, got %d", nameRowsBefore, nameRowsAfter)
		}

		// Insert expired (20d old) and epoch-0 (1970-01-01) rows, then run housekeeper.
		oldTS := ts.AddDate(0, 0, -20)
		epochTS := time.Unix(0, 0).UTC()
		if err := client.InsertStacks(ctx, []db.StackRecord{
			{Timestamp: oldTS, Service: "expired-svc", ProfileType: "cpu", NumSamples: 10, CallStackHash: 9001, CallStackName: "old_fn", CallStackParent: 0},
			{Timestamp: epochTS, Service: "epoch-svc", ProfileType: "cpu", NumSamples: 5, CallStackHash: 9002, CallStackName: "epoch_fn", CallStackParent: 0},
		}); err != nil {
			t.Fatalf("InsertStacks expired/epoch: %v", err)
		}

		if err := client.RunHousekeepingOnce(ctx, ts); err != nil {
			t.Fatalf("RunHousekeepingOnce: %v", err)
		}

		// Both expired-svc and epoch-svc must be gone after partition drop.
		allSvcs, err := client.FetchServices(ctx, request.ServicesQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: epochTS.Add(-time.Hour), EndTime: ts.Add(time.Hour)},
		})
		if err != nil {
			t.Fatalf("FetchServices after housekeeping: %v", err)
		}
		for _, s := range allSvcs {
			if s == "expired-svc" || s == "epoch-svc" {
				t.Errorf("expected housekeeper to drop partition for %q, still present in %v", s, allSvcs)
			}
		}
	})

	t.Run("MetricsMemoryStatsAndFleetCurrentAndStatusBounds", func(t *testing.T) {
		svc := "metrics-accuracy-svc"
		m1 := ts.Add(-2 * time.Minute).Truncate(time.Minute)
		m2 := ts.Add(-1 * time.Minute).Truncate(time.Minute)

		if err := client.InsertMetrics(ctx, []db.MetricRecord{
			{Timestamp: m1.Add(5 * time.Second), Service: svc, InstanceType: "m5.large", HostName: "host-a", CPUAverageUsedPercent: 10, MemoryAverageUsedPercent: 20},
			{Timestamp: m1.Add(15 * time.Second), Service: svc, InstanceType: "m5.large", HostName: "host-b", CPUAverageUsedPercent: 30, MemoryAverageUsedPercent: 80},
			{Timestamp: m2.Add(5 * time.Second), Service: svc, InstanceType: "m5.large", HostName: "host-a", CPUAverageUsedPercent: 20, MemoryAverageUsedPercent: 40},
			{Timestamp: m2.Add(25 * time.Second), Service: svc, InstanceType: "m5.large", HostName: "host-b", CPUAverageUsedPercent: 60, MemoryAverageUsedPercent: 80},
		}); err != nil {
			t.Fatalf("InsertMetrics: %v", err)
		}

		// Verify FetchMetricsGraph distinguishes AvgMemory from MaxMemory (and safely ignores Namespace in RQL).
		pts, err := client.FetchMetricsGraph(ctx, request.MetricsSummaryQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: m1, EndTime: m2.Add(time.Minute)},
			Service:        svc,
			Interval:       "1 minute",
			Percentile:     95,
		}, `Namespace = 'ignored-by-metrics'`)
		if err != nil {
			t.Fatalf("FetchMetricsGraph: %v", err)
		}
		if len(pts) < 2 {
			t.Fatalf("expected >= 2 metric buckets, got %d", len(pts))
		}
		// Bucket 0 (m1): mem = [20, 80] => avg=50, max=80
		if pts[0].AvgMemory < 49.9 || pts[0].AvgMemory > 50.1 {
			t.Errorf("expected bucket 0 AvgMemory=50, got %.2f", pts[0].AvgMemory)
		}
		if pts[0].MaxMemory < 79.9 || pts[0].MaxMemory > 80.1 {
			t.Errorf("expected bucket 0 MaxMemory=80, got %.2f", pts[0].MaxMemory)
		}
		if pts[0].AvgMemory == pts[0].MaxMemory {
			t.Errorf("AvgMemory (%.2f) must not equal MaxMemory (%.2f)", pts[0].AvgMemory, pts[0].MaxMemory)
		}

		// Verify FetchSummaryStats computes fleet-average CurrentCpu across all hosts in latest minute (m2: avg(20,60)=40).
		summary, err := client.FetchSummaryStats(ctx, request.SummaryQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: m1, EndTime: m2.Add(time.Minute)},
			Service:        svc,
		}, "")
		if err != nil {
			t.Fatalf("FetchSummaryStats: %v", err)
		}
		if summary.CurrentCpu < 39.9 || summary.CurrentCpu > 40.1 {
			t.Errorf("expected fleet CurrentCpu=40, got %.2f", summary.CurrentCpu)
		}
		if summary.CurrentMemory < 59.9 || summary.CurrentMemory > 60.1 {
			t.Errorf("expected fleet CurrentMemory=60, got %.2f", summary.CurrentMemory)
		}

		// Verify FetchFieldValues filters out empty strings and sorts ascending.
		if err := client.InsertStacks(ctx, []db.StackRecord{
			{Timestamp: m2, Service: svc, ProfileType: "cpu", HostName: "host-b", Namespace: "", NumSamples: 5, CallStackHash: 7001, CallStackName: "fn_a", CallStackParent: 0},
			{Timestamp: m2, Service: svc, ProfileType: "cpu", HostName: "host-a", Namespace: "z-ns", NumSamples: 5, CallStackHash: 7001, CallStackName: "fn_a", CallStackParent: 0},
			{Timestamp: m2, Service: svc, ProfileType: "cpu", HostName: "host-a", Namespace: "a-ns", NumSamples: 5, CallStackHash: 7001, CallStackName: "fn_a", CallStackParent: 0},
		}); err != nil {
			t.Fatalf("InsertStacks field values: %v", err)
		}
		namespaces, err := client.FetchFieldValues(ctx, "Namespace", request.QueryMetaQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: m2.Add(15 * time.Second), EndTime: m2.Add(45 * time.Second)},
			Service:        svc,
		}, "")
		if err != nil {
			t.Fatalf("FetchFieldValues: %v", err)
		}
		if len(namespaces) != 2 || namespaces[0] != "a-ns" || namespaces[1] != "z-ns" {
			t.Errorf("expected sorted non-empty namespaces [a-ns z-ns], got %v", namespaces)
		}

		// Verify FetchDBStatus uses system.parts min/max and never returns 1970-01-01.
		dbStatus, err := client.FetchDBStatus(ctx)
		if err != nil {
			t.Fatalf("FetchDBStatus: %v", err)
		}
		for _, tbl := range dbStatus.Tables {
			if tbl.MinTimestamp != nil && tbl.MinTimestamp.Year() < 2000 {
				t.Errorf("table %s returned bogus MinTimestamp: %v", tbl.Name, tbl.MinTimestamp)
			}
			if tbl.Rows > 0 && tbl.MinTimestamp == nil {
				t.Errorf("populated table %s missing MinTimestamp", tbl.Name)
			}
		}

		// Verify FetchFunctionTimeline falls back to samples_1hour for data older than RetentionRawDays (3d)
		// even after raw samples partition has been dropped by housekeeper.
		fiveDaysAgo := ts.AddDate(0, 0, -5).Truncate(time.Hour).Add(20 * time.Minute)
		if err := client.InsertStacks(ctx, []db.StackRecord{
			{Timestamp: fiveDaysAgo, Service: svc, ProfileType: "cpu", HostName: "host-a", NumSamples: 100, CallStackHash: 7100, CallStackName: "hist_root", CallStackParent: 0},
			{Timestamp: fiveDaysAgo, Service: svc, ProfileType: "cpu", HostName: "host-a", NumSamples: 60, CallStackHash: 7101, CallStackName: "hist_hot_fn", CallStackParent: 7100},
		}); err != nil {
			t.Fatalf("InsertStacks historical: %v", err)
		}
		if err := client.RunHousekeepingOnce(ctx, ts); err != nil {
			t.Fatalf("RunHousekeepingOnce for historical raw drop: %v", err)
		}
		fnPts, err := client.FetchFunctionTimeline(ctx, request.QueryMetaQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: fiveDaysAgo.Add(-5 * time.Minute), EndTime: fiveDaysAgo.Add(35 * time.Minute)},
			Service:        svc,
			FunctionName:   "hist_hot_fn",
		}, "")
		if err != nil {
			t.Fatalf("FetchFunctionTimeline historical: %v", err)
		}
		var totalHistFn int64
		for _, p := range fnPts {
			totalHistFn += p.Samples
		}
		if totalHistFn != 60 {
			t.Errorf("expected historical FetchFunctionTimeline to recover 60 samples from samples_1hour, got %d (pts=%+v)", totalHistFn, fnPts)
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
