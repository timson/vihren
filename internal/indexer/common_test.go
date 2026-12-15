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

package indexer

import "testing"

func TestStripPodName(t *testing.T) {
	tests := []struct {
		name string
		pod  string
		want string
	}{
		{
			name: "deployment with number in name and modern k8s safe-alnum RS hash",
			pod:  "xdr-st-12345-xql-engine-6d8f9b7k4p-xk2p9",
			want: "xdr-st-12345-xql-engine",
		},
		{
			name: "deployment with number in name and hex RS hash",
			pod:  "xdr-st-987654-xql-engine-5f7b8c9d4e-b4z7q",
			want: "xdr-st-987654-xql-engine",
		},
		{
			name: "deployment with legacy decimal RS hash",
			pod:  "xdr-st-42-alert-manager-1789234567-2c4df",
			want: "xdr-st-42-alert-manager",
		},
		{
			name: "deployment with 9-char safe-alnum RS hash and non-safe hex pod suffix",
			pod:  "orders-v2-api-7b9c4d5f8-1a2b3",
			want: "orders-v2-api",
		},
		{
			name: "deployment whose name ends with a number",
			pod:  "tenant-12345-6d8f9b7k4p-xk2p9",
			want: "tenant-12345",
		},
		{
			name: "cronjob pod with unix-minute timestamp and 5-char hash",
			pod:  "xdr-st-12345-nightly-sync-28945120-7xk2p",
			want: "xdr-st-12345-nightly-sync",
		},
		{
			name: "statefulset ordinal 0 with mid-name number",
			pod:  "xdr-st-12345-kafka-0",
			want: "xdr-st-12345-kafka",
		},
		{
			name: "statefulset double-digit ordinal",
			pod:  "vihren-12",
			want: "vihren",
		},
		{
			name: "daemonset with 5-char safe-alnum suffix",
			pod:  "gprofiler-9m4zr",
			want: "gprofiler",
		},
		{
			name: "daemonset with all-consonant 5-char safe-alnum suffix",
			pod:  "kube-proxy-twzfj",
			want: "kube-proxy",
		},
		{
			name: "flink jobmanager and taskmanager stay distinct",
			pod:  "flink-jobmanager-6d8f9b7k4p-xk2p9",
			want: "flink-jobmanager",
		},
		{
			name: "flink taskmanager stays distinct",
			pod:  "flink-taskmanager-6d8f9b7k4p-9m4zr",
			want: "flink-taskmanager",
		},
		{
			name: "bare static pod is not chopped",
			pod:  "debug-shell",
			want: "debug-shell",
		},
		{
			name: "static control-plane pod with leading-zero node suffix is not chopped",
			pod:  "kube-apiserver-node-01",
			want: "kube-apiserver-node-01",
		},
		{
			name: "bare pod ending in vowelless tech word https is preserved",
			pod:  "ingress-https",
			want: "ingress-https",
		},
		{
			name: "bare pod ending in pgsql is preserved",
			pod:  "analytics-pgsql",
			want: "analytics-pgsql",
		},
		{
			name: "single segment pod name",
			pod:  "redis",
			want: "redis",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := stripPodName(tc.pod)
			if got != tc.want {
				t.Errorf("stripPodName(%q) = %q, want %q", tc.pod, got, tc.want)
			}
		})
	}
}

func TestContainerAndK8sName(t *testing.T) {
	tests := []struct {
		name          string
		raw           string
		wantContainer string
		wantWorkload  string
		wantNamespace string
	}{
		{
			name:          "standard 6-part docker/kubelet k8s deployment",
			raw:           "k8s_xql-engine_xdr-st-12345-xql-engine-6d8f9b7k4p-xk2p9_xdr-st_550e8400-e29b-41d4-a716-446655440000_0",
			wantContainer: "xdr-st/xdr-st-12345-xql-engine/xql-engine",
			wantWorkload:  "xdr-st/xdr-st-12345-xql-engine",
			wantNamespace: "xdr-st",
		},
		{
			name:          "standard 6-part k8s statefulset",
			raw:           "k8s_vihren_vihren-0_vihren_a1b2c3d4-e5f6-7890-abcd-ef1234567890_0",
			wantContainer: "vihren/vihren/vihren",
			wantWorkload:  "vihren/vihren",
			wantNamespace: "vihren",
		},
		{
			name:          "standard 6-part with non-UUID UID string",
			raw:           "k8s_agent_gprofiler-9m4zr_monitoring_poduid123_1",
			wantContainer: "monitoring/gprofiler/agent",
			wantWorkload:  "monitoring/gprofiler",
			wantNamespace: "monitoring",
		},
		{
			name:          "5-part k8s container without restart attempt",
			raw:           "k8s_xql-engine_xdr-st-42-xql-engine-6d8f9b7k4p-xk2p9_xdr-st_550e8400-e29b-41d4-a716-446655440000",
			wantContainer: "xdr-st/xdr-st-42-xql-engine/xql-engine",
			wantWorkload:  "xdr-st/xdr-st-42-xql-engine",
			wantNamespace: "xdr-st",
		},
		{
			name:          "4-part k8s container without UID or attempt",
			raw:           "k8s_xql-engine_xdr-st-42-xql-engine-6d8f9b7k4p-xk2p9_xdr-st",
			wantContainer: "xdr-st/xdr-st-42-xql-engine/xql-engine",
			wantWorkload:  "xdr-st/xdr-st-42-xql-engine",
			wantNamespace: "xdr-st",
		},
		{
			name:          "container name containing underscores",
			raw:           "k8s_xql_engine_main_xdr-st-12345-xql-engine-6d8f9b7k4p-xk2p9_xdr-st_550e8400-e29b-41d4-a716-446655440000_0",
			wantContainer: "xdr-st/xdr-st-12345-xql-engine/xql_engine_main",
			wantWorkload:  "xdr-st/xdr-st-12345-xql-engine",
			wantNamespace: "xdr-st",
		},
		{
			name:          "standard ECS container",
			raw:           "ecs-payments-api-12-app-abcdef12",
			wantContainer: "app_payments-api",
			wantWorkload:  "payments-api",
			wantNamespace: "",
		},
		{
			name:          "ECS container without numeric revision does not lose prefix",
			raw:           "ecs-payments-api-abcdef12",
			wantContainer: "ecs-payments-api-abcdef12",
			wantWorkload:  "payments-api",
			wantNamespace: "",
		},
		{
			name:          "plain docker container name",
			raw:           "qbittorrent-nox",
			wantContainer: "qbittorrent-nox",
			wantWorkload:  "",
			wantNamespace: "",
		},
		{
			name:          "empty container name",
			raw:           "",
			wantContainer: "",
			wantWorkload:  "",
			wantNamespace: "",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			gotC, gotW, gotNS := ContainerAndK8sName(tc.raw)
			if gotC != tc.wantContainer || gotW != tc.wantWorkload || gotNS != tc.wantNamespace {
				t.Errorf("ContainerAndK8sName(%q) = (%q, %q, %q), want (%q, %q, %q)",
					tc.raw, gotC, gotW, gotNS, tc.wantContainer, tc.wantWorkload, tc.wantNamespace)
			}
		})
	}
}
