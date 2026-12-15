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

package server

import (
	"testing"
	"time"

	"github.com/a8m/rql"
)

func TestBuildQuery(t *testing.T) {
	tests := []struct {
		arg     string
		outputs []string
		parser  *rql.Parser
	}{
		{
			arg: `
				{
					  "filter": {
							"ContainerEnvName": {"$neq" : "order-router-ar"},
							"$or": [
								{"HostName": "i-052b60b314570ca6c"},
								{"HostName": "i-0dc8c3917b36b7bcb"},
								{"HostName": "i-000a551704de2f0ab"}
							]
					  }
				}
			`,
			parser: QueryParser,
			outputs: []string{
				"ContainerEnvName <> 'order-router-ar' AND (HostName = 'i-052b60b314570ca6c' " +
					"OR HostName = 'i-0dc8c3917b36b7bcb' OR HostName = 'i-000a551704de2f0ab')",
				"(HostName = 'i-052b60b314570ca6c' OR HostName = 'i-0dc8c3917b36b7bcb' " +
					"OR HostName = 'i-000a551704de2f0ab') AND ContainerEnvName <> 'order-router-ar'",
			},
		},
		{
			arg:     `{"filter": {"HostName": "bad\\' OR 1=1--"}}`,
			outputs: []string{`HostName = 'bad\\\' OR 1=1--'`},
			parser:  QueryParser,
		},
		{
			arg:     "{}",
			outputs: []string{""},
			parser:  QueryParser,
		},
	}
	for _, test := range tests {
		query, err := buildQuery(test.parser, []byte(test.arg))
		if err != nil {
			t.Errorf("%v", err)
		}
		matched := false
		for _, expected := range test.outputs {
			if query == expected {
				matched = true
				break
			}
		}
		if !matched {
			t.Errorf("%v != %v", query, test.outputs[0])
		}
	}
}

func TestResolveProfileTimestamp(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)

	// Valid recent startTime is preserved.
	recent := now.Add(-2 * time.Minute)
	if got := resolveProfileTimestamp(recent, now); !got.Equal(recent) {
		t.Fatalf("expected recent timestamp %v, got %v", recent, got)
	}

	// Zero, far-future, or older-than-TTL startTime falls back to now.
	if got := resolveProfileTimestamp(time.Time{}, now); !got.Equal(now) {
		t.Fatalf("expected now for zero startTime, got %v", got)
	}
	if got := resolveProfileTimestamp(now.Add(2*time.Hour), now); !got.Equal(now) {
		t.Fatalf("expected now for far-future startTime, got %v", got)
	}
	if got := resolveProfileTimestamp(now.Add(-8*24*time.Hour), now); !got.Equal(now) {
		t.Fatalf("expected now for expired startTime, got %v", got)
	}
}
