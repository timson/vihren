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

package db

import "time"

type StackRecord struct {
	Timestamp        time.Time
	Service          string
	ProfileType      string
	InstanceType     string
	Namespace        string
	ContainerEnvName string
	HostName         string
	ContainerName    string
	NumSamples       int64
	CallStackHash    int64
	CallStackName    string
	CallStackParent  int64
}

type MetricRecord struct {
	Timestamp                time.Time
	Service                  string
	InstanceType             string
	HostName                 string
	CPUAverageUsedPercent    float64
	MemoryAverageUsedPercent float64
	ExtMetrics               map[string]float64
}

type ProfileBlock struct {
	Stacks    []StackRecord
	Metrics   *MetricRecord
	Timestamp time.Time
}
