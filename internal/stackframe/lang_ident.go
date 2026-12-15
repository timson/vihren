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

package stackframe

import (
	"regexp"
)

const (
	Appid           = "Appid"
	Java            = "Java"
	JavaInl         = "Java (inl)"
	JavaC1          = "Java (C1)"
	JavaInterpreted = "Java (interpreted)"
	Python          = "Python"
	PythonNative    = "Python (native)"
	Cpp             = "C++"
	Go              = "Go"
	MayBeGo         = "Go?"
	NodeJS          = "Node"
	PHP             = "PHP"
	Ruby            = "Ruby"
	Kernel          = "Kernel"
	Net             = ".NET"
	Rust            = "Rust"
	Other           = "Other"
)

type LanguageRegexp struct {
	Lang          string
	specialType   string
	Regexp        *regexp.Regexp
	ControlRegexp *regexp.Regexp
}

var RuntimesRegexps = []LanguageRegexp{
	{Lang: Java, Regexp: regexp.MustCompile(`_\[j]$`)},
	{Lang: Java, specialType: JavaInl, Regexp: regexp.MustCompile(`_\[i]$`)},
	{Lang: Java, specialType: JavaC1, Regexp: regexp.MustCompile(`_\[1]$`)},
	{Lang: Java, specialType: JavaInterpreted, Regexp: regexp.MustCompile(`_\[0]$`)},
	{Lang: Python, Regexp: regexp.MustCompile(`_\[p]$|_\[pe]$`)},
	{Lang: Python, specialType: PythonNative, Regexp: regexp.MustCompile(`_\[pn]$`)},
	{Lang: Python, Regexp: regexp.MustCompile(`\.py\)$|<decorator-gen-\d+>`)},
	{Lang: PHP, Regexp: regexp.MustCompile(`_\[php]$`)},
	{Lang: Ruby, Regexp: regexp.MustCompile(`_\[rb]$`)},
	{Lang: NodeJS, Regexp: regexp.MustCompile(`^LazyCompile|^InterpretedFunction`)},
	{Lang: Rust, Regexp: regexp.MustCompile(
		`^_{1,2}R[a-zA-Z]|17h[0-9a-f]{16}E|\{closure#|\{shim:|<.+ as .+>|::h[0-9a-f]{16}$|` +
			`(?:^|<|\s)(?:core|alloc|tokio|serde|futures|hyper|reqwest|rayon|axum|tonic|tracing|sqlx|polars|arrow|datafusion|crossbeam|mio|bytes|parking_lot)::|` +
			`(?:^|<|\s)std::(?:rt|sys|sys_common|panicking|sync|thread|io|net|fs|os|ffi|path|env|process|time|task|future|collections|vec|boxed|slice|str|fmt|ops|iter|option|result|convert|clone|cmp|hash|mem|ptr|cell|rc|pin|alloc|backtrace|error|num|primitive|ascii|char|string::String)(?:::|$)`,
	)},
	{Lang: Cpp, Regexp: regexp.MustCompile(`::`)},
	{Lang: Kernel, Regexp: regexp.MustCompile(`_\[k]$`)},
	{Lang: Net, Regexp: regexp.MustCompile(`_\[net]$`)},
	{Lang: Other, Regexp: regexp.MustCompile(`\[.+\.so]`)},
	{Lang: Go, Regexp: regexp.MustCompile(`\w\.(?:\w|\()`), ControlRegexp: regexp.MustCompile(`^runtime(\.|/).+`)},
	{Lang: Other, specialType: Appid, Regexp: regexp.MustCompile(`^appid:`)},
}

func IdentFrameLangAndSpecialType(frameName string) (string, string) {
	for _, runtime := range RuntimesRegexps {
		found := runtime.Regexp.MatchString(frameName)
		if found {
			if runtime.Lang == Go {
				if runtime.ControlRegexp.MatchString(frameName) {
					return runtime.Lang, runtime.specialType
				} else {
					return MayBeGo, runtime.specialType
				}
			}
			return runtime.Lang, runtime.specialType
		}
	}
	return Other, ""
}
