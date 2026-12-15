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

	"vihren/internal/flamegraph"
	"vihren/internal/model/request"
	"vihren/internal/model/response"
)

// Store abstracts the read-only ClickHouse queries used by the Vihren MCP server.
// *db.ChDBClient implements this interface directly.
type Store interface {
	FetchServices(ctx context.Context, params request.ServicesQuery) ([]string, error)
	FetchServicesOverview(ctx context.Context, params request.ServicesQuery) ([]response.ServiceOverview, error)
	FetchSummaryStats(ctx context.Context, params request.SummaryQuery, filterQuery string) (response.SummaryStats, error)
	FetchProfileTypes(ctx context.Context, params request.QueryMetaQuery, filterQuery string) ([]string, error)
	FetchFieldValues(ctx context.Context, field string, params request.QueryMetaQuery, filterQuery string) ([]string, error)
	FetchSampleCount(ctx context.Context, params request.QueryMetaQuery, filterQuery string) ([]response.SamplePoint, error)
	FetchFunctionTimeline(ctx context.Context, params request.QueryMetaQuery, filterQuery string) ([]response.SampleCountByFunction, error)
	FetchMetricsGraph(ctx context.Context, params request.MetricsSummaryQuery, filterQuery string) ([]response.MetricsSummary, error)
	FetchDBStatus(ctx context.Context) (response.DBStatus, error)
	GetTopFrames(ctx context.Context, params request.FlameGraphQuery, filterQuery string) (*flamegraph.Graph, error)
}
