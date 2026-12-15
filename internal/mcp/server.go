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
	"fmt"
	"net/http"
	"strings"
	"time"

	"vihren/internal/model/request"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const serverInstructions = `Vihren is a continuous profiling platform storing CPU samples, eBPF off-CPU blocking durations (microseconds), host CPU/memory metrics, and Linux PSI (Pressure Stall Information) metrics in ClickHouse.

Recommended investigation workflow:
1. Start with get_services_overview to see active services, available profile_types ("cpu", "offcpu", "allocation"), CPU/memory health, and PSI pressure peaks.
2. Call get_profile_summary or get_metrics_timeline to correlate resource saturation or PSI pressure spikes with time windows.
3. Call get_top_functions (sort_by="self" or "total") and get_flamegraph_hot_paths to identify hotspots. Use hide_frames to prune noisy runtime/idle frames and re-normalize percentages.
4. Use get_function_sandwich to inspect callers (who triggered the hotspot) and callees (what it spends time doing), and get_function_timeline to track how a function's share changed over time.
5. Use compare_profiles to diff two time windows (or two hosts/containers/workloads) and isolate percentage-point regressions vs. improvements.

Units:
- profile_type="cpu": raw sample counts.
- profile_type="offcpu": blocking duration in microseconds (us), also provided in human-readable form.
- profile_type="allocation": bytes.`

// NewServer creates a fully configured Vihren MCP server exposing profiling tools, resources, and diagnostic prompts.
func NewServer(store Store) *mcp.Server {
	s := mcp.NewServer(
		&mcp.Implementation{
			Name:    "vihren",
			Version: "1.0.0",
		},
		&mcp.ServerOptions{
			Instructions: serverInstructions,
		},
	)

	registerTools(s, store)
	registerResources(s, store)
	registerPrompts(s)

	return s
}

// NewHTTPHandler creates a stateless Streamable HTTP MCP handler ready to be mounted at /mcp.
func NewHTTPHandler(store Store) http.Handler {
	srv := NewServer(store)
	return mcp.NewStreamableHTTPHandler(
		func(*http.Request) *mcp.Server {
			return srv
		},
		&mcp.StreamableHTTPOptions{
			Stateless: true,
		},
	)
}

func registerResources(s *mcp.Server, store Store) {
	s.AddResource(
		&mcp.Resource{
			URI:         "vihren://services",
			Name:        "services-overview",
			Title:       "Reporting Services Overview (Last 1h)",
			Description: "Live JSON fleet summary of all services reporting profiles or metrics to Vihren over the last 1 hour.",
			MIMEType:    "application/json",
		},
		func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
			end := time.Now().UTC().Truncate(time.Second)
			start := end.Add(-time.Hour)
			rows, err := store.FetchServicesOverview(ctx, request.ServicesQuery{
				TimeRangeQuery: request.TimeRangeQuery{StartTime: start, EndTime: end},
			})
			if err != nil {
				return nil, fmt.Errorf("fetch services overview: %w", err)
			}
			payload, err := json.MarshalIndent(map[string]any{
				"start_time": start.Format(time.RFC3339),
				"end_time":   end.Format(time.RFC3339),
				"services":   rows,
			}, "", "  ")
			if err != nil {
				return nil, err
			}
			return &mcp.ReadResourceResult{
				Contents: []*mcp.ResourceContents{
					{
						URI:      req.Params.URI,
						MIMEType: "application/json",
						Text:     string(payload),
					},
				},
			}, nil
		},
	)

	s.AddResource(
		&mcp.Resource{
			URI:         "vihren://storage/status",
			Name:        "storage-status",
			Title:       "ClickHouse FlameDB Storage Status",
			Description: "Live JSON snapshot of embedded ClickHouse table row counts, disk usage, compression ratios, and retention time bounds.",
			MIMEType:    "application/json",
		},
		func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
			status, err := store.FetchDBStatus(ctx)
			if err != nil {
				return nil, fmt.Errorf("fetch storage status: %w", err)
			}
			payload, err := json.MarshalIndent(status, "", "  ")
			if err != nil {
				return nil, err
			}
			return &mcp.ReadResourceResult{
				Contents: []*mcp.ResourceContents{
					{
						URI:      req.Params.URI,
						MIMEType: "application/json",
						Text:     string(payload),
					},
				},
			}, nil
		},
	)
}

func registerPrompts(s *mcp.Server) {
	s.AddPrompt(
		&mcp.Prompt{
			Name:        "investigate_cpu_spike",
			Title:       "Investigate CPU Spike",
			Description: "Step-by-step triage of high CPU usage for a service using metrics, hotspots, hot call paths, sandwich view, and function timelines.",
			Arguments: []*mcp.PromptArgument{
				{
					Name:        "service",
					Description: "Target service name to investigate (leave empty to discover from fleet overview).",
					Required:    false,
				},
				{
					Name:        "range",
					Description: "Relative time window such as 15m, 1h, 6h, 1d (default: 1h).",
					Required:    false,
				},
			},
		},
		func(_ context.Context, req *mcp.GetPromptRequest) (*mcp.GetPromptResult, error) {
			service := strings.TrimSpace(req.Params.Arguments["service"])
			rng := strings.TrimSpace(req.Params.Arguments["range"])
			if rng == "" {
				rng = "1h"
			}
			targetDesc := fmt.Sprintf("service %q", service)
			if service == "" {
				targetDesc = "the highest-CPU service (first call get_services_overview to identify it)"
			}
			text := fmt.Sprintf(`Investigate CPU usage and hotspots for %s over the last %s using Vihren's MCP tools:
1. Call get_profile_summary and get_metrics_timeline (range=%q) to check CPU avg/max, memory, and Linux PSI CPU pressure, and locate any spike window.
2. Call get_top_functions (profile_type="cpu", sort_by="self", limit=20) and get_top_functions (sort_by="total", limit=15) over the spike window (or full %s window).
3. Call get_flamegraph_hot_paths (limit=15) to see the exact call stacks responsible for the top hotspots.
4. For the top 1-2 suspicious application functions, call get_function_sandwich to identify their callers and callees, and get_function_timeline to see whether their CPU share spiked or stayed steady.
5. Summarize root causes with exact function names, call paths, percentages, and concrete optimization recommendations.`, targetDesc, rng, rng, rng)

			return &mcp.GetPromptResult{
				Description: "Guided CPU spike investigation workflow",
				Messages: []*mcp.PromptMessage{
					{
						Role:    "user",
						Content: &mcp.TextContent{Text: text},
					},
				},
			}, nil
		},
	)

	s.AddPrompt(
		&mcp.Prompt{
			Name:        "investigate_offcpu_blocking",
			Title:       "Investigate Off-CPU Blocking & Latency",
			Description: "Analyze where threads spend time blocked off-CPU (locks, futexes, epoll, disk/network I/O) alongside Linux PSI pressure.",
			Arguments: []*mcp.PromptArgument{
				{
					Name:        "service",
					Description: "Target service name to investigate.",
					Required:    true,
				},
				{
					Name:        "range",
					Description: "Relative time window such as 15m, 1h, 6h (default: 1h).",
					Required:    false,
				},
			},
		},
		func(_ context.Context, req *mcp.GetPromptRequest) (*mcp.GetPromptResult, error) {
			service := strings.TrimSpace(req.Params.Arguments["service"])
			rng := strings.TrimSpace(req.Params.Arguments["range"])
			if rng == "" {
				rng = "1h"
			}
			text := fmt.Sprintf(`Investigate off-CPU blocking and latency stalls for service %q over the last %s:
1. Call get_profile_summary (service=%q, profile_type="offcpu", range=%q) to confirm off-CPU profiles are available and check total blocked time.
2. Call get_metrics_timeline (service=%q, range=%q) to inspect Linux PSI pressure (psi.io.some, psi.io.full, psi.cpu.some, psi.memory.some).
3. Call get_top_functions (service=%q, profile_type="offcpu", sort_by="self", limit=20) — if idle wait loops (e.g. epoll_wait, runtime.netpoll, schedule) dominate, re-run with hide_frames to prune expected idle waits and surface real lock/I/O contention.
4. Call get_flamegraph_hot_paths (profile_type="offcpu") and get_function_sandwich on the top blocking application frames to see what triggers the waits.
5. Report the primary blocking causes (mutex/futex contention, disk I/O, network waits, scheduler pressure) with durations and percentages.`, service, rng, service, rng, service, rng, service)

			return &mcp.GetPromptResult{
				Description: "Guided off-CPU blocking investigation workflow",
				Messages: []*mcp.PromptMessage{
					{
						Role:    "user",
						Content: &mcp.TextContent{Text: text},
					},
				},
			}, nil
		},
	)

	s.AddPrompt(
		&mcp.Prompt{
			Name:        "compare_windows",
			Title:       "Compare Two Profiling Windows",
			Description: "Differential regression analysis comparing a baseline window against a comparison window.",
			Arguments: []*mcp.PromptArgument{
				{
					Name:        "service",
					Description: "Target service name to compare.",
					Required:    true,
				},
				{
					Name:        "profile_type",
					Description: "Profile type: cpu, offcpu, or allocation (default: cpu).",
					Required:    false,
				},
				{
					Name:        "baseline_range",
					Description: "Human description or timestamps of baseline period (e.g. '2h ago to 1h ago').",
					Required:    false,
				},
				{
					Name:        "comparison_range",
					Description: "Human description or timestamps of comparison period (e.g. 'last 1h').",
					Required:    false,
				},
			},
		},
		func(_ context.Context, req *mcp.GetPromptRequest) (*mcp.GetPromptResult, error) {
			service := strings.TrimSpace(req.Params.Arguments["service"])
			pt := strings.TrimSpace(req.Params.Arguments["profile_type"])
			if pt == "" {
				pt = "cpu"
			}
			baseDesc := strings.TrimSpace(req.Params.Arguments["baseline_range"])
			if baseDesc == "" {
				baseDesc = "the previous 1h window (2h ago to 1h ago)"
			}
			compDesc := strings.TrimSpace(req.Params.Arguments["comparison_range"])
			if compDesc == "" {
				compDesc = "the most recent 1h window"
			}
			text := fmt.Sprintf(`Run a differential profiling analysis for service %q (profile_type=%q), comparing Baseline (%s) against Comparison (%s):
1. Call compare_profiles for service %q with the resolved baseline and comparison UTC timestamps.
2. Examine top_regressions (positive percentage-point delta) and top_improvements (negative delta), as well as overall volume_change_pct.
3. For the top 2 regressed functions, call get_function_sandwich over the comparison window to inspect their callers and callees, and call get_function_timeline across both windows combined to pinpoint when the shift started.
4. Present a concise regression report highlighting newly introduced or worsened hotspots and likely root causes.`, service, pt, baseDesc, compDesc, service)

			return &mcp.GetPromptResult{
				Description: "Guided differential profile comparison workflow",
				Messages: []*mcp.PromptMessage{
					{
						Role:    "user",
						Content: &mcp.TextContent{Text: text},
					},
				},
			}, nil
		},
	)
}
