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

package vihrenmcp

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"vihren/internal/flamegraph"
	"vihren/internal/model/request"
	"vihren/internal/model/response"
	"vihren/internal/stackframe"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type fakeStore struct {
	baseGraph *flamegraph.Graph
	compGraph *flamegraph.Graph
	cutoff    time.Time
}

func makeGraph(marshalSamples, gcSamples, netpollSamples int64, extraLeaf string, extraSamples int64) *flamegraph.Graph {
	g := flamegraph.NewGraph()
	total := marshalSamples + gcSamples + netpollSamples + extraSamples
	frames := map[int64]stackframe.Frame{
		1: {Hash: 1, ParentHash: 0, Name: "api-server", Samples: total},
		2: {Hash: 2, ParentHash: 1, Name: "net/http.(*conn).serve", Samples: marshalSamples + extraSamples},
		3: {Hash: 3, ParentHash: 2, Name: "encoding/json.Marshal", Samples: marshalSamples},
		4: {Hash: 4, ParentHash: 1, Name: "runtime.gcBgMarkWorker", Samples: gcSamples},
		5: {Hash: 5, ParentHash: 1, Name: "runtime.netpoll", Samples: netpollSamples},
	}
	if extraLeaf != "" && extraSamples > 0 {
		frames[6] = stackframe.Frame{Hash: 6, ParentHash: 2, Name: extraLeaf, Samples: extraSamples}
	}
	g.UpdateFrames(frames)
	_, _ = g.PrepareFrames(1000)
	return &g
}

func (f *fakeStore) FetchServices(_ context.Context, _ request.ServicesQuery) ([]string, error) {
	return []string{"homelab", "payments"}, nil
}

func (f *fakeStore) FetchServicesOverview(_ context.Context, params request.ServicesQuery) ([]response.ServiceOverview, error) {
	return []response.ServiceOverview{
		{
			Service:       "homelab",
			ProfileTypes:  []string{"cpu", "offcpu"},
			Nodes:         2,
			CPUSamples:    50000,
			OffCPUUs:      2500000,
			AvgCpu:        31.5,
			MaxCpu:        68.2,
			CurrentCpu:    29.0,
			AvgMemory:     45.1,
			MaxMemory:     52.0,
			CurrentMemory: 46.0,
			MaxPsiCpu:     4.2,
			MaxPsiIo:      1.8,
			MaxPsiMemory:  0.2,
			LastSeen:      params.EndTime,
		},
	}, nil
}

func (f *fakeStore) FetchSummaryStats(_ context.Context, _ request.SummaryQuery, _ string) (response.SummaryStats, error) {
	return response.SummaryStats{
		Samples:       50000,
		AvgCpu:        31.5,
		MaxCpu:        68.2,
		CurrentCpu:    29.0,
		AvgMemory:     45.1,
		MaxMemory:     52.0,
		CurrentMemory: 46.0,
		Nodes:         2,
	}, nil
}

func (f *fakeStore) FetchProfileTypes(_ context.Context, _ request.QueryMetaQuery, _ string) ([]string, error) {
	return []string{"cpu", "offcpu"}, nil
}

func (f *fakeStore) FetchFieldValues(_ context.Context, field string, _ request.QueryMetaQuery, _ string) ([]string, error) {
	if field == "HostName" {
		return []string{"node-1", "node-2"}, nil
	}
	return []string{"api-server"}, nil
}

func (f *fakeStore) FetchSampleCount(_ context.Context, params request.QueryMetaQuery, _ string) ([]response.SamplePoint, error) {
	return []response.SamplePoint{
		{Time: params.StartTime, Samples: 24000},
		{Time: params.EndTime, Samples: 26000},
	}, nil
}

func (f *fakeStore) FetchFunctionTimeline(_ context.Context, params request.QueryMetaQuery, _ string) ([]response.SampleCountByFunction, error) {
	return []response.SampleCountByFunction{
		{Time: params.StartTime, Samples: 4800, Total: 24000, Percentage: 20.0},
		{Time: params.EndTime, Samples: 7800, Total: 26000, Percentage: 30.0},
	}, nil
}

func (f *fakeStore) FetchMetricsGraph(_ context.Context, params request.MetricsSummaryQuery, _ string) ([]response.MetricsSummary, error) {
	t1 := params.StartTime
	t2 := params.EndTime
	return []response.MetricsSummary{
		{
			Time:             &t1,
			AvgCpu:           28.0,
			MaxCpu:           55.0,
			AvgMemory:        44.0,
			MaxMemory:        50.0,
			PercentileMemory: 48.0,
			ExtMetrics: map[string]float64{
				"psi.cpu.some": 2.4,
				"psi.io.some":  0.9,
			},
		},
		{
			Time:             &t2,
			AvgCpu:           35.0,
			MaxCpu:           68.2,
			AvgMemory:        46.2,
			MaxMemory:        52.0,
			PercentileMemory: 50.0,
			ExtMetrics: map[string]float64{
				"psi.cpu.some": 6.1,
				"psi.io.some":  1.8,
			},
		},
	}, nil
}

func (f *fakeStore) FetchDBStatus(_ context.Context) (response.DBStatus, error) {
	return response.DBStatus{
		TotalRows:       123456,
		TotalBytes:      10485760,
		TotalBytesHuman: "10.0 MiB",
		Tables: []response.TableStatus{
			{Name: "samples", Rows: 100000, BytesOnDisk: 8388608, BytesOnDiskHuman: "8.0 MiB"},
		},
	}, nil
}

func (f *fakeStore) GetTopFrames(_ context.Context, params request.FlameGraphQuery, _ string) (*flamegraph.Graph, error) {
	if !f.cutoff.IsZero() && params.EndTime.Before(f.cutoff) || params.EndTime.Equal(f.cutoff) {
		return f.baseGraph, nil
	}
	return f.compGraph, nil
}

func decodeToolOutput[T any](t *testing.T, res *mcp.CallToolResult) T {
	t.Helper()
	if res.IsError {
		t.Fatalf("tool returned error: %+v", res.Content)
	}
	if len(res.Content) == 0 {
		t.Fatalf("empty tool content")
	}
	tc, ok := res.Content[0].(*mcp.TextContent)
	if !ok {
		t.Fatalf("expected TextContent, got %T", res.Content[0])
	}
	var out T
	if err := json.Unmarshal([]byte(tc.Text), &out); err != nil {
		t.Fatalf("unmarshal tool output: %v\nraw: %s", err, tc.Text)
	}
	return out
}

func TestStreamableHTTPMCPProtocol(t *testing.T) {
	cutoff := time.Date(2026, 12, 15, 9, 0, 0, 0, time.UTC)
	store := &fakeStore{
		cutoff: cutoff,
		// Baseline: json.Marshal = 200 (20%), gcBgMarkWorker = 500 (50%), netpoll = 300 (30%)
		baseGraph: makeGraph(200, 500, 300, "", 0),
		// Comparison: json.Marshal = 500 (50%), gcBgMarkWorker = 200 (20%), netpoll = 200 (20%), newFunc = 100 (10%)
		compGraph: makeGraph(500, 200, 200, "compress/gzip.Write", 100),
	}

	ts := httptest.NewServer(NewHTTPHandler(store))
	defer ts.Close()

	ctx := context.Background()
	client := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "1.0.0"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: ts.URL}, nil)
	if err != nil {
		t.Fatalf("client connect failed: %v", err)
	}
	defer func() { _ = session.Close() }()

	// 1. Verify all 11 tools are listed with read-only annotations.
	toolsRes, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatalf("ListTools failed: %v", err)
	}
	if len(toolsRes.Tools) != 11 {
		t.Fatalf("expected 11 tools, got %d", len(toolsRes.Tools))
	}
	for _, tool := range toolsRes.Tools {
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Errorf("tool %q missing ReadOnlyHint=true", tool.Name)
		}
	}

	// 2. Test get_services_overview.
	ovRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_services_overview",
		Arguments: map[string]any{"range": "1h"},
	})
	if err != nil {
		t.Fatalf("get_services_overview failed: %v", err)
	}
	ov := decodeToolOutput[ServicesOverviewOutput](t, ovRes)
	if ov.Count != 1 || ov.Services[0].Service != "homelab" {
		t.Fatalf("unexpected services overview: %+v", ov)
	}

	// 3. Test get_profile_summary.
	sumRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_profile_summary",
		Arguments: map[string]any{"service": "homelab", "profile_type": "offcpu", "range": "1h"},
	})
	if err != nil {
		t.Fatalf("get_profile_summary failed: %v", err)
	}
	sum := decodeToolOutput[ProfileSummaryOutput](t, sumRes)
	if sum.Unit != "us" || sum.Nodes != 2 || len(sum.AvailableProfileTypes) != 2 {
		t.Fatalf("unexpected profile summary: %+v", sum)
	}

	// 4. Test list_filter_values.
	fvRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_filter_values",
		Arguments: map[string]any{"service": "homelab", "field": "hostname"},
	})
	if err != nil {
		t.Fatalf("list_filter_values failed: %v", err)
	}
	fv := decodeToolOutput[ListFilterValuesOutput](t, fvRes)
	if len(fv.Values) != 2 || fv.Values[0] != "node-1" {
		t.Fatalf("unexpected filter values: %+v", fv)
	}

	// 5. Test get_top_functions with hide_frames re-normalization.
	topRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "get_top_functions",
		Arguments: map[string]any{
			"service":     "homelab",
			"start_time":  "2026-12-15T09:00:00Z",
			"end_time":    "2026-12-15T10:00:00Z",
			"hide_frames": []string{"runtime.netpoll"},
			"sort_by":     "self",
			"limit":       10,
		},
	})
	if err != nil {
		t.Fatalf("get_top_functions failed: %v", err)
	}
	top := decodeToolOutput[TopFunctionsOutput](t, topRes)
	// Original total 1000 - 200 (netpoll) = 800; json.Marshal 500/800 = 62.5%
	if top.TotalVolume != 800 {
		t.Fatalf("expected pruned total 800, got %d", top.TotalVolume)
	}
	if len(top.Functions) == 0 || top.Functions[0].Name != "encoding/json.Marshal" || top.Functions[0].SelfPct != 62.5 {
		t.Fatalf("unexpected top functions: %+v", top.Functions)
	}

	// 6. Test get_flamegraph_hot_paths focused on net/http.
	hpRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "get_flamegraph_hot_paths",
		Arguments: map[string]any{
			"service":        "homelab",
			"start_time":     "2026-12-15T09:00:00Z",
			"end_time":       "2026-12-15T10:00:00Z",
			"focus_function": "net/http",
			"limit":          5,
		},
	})
	if err != nil {
		t.Fatalf("get_flamegraph_hot_paths failed: %v", err)
	}
	hp := decodeToolOutput[HotPathsOutput](t, hpRes)
	if len(hp.HotPaths) != 2 || hp.HotPaths[0].Leaf != "encoding/json.Marshal" {
		t.Fatalf("unexpected hot paths: %+v", hp.HotPaths)
	}

	// 7. Test get_function_sandwich on net/http.(*conn).serve.
	swRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "get_function_sandwich",
		Arguments: map[string]any{
			"service":       "homelab",
			"start_time":    "2026-12-15T09:00:00Z",
			"end_time":      "2026-12-15T10:00:00Z",
			"function_name": "net/http.(*conn).serve",
		},
	})
	if err != nil {
		t.Fatalf("get_function_sandwich failed: %v", err)
	}
	sw := decodeToolOutput[FunctionSandwichOutput](t, swRes)
	if sw.Sandwich.Total != 600 || len(sw.Sandwich.Callers) != 1 || sw.Sandwich.Callers[0].Name != "api-server" || len(sw.Sandwich.Callees) != 2 {
		t.Fatalf("unexpected sandwich result: %+v", sw.Sandwich)
	}

	// 8. Test compare_profiles (baseline vs comparison).
	cmpRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "compare_profiles",
		Arguments: map[string]any{
			"service":          "homelab",
			"baseline_start":   "2026-12-15T08:00:00Z",
			"baseline_end":     "2026-12-15T09:00:00Z",
			"comparison_start": "2026-12-15T09:00:00Z",
			"comparison_end":   "2026-12-15T10:00:00Z",
		},
	})
	if err != nil {
		t.Fatalf("compare_profiles failed: %v", err)
	}
	cmp := decodeToolOutput[CompareProfilesOutput](t, cmpRes)
	if len(cmp.Diff.TopRegressions) == 0 || cmp.Diff.TopRegressions[0].Name != "encoding/json.Marshal" || cmp.Diff.TopRegressions[0].SelfDeltaPct != 30 {
		t.Fatalf("expected json.Marshal +30%% regression, got %+v", cmp.Diff.TopRegressions)
	}
	if len(cmp.Diff.TopImprovements) == 0 || cmp.Diff.TopImprovements[0].Name != "runtime.gcBgMarkWorker" || cmp.Diff.TopImprovements[0].SelfDeltaPct != -30 {
		t.Fatalf("expected gcBgMarkWorker -30%% improvement, got %+v", cmp.Diff.TopImprovements)
	}
	if cmp.Diff.NewFunctionsCount != 1 {
		t.Fatalf("expected 1 new function (compress/gzip.Write), got %d", cmp.Diff.NewFunctionsCount)
	}

	// 9. Test get_function_timeline, get_metrics_timeline, get_sample_volume_timeline, get_storage_status.
	ftRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_function_timeline",
		Arguments: map[string]any{"service": "homelab", "function_name": "encoding/json.Marshal"},
	})
	if err != nil {
		t.Fatalf("get_function_timeline failed: %v", err)
	}
	ft := decodeToolOutput[FunctionTimelineOutput](t, ftRes)
	if ft.PeakPct != 30 || ft.AvgPct != 25 || ft.NonZeroPoints != 2 {
		t.Fatalf("unexpected function timeline: %+v", ft)
	}

	mtRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_metrics_timeline",
		Arguments: map[string]any{"service": "homelab"},
	})
	if err != nil {
		t.Fatalf("get_metrics_timeline failed: %v", err)
	}
	mt := decodeToolOutput[MetricsTimelineOutput](t, mtRes)
	if mt.Summary.MaxCPU != 68.2 || mt.Summary.PeakPSIMetric["psi.cpu.some"] != 6.1 {
		t.Fatalf("unexpected metrics timeline: %+v", mt.Summary)
	}

	svRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_sample_volume_timeline",
		Arguments: map[string]any{"service": "homelab"},
	})
	if err != nil {
		t.Fatalf("get_sample_volume_timeline failed: %v", err)
	}
	sv := decodeToolOutput[SampleVolumeTimelineOutput](t, svRes)
	if sv.TotalVolume != 50000 {
		t.Fatalf("expected total volume 50000, got %d", sv.TotalVolume)
	}

	stRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "get_storage_status"})
	if err != nil {
		t.Fatalf("get_storage_status failed: %v", err)
	}
	st := decodeToolOutput[response.DBStatus](t, stRes)
	if st.TotalRows != 123456 {
		t.Fatalf("unexpected storage status: %+v", st)
	}

	// 10. Test Resources.
	resList, err := session.ListResources(ctx, nil)
	if err != nil {
		t.Fatalf("ListResources failed: %v", err)
	}
	if len(resList.Resources) != 2 {
		t.Fatalf("expected 2 resources, got %d", len(resList.Resources))
	}
	readSvc, err := session.ReadResource(ctx, &mcp.ReadResourceParams{URI: "vihren://services"})
	if err != nil || len(readSvc.Contents) != 1 {
		t.Fatalf("ReadResource(vihren://services) failed: %v", err)
	}
	readSt, err := session.ReadResource(ctx, &mcp.ReadResourceParams{URI: "vihren://storage/status"})
	if err != nil || len(readSt.Contents) != 1 {
		t.Fatalf("ReadResource(vihren://storage/status) failed: %v", err)
	}

	// 11. Test Prompts.
	promptsList, err := session.ListPrompts(ctx, nil)
	if err != nil {
		t.Fatalf("ListPrompts failed: %v", err)
	}
	if len(promptsList.Prompts) != 3 {
		t.Fatalf("expected 3 prompts, got %d", len(promptsList.Prompts))
	}
	pRes, err := session.GetPrompt(ctx, &mcp.GetPromptParams{
		Name:      "investigate_offcpu_blocking",
		Arguments: map[string]string{"service": "homelab", "range": "30m"},
	})
	if err != nil || len(pRes.Messages) != 1 {
		t.Fatalf("GetPrompt failed: %v", err)
	}
}

func TestParseTimeRange(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)

	s, e, err := parseTimeRange(now, "", "", "7d")
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !e.Equal(now) || !s.Equal(now.Add(-7*24*time.Hour)) {
		t.Fatalf("unexpected 7d range: %v .. %v", s, e)
	}

	s2, e2, err := parseTimeRange(now, "2026-12-15T08:00:00", "2026-12-15T09:00:00Z", "")
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if e2.Sub(s2) != time.Hour {
		t.Fatalf("expected 1h explicit range, got %v", e2.Sub(s2))
	}

	if _, _, err := parseTimeRange(now, "", "", "bogus"); err == nil {
		t.Fatalf("expected error for invalid range")
	}
}
