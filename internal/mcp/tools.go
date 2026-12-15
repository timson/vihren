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
	"fmt"
	"math"
	"strings"
	"time"

	"vihren/internal/flamegraph"
	"vihren/internal/model/request"
	"vihren/internal/model/response"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/sync/errgroup"
)

func boolPtr(v bool) *bool { return &v }

func readOnlyAnnotations(title string) *mcp.ToolAnnotations {
	return &mcp.ToolAnnotations{
		Title:           title,
		ReadOnlyHint:    true,
		IdempotentHint:  true,
		DestructiveHint: boolPtr(false),
		OpenWorldHint:   boolPtr(false),
	}
}

// Common time-range and filter inputs shared across profiling tools.

type TimeRangeInput struct {
	Range     string `json:"range,omitempty" jsonschema:"Relative time window ending at end_time (or now), e.g. 15m, 1h, 6h, 1d, 7d. Defaults to 1h when start_time is omitted."`
	StartTime string `json:"start_time,omitempty" jsonschema:"Explicit UTC start timestamp (RFC3339 or YYYY-MM-DDTHH:MM:SS). Overrides range."`
	EndTime   string `json:"end_time,omitempty" jsonschema:"Explicit UTC end timestamp (RFC3339 or YYYY-MM-DDTHH:MM:SS). Defaults to now."`
}

type FiltersInput struct {
	Namespaces    []string `json:"namespaces,omitempty" jsonschema:"Optional list of Kubernetes namespaces to filter by."`
	Hostnames     []string `json:"hostnames,omitempty" jsonschema:"Optional list of hostnames to filter by."`
	Containers    []string `json:"containers,omitempty" jsonschema:"Optional list of container names to filter by."`
	Workloads     []string `json:"workloads,omitempty" jsonschema:"Optional list of workload / container env names to filter by."`
	InstanceTypes []string `json:"instance_types,omitempty" jsonschema:"Optional list of instance types to filter by."`
}

func (f FiltersInput) toRequest() request.FiltersQuery {
	return request.FiltersQuery{
		Namespace:     f.Namespaces,
		HostName:      f.Hostnames,
		ContainerName: f.Containers,
		Workload:      f.Workloads,
		InstanceType:  f.InstanceTypes,
	}
}

func fetchBuiltFlamegraph(
	ctx context.Context,
	store Store,
	service, profileType string,
	start, end time.Time,
	filters FiltersInput,
	stacksNum int,
	hideFrames []string,
) (int64, []flamegraph.ResponseFrame, map[string]float64, error) {
	if stacksNum <= 0 {
		stacksNum = defaultStacksNum
	}
	fgParams := request.FlameGraphQuery{
		TimeRangeQuery: request.TimeRangeQuery{StartTime: start, EndTime: end},
		FiltersQuery:   filters.toRequest(),
		Service:        service,
		ProfileType:    request.NormalizeProfileType(profileType),
		StacksNum:      stacksNum,
		Sample:         1,
		Resolution:     "multi",
		Format:         "flamegraph",
	}
	graph, err := store.GetTopFrames(ctx, fgParams, "")
	if err != nil {
		return 0, nil, nil, err
	}
	total, children := graph.BuildFlameGraph()
	runtimes := map[string]float64{}
	if total > 0 {
		for k, v := range flamegraph.CalcRuntimesDistribution(graph) {
			if !math.IsNaN(v) && !math.IsInf(v, 0) {
				runtimes[k] = roundPct(v * 100)
			}
		}
	}
	if len(hideFrames) > 0 {
		total, children = pruneFrames(total, children, hideFrames)
	}
	return total, children, runtimes, nil
}

func registerTools(s *mcp.Server, store Store) {
	registerServicesOverviewTool(s, store)
	registerProfileSummaryTool(s, store)
	registerFilterValuesTool(s, store)
	registerTopFunctionsTool(s, store)
	registerHotPathsTool(s, store)
	registerFunctionSandwichTool(s, store)
	registerCompareProfilesTool(s, store)
	registerFunctionTimelineTool(s, store)
	registerMetricsTimelineTool(s, store)
	registerSampleVolumeTimelineTool(s, store)
	registerStorageStatusTool(s, store)
}

// 1. get_services_overview

type ServicesOverviewInput struct {
	TimeRangeInput
}

type ServicesOverviewOutput struct {
	StartTime string                     `json:"start_time"`
	EndTime   string                     `json:"end_time"`
	Count     int                        `json:"count"`
	Services  []response.ServiceOverview `json:"services"`
}

func registerServicesOverviewTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_services_overview",
		Description: "List all active services reporting profiles or metrics in Vihren along with node counts, CPU/memory avg & max, CPU samples, off-CPU microseconds, available profile types (cpu, offcpu, allocation), Linux PSI pressure peaks, and last_seen timestamps.",
		Annotations: readOnlyAnnotations("Services Fleet Overview"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in ServicesOverviewInput) (*mcp.CallToolResult, ServicesOverviewOutput, error) {
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, ServicesOverviewOutput{}, err
		}
		rows, err := store.FetchServicesOverview(ctx, request.ServicesQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: start, EndTime: end},
		})
		if err != nil {
			return nil, ServicesOverviewOutput{}, err
		}
		if rows == nil {
			rows = []response.ServiceOverview{}
		}
		return nil, ServicesOverviewOutput{
			StartTime: start.Format(time.RFC3339),
			EndTime:   end.Format(time.RFC3339),
			Count:     len(rows),
			Services:  rows,
		}, nil
	})
}

// 2. get_profile_summary

type ProfileSummaryInput struct {
	Service     string `json:"service" jsonschema:"Target service name (required)."`
	ProfileType string `json:"profile_type,omitempty" jsonschema:"Profile type: cpu (default), offcpu, or allocation."`
	TimeRangeInput
	FiltersInput
}

type ProfileSummaryOutput struct {
	Service               string   `json:"service"`
	ProfileType           string   `json:"profile_type"`
	Unit                  string   `json:"unit"`
	AvailableProfileTypes []string `json:"available_profile_types"`
	StartTime             string   `json:"start_time"`
	EndTime               string   `json:"end_time"`
	TotalVolume           int64    `json:"total_volume"`
	TotalVolumeFormatted  string   `json:"total_volume_formatted"`
	Nodes                 int      `json:"nodes"`
	AvgCPU                float64  `json:"avg_cpu"`
	MaxCPU                float64  `json:"max_cpu"`
	CurrentCPU            float64  `json:"current_cpu"`
	AvgMemory             float64  `json:"avg_memory"`
	MaxMemory             float64  `json:"max_memory"`
	CurrentMemory         float64  `json:"current_memory"`
}

func registerProfileSummaryTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_profile_summary",
		Description: "Get summary KPIs for a service over a time range: total sample count or off-CPU blocking time, active node count, CPU & memory avg/max/current percentages, and all available profile types for the service.",
		Annotations: readOnlyAnnotations("Profile Summary"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in ProfileSummaryInput) (*mcp.CallToolResult, ProfileSummaryOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, ProfileSummaryOutput{}, fmt.Errorf("service is required")
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, ProfileSummaryOutput{}, err
		}
		pt := request.NormalizeProfileType(in.ProfileType)
		tr := request.TimeRangeQuery{StartTime: start, EndTime: end}
		fq := in.toRequest()

		var (
			stats response.SummaryStats
			types []string
			eg    errgroup.Group
		)
		eg.Go(func() error {
			var sErr error
			stats, sErr = store.FetchSummaryStats(ctx, request.SummaryQuery{
				TimeRangeQuery: tr,
				FiltersQuery:   fq,
				Service:        service,
				ProfileType:    pt,
			}, "")
			return sErr
		})
		eg.Go(func() error {
			var tErr error
			types, tErr = store.FetchProfileTypes(ctx, request.QueryMetaQuery{
				TimeRangeQuery: tr,
				FiltersQuery:   fq,
				Service:        service,
			}, "")
			return tErr
		})
		if err := eg.Wait(); err != nil {
			return nil, ProfileSummaryOutput{}, err
		}
		if len(types) == 0 {
			types = []string{"cpu"}
		}

		return nil, ProfileSummaryOutput{
			Service:               service,
			ProfileType:           pt,
			Unit:                  response.ProfileUnit(pt),
			AvailableProfileTypes: types,
			StartTime:             start.Format(time.RFC3339),
			EndTime:               end.Format(time.RFC3339),
			TotalVolume:           stats.Samples,
			TotalVolumeFormatted:  formatProfileValue(stats.Samples, pt),
			Nodes:                 stats.Nodes,
			AvgCPU:                roundPct(stats.AvgCpu),
			MaxCPU:                roundPct(stats.MaxCpu),
			CurrentCPU:            roundPct(stats.CurrentCpu),
			AvgMemory:             roundPct(stats.AvgMemory),
			MaxMemory:             roundPct(stats.MaxMemory),
			CurrentMemory:         roundPct(stats.CurrentMemory),
		}, nil
	})
}

// 3. list_filter_values

type ListFilterValuesInput struct {
	Service     string `json:"service" jsonschema:"Target service name (required)."`
	Field       string `json:"field" jsonschema:"Filter dimension to list: namespace, hostname, container, workload, instance_type, or profile_type."`
	ProfileType string `json:"profile_type,omitempty" jsonschema:"Profile type scope (default: cpu). Ignored when field=profile_type."`
	TimeRangeInput
	FiltersInput
}

type ListFilterValuesOutput struct {
	Service   string   `json:"service"`
	Field     string   `json:"field"`
	StartTime string   `json:"start_time"`
	EndTime   string   `json:"end_time"`
	Values    []string `json:"values"`
}

func registerFilterValuesTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "list_filter_values",
		Description: "Discover available filter values (hostname, container, workload, instance_type, or profile_type) for a service and time range so you can scope subsequent profiling queries.",
		Annotations: readOnlyAnnotations("List Filter Values"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in ListFilterValuesInput) (*mcp.CallToolResult, ListFilterValuesOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, ListFilterValuesOutput{}, fmt.Errorf("service is required")
		}
		field := strings.ToLower(strings.TrimSpace(in.Field))
		colMap := map[string]string{
			"namespace":     "Namespace",
			"hostname":      "HostName",
			"container":     "ContainerName",
			"workload":      "ContainerEnvName",
			"instance_type": "InstanceType",
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, ListFilterValuesOutput{}, err
		}

		q := request.QueryMetaQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: start, EndTime: end},
			FiltersQuery:   in.toRequest(),
			Service:        service,
			ProfileType:    request.NormalizeProfileType(in.ProfileType),
		}

		var values []string
		if field == "profile_type" {
			values, err = store.FetchProfileTypes(ctx, q, "")
		} else if col, ok := colMap[field]; ok {
			values, err = store.FetchFieldValues(ctx, col, q, "")
		} else {
			return nil, ListFilterValuesOutput{}, fmt.Errorf("unsupported field %q: expected namespace, hostname, container, workload, instance_type, or profile_type", in.Field)
		}
		if err != nil {
			return nil, ListFilterValuesOutput{}, err
		}
		if values == nil {
			values = []string{}
		}
		return nil, ListFilterValuesOutput{
			Service:   service,
			Field:     field,
			StartTime: start.Format(time.RFC3339),
			EndTime:   end.Format(time.RFC3339),
			Values:    values,
		}, nil
	})
}

// 4. get_top_functions

type TopFunctionsInput struct {
	Service     string   `json:"service" jsonschema:"Target service name (required)."`
	ProfileType string   `json:"profile_type,omitempty" jsonschema:"Profile type: cpu (default), offcpu, or allocation."`
	SortBy      string   `json:"sort_by,omitempty" jsonschema:"Sort functions by self (default, exclusive time on-CPU/blocked) or total (inclusive time including callees)."`
	Search      string   `json:"search,omitempty" jsonschema:"Optional case-insensitive substring or regex filter on function name."`
	UseRegex    bool     `json:"use_regex,omitempty" jsonschema:"Interpret search as a Go regular expression when true."`
	Runtime     string   `json:"runtime,omitempty" jsonschema:"Optional runtime/language filter, e.g. Go, Python, Rust, C++, Kernel, Java, NodeJS."`
	HideFrames  []string `json:"hide_frames,omitempty" jsonschema:"Optional frame name patterns to prune from the flamegraph and re-normalize remaining percentages (e.g. ['ep_poll', 'runtime.netpoll'])."`
	Limit       int      `json:"limit,omitempty" jsonschema:"Maximum number of functions to return (default 25, max 200)."`
	TimeRangeInput
	FiltersInput
}

type TopFunctionsOutput struct {
	Service              string             `json:"service"`
	ProfileType          string             `json:"profile_type"`
	Unit                 string             `json:"unit"`
	StartTime            string             `json:"start_time"`
	EndTime              string             `json:"end_time"`
	TotalVolume          int64              `json:"total_volume"`
	TotalVolumeFormatted string             `json:"total_volume_formatted"`
	RuntimeDistribution  map[string]float64 `json:"runtime_distribution_pct"`
	MatchedFunctions     int                `json:"matched_functions"`
	Functions            []FunctionStat     `json:"functions"`
}

func registerTopFunctionsTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_top_functions",
		Description: "Return the top CPU, off-CPU, or allocation hotspot functions for a service, including self and inclusive total values, percentages, language/runtime breakdown, optional regex/runtime filtering, and frame hiding with re-normalization.",
		Annotations: readOnlyAnnotations("Top Hotspot Functions"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in TopFunctionsInput) (*mcp.CallToolResult, TopFunctionsOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, TopFunctionsOutput{}, fmt.Errorf("service is required")
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, TopFunctionsOutput{}, err
		}
		pt := request.NormalizeProfileType(in.ProfileType)
		total, children, runtimes, err := fetchBuiltFlamegraph(ctx, store, service, pt, start, end, in.FiltersInput, defaultStacksNum, in.HideFrames)
		if err != nil {
			return nil, TopFunctionsOutput{}, err
		}
		rows, matched, err := computeTopFunctions(total, children, TopFunctionsOptions{
			ProfileType: pt,
			SortBy:      in.SortBy,
			Search:      in.Search,
			UseRegex:    in.UseRegex,
			Runtime:     in.Runtime,
			Limit:       in.Limit,
		})
		if err != nil {
			return nil, TopFunctionsOutput{}, err
		}
		return nil, TopFunctionsOutput{
			Service:              service,
			ProfileType:          pt,
			Unit:                 response.ProfileUnit(pt),
			StartTime:            start.Format(time.RFC3339),
			EndTime:              end.Format(time.RFC3339),
			TotalVolume:          total,
			TotalVolumeFormatted: formatProfileValue(total, pt),
			RuntimeDistribution:  runtimes,
			MatchedFunctions:     matched,
			Functions:            rows,
		}, nil
	})
}

// 5. get_flamegraph_hot_paths

type HotPathsInput struct {
	Service       string   `json:"service" jsonschema:"Target service name (required)."`
	ProfileType   string   `json:"profile_type,omitempty" jsonschema:"Profile type: cpu (default), offcpu, or allocation."`
	FocusFunction string   `json:"focus_function,omitempty" jsonschema:"Optional substring to restrict returned hot call paths to stacks passing through this function."`
	Runtime       string   `json:"runtime,omitempty" jsonschema:"Optional leaf runtime/language filter (e.g. Go, Python, Rust, Kernel)."`
	HideFrames    []string `json:"hide_frames,omitempty" jsonschema:"Optional frame name patterns to prune and re-normalize."`
	Limit         int      `json:"limit,omitempty" jsonschema:"Maximum number of hot call paths to return (default 20, max 100)."`
	MaxDepth      int      `json:"max_depth,omitempty" jsonschema:"Maximum stack frames per path before middle frames are elided (default 64)."`
	TimeRangeInput
	FiltersInput
}

type HotPathsOutput struct {
	Service              string    `json:"service"`
	ProfileType          string    `json:"profile_type"`
	Unit                 string    `json:"unit"`
	StartTime            string    `json:"start_time"`
	EndTime              string    `json:"end_time"`
	TotalVolume          int64     `json:"total_volume"`
	TotalVolumeFormatted string    `json:"total_volume_formatted"`
	HotPaths             []HotPath `json:"hot_paths"`
}

func registerHotPathsTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_flamegraph_hot_paths",
		Description: "Extract the hottest full call stacks (root -> ... -> leaf) from a service's flamegraph, ranked by self weight. Optionally focus on stacks passing through a specific function or prune noisy frames.",
		Annotations: readOnlyAnnotations("Flamegraph Hot Call Paths"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in HotPathsInput) (*mcp.CallToolResult, HotPathsOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, HotPathsOutput{}, fmt.Errorf("service is required")
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, HotPathsOutput{}, err
		}
		pt := request.NormalizeProfileType(in.ProfileType)
		total, children, _, err := fetchBuiltFlamegraph(ctx, store, service, pt, start, end, in.FiltersInput, defaultStacksNum, in.HideFrames)
		if err != nil {
			return nil, HotPathsOutput{}, err
		}
		paths := computeHotPaths(total, children, HotPathsOptions{
			ProfileType:   pt,
			FocusFunction: in.FocusFunction,
			Runtime:       in.Runtime,
			Limit:         in.Limit,
			MaxDepth:      in.MaxDepth,
		})
		return nil, HotPathsOutput{
			Service:              service,
			ProfileType:          pt,
			Unit:                 response.ProfileUnit(pt),
			StartTime:            start.Format(time.RFC3339),
			EndTime:              end.Format(time.RFC3339),
			TotalVolume:          total,
			TotalVolumeFormatted: formatProfileValue(total, pt),
			HotPaths:             paths,
		}, nil
	})
}

// 6. get_function_sandwich

type FunctionSandwichInput struct {
	Service      string   `json:"service" jsonschema:"Target service name (required)."`
	FunctionName string   `json:"function_name" jsonschema:"Function name to inspect (exact match preferred, falls back to case-insensitive substring match)."`
	ProfileType  string   `json:"profile_type,omitempty" jsonschema:"Profile type: cpu (default), offcpu, or allocation."`
	HideFrames   []string `json:"hide_frames,omitempty" jsonschema:"Optional frame name patterns to prune and re-normalize."`
	Limit        int      `json:"limit,omitempty" jsonschema:"Maximum callers and callees to return (default 15, max 100)."`
	TimeRangeInput
	FiltersInput
}

type FunctionSandwichOutput struct {
	Service              string         `json:"service"`
	ProfileType          string         `json:"profile_type"`
	Unit                 string         `json:"unit"`
	StartTime            string         `json:"start_time"`
	EndTime              string         `json:"end_time"`
	TotalVolume          int64          `json:"total_volume"`
	TotalVolumeFormatted string         `json:"total_volume_formatted"`
	Sandwich             SandwichResult `json:"sandwich"`
}

func registerFunctionSandwichTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_function_sandwich",
		Description: "Inspect a function's callers (who invokes it) and callees (what it spends time calling) across all call stacks in the flamegraph, with shares of both the focused function and the overall profile.",
		Annotations: readOnlyAnnotations("Function Sandwich (Callers & Callees)"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in FunctionSandwichInput) (*mcp.CallToolResult, FunctionSandwichOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, FunctionSandwichOutput{}, fmt.Errorf("service is required")
		}
		fn := strings.TrimSpace(in.FunctionName)
		if fn == "" {
			return nil, FunctionSandwichOutput{}, fmt.Errorf("function_name is required")
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, FunctionSandwichOutput{}, err
		}
		pt := request.NormalizeProfileType(in.ProfileType)
		total, children, _, err := fetchBuiltFlamegraph(ctx, store, service, pt, start, end, in.FiltersInput, defaultStacksNum, in.HideFrames)
		if err != nil {
			return nil, FunctionSandwichOutput{}, err
		}
		sw := computeSandwich(total, children, fn, pt, in.Limit)
		return nil, FunctionSandwichOutput{
			Service:              service,
			ProfileType:          pt,
			Unit:                 response.ProfileUnit(pt),
			StartTime:            start.Format(time.RFC3339),
			EndTime:              end.Format(time.RFC3339),
			TotalVolume:          total,
			TotalVolumeFormatted: formatProfileValue(total, pt),
			Sandwich:             sw,
		}, nil
	})
}

// 7. compare_profiles

type CompareProfilesInput struct {
	Service        string       `json:"service" jsonschema:"Target service name (required)."`
	ProfileType    string       `json:"profile_type,omitempty" jsonschema:"Profile type: cpu (default), offcpu, or allocation."`
	BaselineStart  string       `json:"baseline_start,omitempty" jsonschema:"Baseline (A) UTC start time (RFC3339 or YYYY-MM-DDTHH:MM:SS). Defaults to 2h ago."`
	BaselineEnd    string       `json:"baseline_end,omitempty" jsonschema:"Baseline (A) UTC end time. Defaults to 1h ago."`
	CompStart      string       `json:"comparison_start,omitempty" jsonschema:"Comparison (B) UTC start time. Defaults to 1h ago."`
	CompEnd        string       `json:"comparison_end,omitempty" jsonschema:"Comparison (B) UTC end time. Defaults to now."`
	BaselineFilter FiltersInput `json:"baseline_filters,omitempty" jsonschema:"Optional filters scoped to Baseline (A), e.g. compare host A vs host B."`
	CompFilter     FiltersInput `json:"comparison_filters,omitempty" jsonschema:"Optional filters scoped to Comparison (B)."`
	HideFrames     []string     `json:"hide_frames,omitempty" jsonschema:"Optional frame name patterns to prune from both profiles before normalizing."`
	SortBy         string       `json:"sort_by,omitempty" jsonschema:"Rank deltas by self (default) or total inclusive percentage-point change."`
	MinAbsDeltaPct float64      `json:"min_abs_delta_pct,omitempty" jsonschema:"Minimum absolute percentage-point delta to include (default 0.05)."`
	Limit          int          `json:"limit,omitempty" jsonschema:"Maximum regressions and improvements to return (default 20, max 100)."`
}

type CompareProfilesOutput struct {
	Service         string             `json:"service"`
	ProfileType     string             `json:"profile_type"`
	Unit            string             `json:"unit"`
	BaselineStart   string             `json:"baseline_start"`
	BaselineEnd     string             `json:"baseline_end"`
	ComparisonStart string             `json:"comparison_start"`
	ComparisonEnd   string             `json:"comparison_end"`
	Diff            ProfileDiffSummary `json:"diff"`
}

func registerCompareProfilesTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "compare_profiles",
		Description: "Differential profiling between a Baseline (A) and Comparison (B) window and/or filter set (e.g., before vs. after deployment, or host A vs. host B). Normalizes both profiles to 100% and returns top regressions, improvements, new/removed functions, and volume change.",
		Annotations: readOnlyAnnotations("Compare / Diff Profiles"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in CompareProfilesInput) (*mcp.CallToolResult, CompareProfilesOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, CompareProfilesOutput{}, fmt.Errorf("service is required")
		}
		now := time.Now().UTC().Truncate(time.Second)

		compStart, compEnd, err := parseTimeRange(now, in.CompStart, in.CompEnd, "1h")
		if err != nil {
			return nil, CompareProfilesOutput{}, fmt.Errorf("comparison window: %w", err)
		}
		windowDur := compEnd.Sub(compStart)
		if windowDur <= 0 {
			windowDur = time.Hour
		}

		var baseStart, baseEnd time.Time
		if strings.TrimSpace(in.BaselineStart) == "" && strings.TrimSpace(in.BaselineEnd) == "" {
			baseEnd = compStart
			baseStart = compStart.Add(-windowDur)
		} else {
			baseStart, baseEnd, err = parseTimeRange(compStart, in.BaselineStart, in.BaselineEnd, "")
			if err != nil {
				return nil, CompareProfilesOutput{}, fmt.Errorf("baseline window: %w", err)
			}
		}

		pt := request.NormalizeProfileType(in.ProfileType)
		var (
			baseTotal, compTotal       int64
			baseChildren, compChildren []flamegraph.ResponseFrame
			eg                         errgroup.Group
		)
		eg.Go(func() error {
			var bErr error
			baseTotal, baseChildren, _, bErr = fetchBuiltFlamegraph(ctx, store, service, pt, baseStart, baseEnd, in.BaselineFilter, defaultStacksNum, in.HideFrames)
			return bErr
		})
		eg.Go(func() error {
			var cErr error
			compTotal, compChildren, _, cErr = fetchBuiltFlamegraph(ctx, store, service, pt, compStart, compEnd, in.CompFilter, defaultStacksNum, in.HideFrames)
			return cErr
		})
		if err := eg.Wait(); err != nil {
			return nil, CompareProfilesOutput{}, err
		}

		diff := computeProfileDiff(baseTotal, baseChildren, compTotal, compChildren, pt, in.SortBy, in.MinAbsDeltaPct, in.Limit)
		return nil, CompareProfilesOutput{
			Service:         service,
			ProfileType:     pt,
			Unit:            response.ProfileUnit(pt),
			BaselineStart:   baseStart.Format(time.RFC3339),
			BaselineEnd:     baseEnd.Format(time.RFC3339),
			ComparisonStart: compStart.Format(time.RFC3339),
			ComparisonEnd:   compEnd.Format(time.RFC3339),
			Diff:            diff,
		}, nil
	})
}

// 8. get_function_timeline

type FunctionTimelineInput struct {
	Service      string `json:"service" jsonschema:"Target service name (required)."`
	FunctionName string `json:"function_name" jsonschema:"Exact function name (as shown in top functions or flamegraph) to track over time."`
	ProfileType  string `json:"profile_type,omitempty" jsonschema:"Profile type: cpu (default), offcpu, or allocation."`
	Interval     string `json:"interval,omitempty" jsonschema:"Optional bucket interval, e.g. '1 minute', '5 minute', '1 hour'. Auto-selected when omitted."`
	TimeRangeInput
	FiltersInput
}

type FunctionTimelineOutput struct {
	Service       string                           `json:"service"`
	FunctionName  string                           `json:"function_name"`
	ProfileType   string                           `json:"profile_type"`
	Unit          string                           `json:"unit"`
	StartTime     string                           `json:"start_time"`
	EndTime       string                           `json:"end_time"`
	PeakPct       float64                          `json:"peak_pct"`
	AvgPct        float64                          `json:"avg_pct"`
	NonZeroPoints int                              `json:"non_zero_points"`
	Points        []response.SampleCountByFunction `json:"points"`
}

func registerFunctionTimelineTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_function_timeline",
		Description: "Track a specific function's share (% of total profile) and sample/off-CPU volume over time buckets to spot when a regression or spike started.",
		Annotations: readOnlyAnnotations("Function Share Over Time"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in FunctionTimelineInput) (*mcp.CallToolResult, FunctionTimelineOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, FunctionTimelineOutput{}, fmt.Errorf("service is required")
		}
		fn := strings.TrimSpace(in.FunctionName)
		if fn == "" {
			return nil, FunctionTimelineOutput{}, fmt.Errorf("function_name is required")
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, FunctionTimelineOutput{}, err
		}
		pt := request.NormalizeProfileType(in.ProfileType)
		pts, err := store.FetchFunctionTimeline(ctx, request.QueryMetaQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: start, EndTime: end},
			FiltersQuery:   in.toRequest(),
			Service:        service,
			ProfileType:    pt,
			FunctionName:   fn,
			Interval:       strings.TrimSpace(in.Interval),
			LookupTarget:   "function_timeline",
		}, "")
		if err != nil {
			return nil, FunctionTimelineOutput{}, err
		}
		if pts == nil {
			pts = []response.SampleCountByFunction{}
		}

		var peakPct, sumPct float64
		var activeBuckets, nonZero int
		for i := range pts {
			pts[i].Percentage = roundPct(pts[i].Percentage)
			if pts[i].Percentage > peakPct {
				peakPct = pts[i].Percentage
			}
			if pts[i].Total > 0 {
				sumPct += pts[i].Percentage
				activeBuckets++
			}
			if pts[i].Samples > 0 {
				nonZero++
			}
		}
		var avgPct float64
		if activeBuckets > 0 {
			avgPct = roundPct(sumPct / float64(activeBuckets))
		}

		return nil, FunctionTimelineOutput{
			Service:       service,
			FunctionName:  fn,
			ProfileType:   pt,
			Unit:          response.ProfileUnit(pt),
			StartTime:     start.Format(time.RFC3339),
			EndTime:       end.Format(time.RFC3339),
			PeakPct:       peakPct,
			AvgPct:        avgPct,
			NonZeroPoints: nonZero,
			Points:        pts,
		}, nil
	})
}

// 9. get_metrics_timeline

type MetricsTimelineInput struct {
	Service       string   `json:"service" jsonschema:"Target service name (required)."`
	Hostnames     []string `json:"hostnames,omitempty" jsonschema:"Optional list of hostnames to filter metrics by."`
	InstanceTypes []string `json:"instance_types,omitempty" jsonschema:"Optional list of instance types to filter metrics by."`
	Interval      string   `json:"interval,omitempty" jsonschema:"Optional bucket interval, e.g. '1 minute', '5 minute', '1 hour'."`
	Percentile    int      `json:"percentile,omitempty" jsonschema:"Memory percentile to compute (default 90)."`
	TimeRangeInput
}

type MetricsTimelineSummary struct {
	AvgCPU        float64            `json:"avg_cpu"`
	MaxCPU        float64            `json:"max_cpu"`
	AvgMemory     float64            `json:"avg_memory"`
	MaxMemory     float64            `json:"max_memory"`
	PeakPSIMetric map[string]float64 `json:"peak_psi_metrics,omitempty"`
}

type MetricsTimelineOutput struct {
	Service   string                    `json:"service"`
	StartTime string                    `json:"start_time"`
	EndTime   string                    `json:"end_time"`
	Summary   MetricsTimelineSummary    `json:"summary"`
	Points    []response.MetricsSummary `json:"points"`
}

func registerMetricsTimelineTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_metrics_timeline",
		Description: "Fetch host CPU, memory, and Linux PSI pressure (psi.cpu.some, psi.io.some, psi.io.full, psi.memory.some, psi.memory.full) time series and summary peaks for a service.",
		Annotations: readOnlyAnnotations("Host Metrics & Linux PSI Timeline"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in MetricsTimelineInput) (*mcp.CallToolResult, MetricsTimelineOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, MetricsTimelineOutput{}, fmt.Errorf("service is required")
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, MetricsTimelineOutput{}, err
		}
		pct := in.Percentile
		if pct <= 0 || pct > 100 {
			pct = 90
		}
		pts, err := store.FetchMetricsGraph(ctx, request.MetricsSummaryQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: start, EndTime: end},
			MetricsFiltersQuery: request.MetricsFiltersQuery{
				HostName:     in.Hostnames,
				InstanceType: in.InstanceTypes,
			},
			Service:    service,
			Percentile: pct,
			Interval:   strings.TrimSpace(in.Interval),
		}, "")
		if err != nil {
			return nil, MetricsTimelineOutput{}, err
		}
		if pts == nil {
			pts = []response.MetricsSummary{}
		}

		var sumCPU, maxCPU, sumMem, maxMem float64
		peakPSI := map[string]float64{}
		for i := range pts {
			pts[i].AvgCpu = roundPct(pts[i].AvgCpu)
			pts[i].MaxCpu = roundPct(pts[i].MaxCpu)
			pts[i].AvgMemory = roundPct(pts[i].AvgMemory)
			pts[i].MaxMemory = roundPct(pts[i].MaxMemory)
			pts[i].PercentileMemory = roundPct(pts[i].PercentileMemory)
			sumCPU += pts[i].AvgCpu
			if pts[i].MaxCpu > maxCPU {
				maxCPU = pts[i].MaxCpu
			}
			sumMem += pts[i].AvgMemory
			if pts[i].MaxMemory > maxMem {
				maxMem = pts[i].MaxMemory
			}
			for k, v := range pts[i].ExtMetrics {
				rv := roundPct(v)
				pts[i].ExtMetrics[k] = rv
				if rv > peakPSI[k] {
					peakPSI[k] = rv
				}
			}
		}

		var avgCPU, avgMem float64
		if len(pts) > 0 {
			avgCPU = roundPct(sumCPU / float64(len(pts)))
			avgMem = roundPct(sumMem / float64(len(pts)))
		}

		return nil, MetricsTimelineOutput{
			Service:   service,
			StartTime: start.Format(time.RFC3339),
			EndTime:   end.Format(time.RFC3339),
			Summary: MetricsTimelineSummary{
				AvgCPU:        avgCPU,
				MaxCPU:        maxCPU,
				AvgMemory:     avgMem,
				MaxMemory:     maxMem,
				PeakPSIMetric: peakPSI,
			},
			Points: pts,
		}, nil
	})
}

// 10. get_sample_volume_timeline

type SampleVolumeTimelineInput struct {
	Service     string `json:"service" jsonschema:"Target service name (required)."`
	ProfileType string `json:"profile_type,omitempty" jsonschema:"Profile type: cpu (default), offcpu, or allocation."`
	Interval    string `json:"interval,omitempty" jsonschema:"Optional bucket interval, e.g. '1 minute', '5 minute', '1 hour'."`
	TimeRangeInput
	FiltersInput
}

type SampleVolumeTimelineOutput struct {
	Service              string                 `json:"service"`
	ProfileType          string                 `json:"profile_type"`
	Unit                 string                 `json:"unit"`
	StartTime            string                 `json:"start_time"`
	EndTime              string                 `json:"end_time"`
	TotalVolume          int64                  `json:"total_volume"`
	TotalVolumeFormatted string                 `json:"total_volume_formatted"`
	Points               []response.SamplePoint `json:"points"`
}

func registerSampleVolumeTimelineTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_sample_volume_timeline",
		Description: "Fetch profiling sample count (or off-CPU total duration) over time buckets for a service to verify profiling coverage, detect collection gaps, or correlate load surges.",
		Annotations: readOnlyAnnotations("Profile Volume Timeline"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in SampleVolumeTimelineInput) (*mcp.CallToolResult, SampleVolumeTimelineOutput, error) {
		service := strings.TrimSpace(in.Service)
		if service == "" {
			return nil, SampleVolumeTimelineOutput{}, fmt.Errorf("service is required")
		}
		start, end, err := parseTimeRange(time.Now(), in.StartTime, in.EndTime, in.Range)
		if err != nil {
			return nil, SampleVolumeTimelineOutput{}, err
		}
		pt := request.NormalizeProfileType(in.ProfileType)
		pts, err := store.FetchSampleCount(ctx, request.QueryMetaQuery{
			TimeRangeQuery: request.TimeRangeQuery{StartTime: start, EndTime: end},
			FiltersQuery:   in.toRequest(),
			Service:        service,
			ProfileType:    pt,
			Interval:       strings.TrimSpace(in.Interval),
			LookupTarget:   "samples",
		}, "")
		if err != nil {
			return nil, SampleVolumeTimelineOutput{}, err
		}
		if pts == nil {
			pts = []response.SamplePoint{}
		}
		var total int64
		for _, p := range pts {
			total += p.Samples
		}
		return nil, SampleVolumeTimelineOutput{
			Service:              service,
			ProfileType:          pt,
			Unit:                 response.ProfileUnit(pt),
			StartTime:            start.Format(time.RFC3339),
			EndTime:              end.Format(time.RFC3339),
			TotalVolume:          total,
			TotalVolumeFormatted: formatProfileValue(total, pt),
			Points:               pts,
		}, nil
	})
}

// 11. get_storage_status

type StorageStatusInput struct{}

func registerStorageStatusTool(s *mcp.Server, store Store) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_storage_status",
		Description: "Inspect embedded ClickHouse (flamedb) storage status: table row counts, on-disk vs. uncompressed bytes, compression ratios, and min/max timestamp retention bounds.",
		Annotations: readOnlyAnnotations("ClickHouse Storage Status"),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, _ StorageStatusInput) (*mcp.CallToolResult, response.DBStatus, error) {
		status, err := store.FetchDBStatus(ctx)
		if err != nil {
			return nil, response.DBStatus{}, err
		}
		return nil, status, nil
	})
}
