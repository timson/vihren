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

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

func headerJSON(service, version string, appMeta bool, cpu, mem float64) string {
	return fmt.Sprintf(`{"metadata":{"hostname":"host","cloud_info":{"instance_type":"c5"},"run_arguments":{"service_name":"%s","profile_api_version":"%s"}},"metrics":{"cpu_avg":%v,"mem_avg":%v},"application_metadata_enabled":%t}`,
		service, version, cpu, mem, appMeta,
	)
}

func TestParseProfileValidHeader(t *testing.T) {
	p := NewParser(nil)
	input := "#" + headerJSON("svc", "v2", true, 1.2, 3.4) + "\n"
	parsed, err := p.ParseBytes([]byte(input))
	if err != nil {
		t.Fatalf("ParseBytes error: %v", err)
	}
	if parsed.Info.Metadata.Hostname != "host" {
		t.Fatalf("hostname = %q", parsed.Info.Metadata.Hostname)
	}
	if !parsed.WithAppMeta {
		t.Fatalf("WithAppMeta expected true")
	}
	if !parsed.WithContainer {
		t.Fatalf("WithContainer expected true")
	}
	if len(parsed.Samples) != 0 {
		t.Fatalf("unexpected samples: %d", len(parsed.Samples))
	}
}

func TestParseProfileInvalidHeader(t *testing.T) {
	p := NewParser(nil)
	input := "#{" + "\n"
	_, err := p.ParseBytes([]byte(input))
	if err == nil {
		t.Fatalf("expected error")
	}
}

func TestParseProfileMissingHeader(t *testing.T) {
	p := NewParser(nil)
	input := "frame1;frame2 5\n"
	_, err := p.ParseBytes([]byte(input))
	if !errors.Is(err, ErrMissingHeader) {
		t.Fatalf("expected ErrMissingHeader, got %v", err)
	}
}

func TestParseSampleLineV1(t *testing.T) {
	p := NewParser(nil)
	input := strings.Join([]string{
		"#" + headerJSON("svc", "v1", false, 0, 0),
		"f1;f2 3",
		"",
	}, "\n")

	parsed, err := p.ParseBytes([]byte(input))
	if err != nil {
		t.Fatalf("ParseBytes error: %v", err)
	}
	if parsed.WithContainer {
		t.Fatalf("WithContainer expected false")
	}
	if len(parsed.Samples) != 1 {
		t.Fatalf("samples len = %d", len(parsed.Samples))
	}
	s := parsed.Samples[0]
	if s.RawContainer != "" {
		t.Fatalf("RawContainer = %q", s.RawContainer)
	}
	if s.Samples != 3 {
		t.Fatalf("Samples = %d", s.Samples)
	}
	if got := strings.Join(s.Stack, ","); got != "f1,f2" {
		t.Fatalf("stack = %q", got)
	}
}

func TestParseSampleLineV2WithContainer(t *testing.T) {
	p := NewParser(nil)
	input := strings.Join([]string{
		"#" + headerJSON("svc", "v2", false, 0, 0),
		"cont;f1;f2 7",
	}, "\n")

	parsed, err := p.ParseBytes([]byte(input))
	if err != nil {
		t.Fatalf("ParseBytes error: %v", err)
	}
	if !parsed.WithContainer {
		t.Fatalf("WithContainer expected true")
	}
	if len(parsed.Samples) != 1 {
		t.Fatalf("samples len = %d", len(parsed.Samples))
	}
	s := parsed.Samples[0]
	if s.RawContainer != "cont" {
		t.Fatalf("RawContainer = %q", s.RawContainer)
	}
	if got := strings.Join(s.Stack, ","); got != "f1,f2" {
		t.Fatalf("stack = %q", got)
	}
}

func TestParseSampleLineV2WithAppMeta(t *testing.T) {
	p := NewParser(nil)
	input := strings.Join([]string{
		"#" + headerJSON("svc", "v2", true, 0, 0),
		"appmeta;cont;f1;f2 4",
	}, "\n")

	parsed, err := p.ParseBytes([]byte(input))
	if err != nil {
		t.Fatalf("ParseBytes error: %v", err)
	}
	if len(parsed.Samples) != 1 {
		t.Fatalf("samples len = %d", len(parsed.Samples))
	}
	s := parsed.Samples[0]
	if s.RawContainer != "cont" {
		t.Fatalf("RawContainer = %q", s.RawContainer)
	}
	if got := strings.Join(s.Stack, ","); got != "f1,f2" {
		t.Fatalf("stack = %q", got)
	}
}

func TestParseSampleLineZeroSamples(t *testing.T) {
	p := NewParser(nil)
	input := strings.Join([]string{
		"#" + headerJSON("svc", "v2", false, 0, 0),
		"cont;f1 0",
		"",
	}, "\n")

	parsed, err := p.ParseBytes([]byte(input))
	if err != nil {
		t.Fatalf("ParseBytes error: %v", err)
	}
	if len(parsed.Samples) != 0 {
		t.Fatalf("unexpected samples: %d", len(parsed.Samples))
	}
}

func TestParseOffCPUHeaderAndExtMetrics(t *testing.T) {
	p := NewParser(nil)
	header := `{"profiling_mode":"offcpu","sampling_event":"off-cpu","sampling_mode":"offcpu","metadata":{"hostname":"node-1","agent_version":"1.58.0","profiling_mode":"offcpu","offcpu_unit":"microseconds","offcpu_min_block_us":1000,"offcpu_max_block_us":0,"offcpu_state":"all","run_arguments":{"service_name":"api","profile_api_version":"v2"}},"metrics":{"cpu_avg":12.3,"mem_avg":45.6},"ext_metrics":{"psi.cpu.some":0.42,"psi.io.some":1.15,"psi.io.full":0.30,"psi.memory.some":0.0,"psi.memory.full":0.0}}`
	input := "#" + header + "\napp;ep_poll_[k] 5000000000\n"

	parsed, err := p.ParseBytes([]byte(input))
	if err != nil {
		t.Fatalf("ParseBytes error: %v", err)
	}
	if parsed.Info.EffectiveProfileType() != "offcpu" {
		t.Fatalf("profile type = %q, want offcpu", parsed.Info.EffectiveProfileType())
	}
	if parsed.Info.SamplingEvent != "off-cpu" {
		t.Fatalf("sampling_event = %q, want off-cpu", parsed.Info.SamplingEvent)
	}
	if parsed.Info.Metadata.OffcpuUnit != "microseconds" {
		t.Fatalf("offcpu_unit = %q, want microseconds", parsed.Info.Metadata.OffcpuUnit)
	}
	if got := parsed.Info.ExtMetrics["psi.io.some"]; got != 1.15 {
		t.Fatalf("psi.io.some = %v, want 1.15", got)
	}
	if len(parsed.Samples) != 1 || parsed.Samples[0].Samples != 5_000_000_000 {
		t.Fatalf("unexpected samples: %+v", parsed.Samples)
	}
}

func TestParseLegacyHeaderDefaultsToCPU(t *testing.T) {
	p := NewParser(nil)
	input := "#" + headerJSON("svc", "v2", false, 10, 20) + "\ncont;f1 5\n"
	parsed, err := p.ParseBytes([]byte(input))
	if err != nil {
		t.Fatalf("ParseBytes error: %v", err)
	}
	if parsed.Info.EffectiveProfileType() != "cpu" {
		t.Fatalf("expected legacy header to default to cpu, got %q", parsed.Info.EffectiveProfileType())
	}
}

func BenchmarkParseSampleLine(b *testing.B) {
	p := NewParser(nil)
	line := "appmeta;cont;frame1;frame2;frame3 123"
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_, _, _ = p.parseSampleLine(line, true, true)
	}
}
