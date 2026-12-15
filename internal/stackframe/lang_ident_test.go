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

package stackframe

import (
	"testing"
)

func TestGetTruncatedNameAndSuffix(t *testing.T) {
	tests := []struct {
		arg    string
		lang   string
		output []string
	}{
		{arg: "test_func_[j]", output: []string{"test_func", "_[j]"}, lang: Java},
		{arg: "test_func_[j]_[s]", output: []string{"test_func", "_[j]_[s]"}, lang: Java},
		{arg: "test_func_[i]", output: []string{"test_func", "_[i]"}, lang: Java},
		{arg: "test_func_[i]_[s]", output: []string{"test_func", "_[i]_[s]"}, lang: Java},
		{arg: "test_func_[0]", output: []string{"test_func", "_[0]"}, lang: Java},
		{arg: "test_func_[0]_[s]", output: []string{"test_func", "_[0]_[s]"}, lang: Java},
		{arg: "test_func_[1]", output: []string{"test_func", "_[1]"}, lang: Java},
		{arg: "test_func_[1]_[s]", output: []string{"test_func", "_[1]_[s]"}, lang: Java},
		{arg: "test_func_[p]", output: []string{"test_func", "_[p]"}, lang: Java},
		{arg: "test_func_[pe]", output: []string{"test_func", "_[pe]"}, lang: Java},
		{arg: "test_func_[k]", output: []string{"test_func", "_[k]"}, lang: Java},
		{arg: "test_func_[php]", output: []string{"test_func", "_[php]"}, lang: Java},
		{arg: "test_func_[pn]", output: []string{"test_func", "_[pn]"}, lang: Java},
		{arg: "test_func_[rb]", output: []string{"test_func", "_[rb]"}, lang: Java},
		{arg: "test_func_[net]", output: []string{"test_func", "_[net]"}, lang: Java},
		{arg: "test_func_[rb]", output: []string{"test_func_[rb]", ""}, lang: Cpp},
		{arg: "test_func_[rb]", output: []string{"test_func_[rb]", ""}, lang: Go},
		{arg: "test_func_[rb]", output: []string{"test_func_[rb]", ""}, lang: NodeJS},
		{arg: "test_func", output: []string{"test_func", ""}, lang: Java},
		{arg: "test_func_", output: []string{"test_func_", ""}, lang: Java},
		{arg: "test_func_[test]", output: []string{"test_func_[test]", ""}, lang: Java},
	}
	for _, test := range tests {
		f := Frame{Name: test.arg, Lang: test.lang}
		nameRes, suffixRes := f.GetTruncatedNameAndSuffix()
		if nameRes != test.output[0] {
			t.Errorf("%v != %v", nameRes, test.output)
		}
		if suffixRes != test.output[1] {
			t.Errorf("%v != %v", suffixRes, test.output)
		}
	}
}

func TestIdentFrameLangAndSpecialType(t *testing.T) {
	tests := []struct {
		frame       string
		wantLang    string
		wantSpecial string
	}{
		// Python 3.12+ perf trampoline frames (contains :: but ends in _[p])
		{frame: "py::run_worker:/app/worker.py:42_[p]", wantLang: Python, wantSpecial: ""},
		{frame: "py::<module>:/app/main.py:1_[p]", wantLang: Python, wantSpecial: ""},
		// Native-in-Python frames (py-spy --native / PyPerf)
		{frame: "PyEval_EvalFrameDefault_[pn]", wantLang: Python, wantSpecial: PythonNative},
		{frame: "at::native::matmul_[pn]", wantLang: Python, wantSpecial: PythonNative},
		// Mangled Rust v0 & legacy
		{frame: "_RNvCs1234_4core3fmt5write", wantLang: Rust, wantSpecial: ""},
		{frame: "_ZN4core3ptr13drop_in_place17h0123456789abcdefE", wantLang: Rust, wantSpecial: ""},
		// Demangled Rust frames (must NOT fall back to C++)
		{frame: "my_crate::handler::{{closure#0}}", wantLang: Rust, wantSpecial: ""},
		{frame: "core::ops::function::FnOnce::call_once{{vtable.shim}}", wantLang: Rust, wantSpecial: ""},
		{frame: "my_app::worker::{shim:vtable#0}", wantLang: Rust, wantSpecial: ""},
		{frame: "<tokio::runtime::task::Core<T,S> as core::future::Future>::poll", wantLang: Rust, wantSpecial: ""},
		{frame: "core::slice::sort::quicksort", wantLang: Rust, wantSpecial: ""},
		{frame: "alloc::vec::Vec<T>::push", wantLang: Rust, wantSpecial: ""},
		{frame: "std::sys::pal::unix::thread::Thread::new", wantLang: Rust, wantSpecial: ""},
		{frame: "std::thread::Builder::spawn_unchecked_", wantLang: Rust, wantSpecial: ""},
		{frame: "tokio::runtime::scheduler::multi_thread::worker::run", wantLang: Rust, wantSpecial: ""},
		{frame: "serde::de::Deserializer::deserialize_struct", wantLang: Rust, wantSpecial: ""},
		{frame: "my_service::parse_payload::h0123456789abcdef", wantLang: Rust, wantSpecial: ""},
		// C++ frames must still map to C++
		{frame: "DB::PipelineExecutor::executeImpl", wantLang: Cpp, wantSpecial: ""},
		{frame: "std::vector<int>::push_back", wantLang: Cpp, wantSpecial: ""},
		{frame: "std::__cxx11::basic_string<char>::append", wantLang: Cpp, wantSpecial: ""},
		// Kernel & Go
		{frame: "ep_poll_[k]", wantLang: Kernel, wantSpecial: ""},
		{frame: "runtime.schedule", wantLang: Go, wantSpecial: ""},
		{frame: "net/http.(*conn).serve", wantLang: MayBeGo, wantSpecial: ""},
	}

	for _, tc := range tests {
		gotLang, gotSpecial := IdentFrameLangAndSpecialType(tc.frame)
		if gotLang != tc.wantLang || gotSpecial != tc.wantSpecial {
			t.Errorf("IdentFrameLangAndSpecialType(%q) = (%q, %q), want (%q, %q)",
				tc.frame, gotLang, gotSpecial, tc.wantLang, tc.wantSpecial)
		}
	}
}
