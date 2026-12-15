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
				"AND ContainerEnvName <> 'order-router-ar' AND (HostName = 'i-052b60b314570ca6c' " +
					"OR HostName = 'i-0dc8c3917b36b7bcb' OR HostName = 'i-000a551704de2f0ab')",
				"AND (HostName = 'i-052b60b314570ca6c' OR HostName = 'i-0dc8c3917b36b7bcb' " +
					"OR HostName = 'i-000a551704de2f0ab') AND ContainerEnvName <> 'order-router-ar'",
			},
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
