//
// Copyright (C) 2023 Intel Corporation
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

package response

import "time"

type SamplePoint struct {
	Time    time.Time `json:"time"`
	Samples int64     `json:"samples"`
}

type SampleCountByFunction struct {
	Time       time.Time `json:"time"`
	Samples    int64     `json:"samples"`
	Total      int64     `json:"total"`
	Percentage float64   `json:"percentage"`
}

type ServiceOverview struct {
	Service       string    `json:"service"`
	ProfileTypes  []string  `json:"profile_types"`
	Nodes         int       `json:"nodes"`
	CPUSamples    int64     `json:"cpu_samples"`
	OffCPUUs      int64     `json:"offcpu_us"`
	AvgCpu        float64   `json:"avg_cpu"`
	MaxCpu        float64   `json:"max_cpu"`
	CurrentCpu    float64   `json:"current_cpu"`
	AvgMemory     float64   `json:"avg_memory"`
	MaxMemory     float64   `json:"max_memory"`
	CurrentMemory float64   `json:"current_memory"`
	MaxPsiCpu     float64   `json:"max_psi_cpu,omitempty"`
	MaxPsiIo      float64   `json:"max_psi_io,omitempty"`
	MaxPsiMemory  float64   `json:"max_psi_memory,omitempty"`
	LastSeen      time.Time `json:"last_seen"`
}

type MetricsSummary struct {
	AvgCpu           float64            `json:"avg_cpu"`
	MaxCpu           float64            `json:"max_cpu"`
	AvgMemory        float64            `json:"avg_memory"`
	PercentileMemory float64            `json:"percentile_memory"`
	MaxMemory        float64            `json:"max_memory"`
	ExtMetrics       map[string]float64 `json:"ext_metrics,omitempty"`
	UniqHostnames    int                `json:"uniq_hostnames,omitempty"`
	GroupedBy        *string            `json:"grouped_by,omitempty"`
	Time             *time.Time         `json:"time,omitempty"`
}

type SummaryStats struct {
	Samples       int64   `json:"samples"`
	AvgCpu        float64 `json:"avg_cpu"`
	MaxCpu        float64 `json:"max_cpu"`
	CurrentCpu    float64 `json:"current_cpu"`
	AvgMemory     float64 `json:"avg_memory"`
	MaxMemory     float64 `json:"max_memory"`
	CurrentMemory float64 `json:"current_memory"`
	Nodes         int     `json:"nodes"`
}

type MetricsCPUTrend struct {
	AvgCpu            float64 `json:"avg_cpu"`
	MaxCpu            float64 `json:"max_cpu"`
	AvgMemory         float64 `json:"avg_memory"`
	MaxMemory         float64 `json:"max_memory"`
	ComparedAvgCpu    float64 `json:"compared_avg_cpu"`
	ComparedMaxCpu    float64 `json:"compared_max_cpu"`
	ComparedAvgMemory float64 `json:"compared_avg_memory"`
	ComparedMaxMemory float64 `json:"compared_max_memory"`
}

type FilterValue struct {
	Name    string `json:"name"`
	Samples int64  `json:"samples,omitempty"`
}

type InstanceTypeCount struct {
	InstanceType  string `json:"instance_type"`
	InstanceCount int    `json:"instance_count"`
}

type ServiceMetricsSummary struct {
	MetricsSummary
	Service string `json:"service"`
}
