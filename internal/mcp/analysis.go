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
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"vihren/internal/flamegraph"
	"vihren/internal/model/request"
)

const (
	defaultRange      = "1h"
	defaultTopLimit   = 25
	maxTopLimit       = 200
	defaultPathsLimit = 20
	maxPathsLimit     = 100
	defaultStacksNum  = 10000
)

// parseTimeRange resolves either explicit start/end timestamps or a relative range (e.g. "15m", "1h", "7d").
func parseTimeRange(now time.Time, startStr, endStr, rangeStr string) (time.Time, time.Time, error) {
	now = now.UTC().Truncate(time.Second)

	var start, end time.Time
	var err error

	if strings.TrimSpace(endStr) != "" {
		end, err = parseTimestamp(endStr)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("invalid end_time %q: %w", endStr, err)
		}
	} else {
		end = now
	}

	if strings.TrimSpace(startStr) != "" {
		start, err = parseTimestamp(startStr)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("invalid start_time %q: %w", startStr, err)
		}
	} else {
		if strings.TrimSpace(rangeStr) == "" {
			rangeStr = defaultRange
		}
		dur, dErr := parseRelativeDuration(rangeStr)
		if dErr != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("invalid range %q: %w", rangeStr, dErr)
		}
		start = end.Add(-dur)
	}

	if start.After(end) {
		start, end = end, start
	}
	if start.Equal(end) {
		start = end.Add(-time.Hour)
	}
	return start, end, nil
}

func parseTimestamp(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	layouts := []string{
		time.RFC3339,
		time.RFC3339Nano,
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
		"2006-01-02",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC().Truncate(time.Second), nil
		}
	}
	return time.Time{}, fmt.Errorf("expected RFC3339 or YYYY-MM-DDTHH:MM:SS")
}

func parseRelativeDuration(raw string) (time.Duration, error) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return time.Hour, nil
	}
	if strings.HasSuffix(s, "d") {
		days, err := strconv.ParseFloat(strings.TrimSuffix(s, "d"), 64)
		if err != nil || days <= 0 {
			return 0, fmt.Errorf("expected positive duration like 15m, 1h, 1d, 7d")
		}
		return time.Duration(days * float64(24*time.Hour)), nil
	}
	if strings.HasSuffix(s, "w") {
		weeks, err := strconv.ParseFloat(strings.TrimSuffix(s, "w"), 64)
		if err != nil || weeks <= 0 {
			return 0, fmt.Errorf("expected positive duration like 15m, 1h, 1d, 7d")
		}
		return time.Duration(weeks * float64(7*24*time.Hour)), nil
	}
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("expected positive duration like 15m, 1h, 6h, 1d, 7d")
	}
	return d, nil
}

func formatProfileValue(value int64, profileType string) string {
	switch request.NormalizeProfileType(profileType) {
	case "offcpu":
		return formatDurationUs(float64(value))
	case "allocation":
		return formatBytes(float64(value))
	default:
		return formatSamples(value)
	}
}

func formatDurationUs(us float64) string {
	abs := math.Abs(us)
	sign := ""
	if us < 0 {
		sign = "-"
	}
	switch {
	case abs >= 60_000_000:
		return fmt.Sprintf("%s%.2f m", sign, abs/60_000_000)
	case abs >= 1_000_000:
		return fmt.Sprintf("%s%.2f s", sign, abs/1_000_000)
	case abs >= 1_000:
		return fmt.Sprintf("%s%.2f ms", sign, abs/1_000)
	default:
		return fmt.Sprintf("%s%.0f µs", sign, abs)
	}
}

func formatBytes(b float64) string {
	abs := math.Abs(b)
	sign := ""
	if b < 0 {
		sign = "-"
	}
	switch {
	case abs >= 1024*1024*1024:
		return fmt.Sprintf("%s%.2f GiB", sign, abs/(1024*1024*1024))
	case abs >= 1024*1024:
		return fmt.Sprintf("%s%.2f MiB", sign, abs/(1024*1024))
	case abs >= 1024:
		return fmt.Sprintf("%s%.2f KiB", sign, abs/1024)
	default:
		return fmt.Sprintf("%s%.0f B", sign, abs)
	}
}

func formatSamples(n int64) string {
	if n >= 1_000_000 {
		return fmt.Sprintf("%.2fM samples", float64(n)/1_000_000)
	}
	if n >= 1_000 {
		return fmt.Sprintf("%.1fK samples", float64(n)/1_000)
	}
	return fmt.Sprintf("%d samples", n)
}

func roundPct(v float64) float64 {
	return math.Round(v*100) / 100
}

func clampLimit(limit, def, maxVal int) int {
	if limit <= 0 {
		return def
	}
	if limit > maxVal {
		return maxVal
	}
	return limit
}

// compileMatcher returns a case-insensitive substring or regex predicate.
func compileMatcher(pattern string, useRegex bool) (func(string) bool, error) {
	p := strings.TrimSpace(pattern)
	if p == "" {
		return nil, nil
	}
	if useRegex {
		re, err := regexp.Compile("(?i)" + p)
		if err != nil {
			return nil, fmt.Errorf("invalid regex %q: %w", p, err)
		}
		return re.MatchString, nil
	}
	lower := strings.ToLower(p)
	return func(s string) bool {
		return strings.Contains(strings.ToLower(s), lower)
	}, nil
}

// pruneFrames removes subtrees whose frame name matches any pattern in hidden (exact or case-insensitive substring)
// and re-normalizes parent totals.
func pruneFrames(total int64, children []flamegraph.ResponseFrame, hidden []string) (int64, []flamegraph.ResponseFrame) {
	clean := make([]string, 0, len(hidden))
	for _, h := range hidden {
		if t := strings.TrimSpace(strings.ToLower(h)); t != "" {
			clean = append(clean, t)
		}
	}
	if len(clean) == 0 {
		return total, children
	}

	isHidden := func(name string) bool {
		low := strings.ToLower(name)
		for _, h := range clean {
			if low == h || strings.Contains(low, h) {
				return true
			}
		}
		return false
	}

	var pruneNode func(n flamegraph.ResponseFrame) (flamegraph.ResponseFrame, int64, bool)
	pruneNode = func(n flamegraph.ResponseFrame) (flamegraph.ResponseFrame, int64, bool) {
		if isHidden(n.Name) {
			return flamegraph.ResponseFrame{}, n.Value, true
		}
		if len(n.Children) == 0 {
			return n, 0, false
		}
		var removed int64
		kept := make([]flamegraph.ResponseFrame, 0, len(n.Children))
		for _, ch := range n.Children {
			pruned, rem, dropped := pruneNode(ch)
			removed += rem
			if !dropped && pruned.Value > 0 {
				kept = append(kept, pruned)
			}
		}
		newVal := n.Value - removed
		if newVal < 0 {
			newVal = 0
		}
		n.Value = newVal
		n.Children = kept
		return n, removed, newVal == 0
	}

	keptRoots := make([]flamegraph.ResponseFrame, 0, len(children))
	var removedTotal int64
	for _, ch := range children {
		pruned, rem, dropped := pruneNode(ch)
		removedTotal += rem
		if !dropped && pruned.Value > 0 {
			keptRoots = append(keptRoots, pruned)
		}
	}
	newTotal := total - removedTotal
	if newTotal < 0 {
		newTotal = 0
	}
	return newTotal, keptRoots
}

type FunctionStat struct {
	Name           string  `json:"name"`
	Language       string  `json:"language"`
	Self           int64   `json:"self"`
	SelfFormatted  string  `json:"self_formatted"`
	SelfPct        float64 `json:"self_pct"`
	Total          int64   `json:"total"`
	TotalFormatted string  `json:"total_formatted"`
	TotalPct       float64 `json:"total_pct"`
}

type TopFunctionsOptions struct {
	ProfileType string
	SortBy      string // "self" or "total"
	Search      string
	UseRegex    bool
	Runtime     string
	Limit       int
}

func computeTopFunctions(total int64, children []flamegraph.ResponseFrame, opts TopFunctionsOptions) ([]FunctionStat, int, error) {
	matcher, err := compileMatcher(opts.Search, opts.UseRegex)
	if err != nil {
		return nil, 0, err
	}
	runtimeFilter := strings.ToLower(strings.TrimSpace(opts.Runtime))

	type acc struct {
		name  string
		lang  string
		self  int64
		total int64
	}
	agg := make(map[string]*acc)

	var walk func(n flamegraph.ResponseFrame, ancestors map[string]struct{})
	walk = func(n flamegraph.ResponseFrame, ancestors map[string]struct{}) {
		var childSum int64
		for _, ch := range n.Children {
			childSum += ch.Value
		}
		selfVal := n.Value - childSum
		if selfVal < 0 {
			selfVal = 0
		}

		entry, ok := agg[n.Name]
		if !ok {
			lang := n.Language
			if lang == "" {
				lang = "Other"
			}
			entry = &acc{name: n.Name, lang: lang}
			agg[n.Name] = entry
		} else if entry.lang == "Other" && n.Language != "" {
			entry.lang = n.Language
		}
		entry.self += selfVal

		_, alreadyAncestor := ancestors[n.Name]
		if !alreadyAncestor {
			entry.total += n.Value
			ancestors[n.Name] = struct{}{}
		}
		for _, ch := range n.Children {
			walk(ch, ancestors)
		}
		if !alreadyAncestor {
			delete(ancestors, n.Name)
		}
	}

	ancestors := make(map[string]struct{})
	for _, ch := range children {
		walk(ch, ancestors)
	}

	rows := make([]FunctionStat, 0, len(agg))
	for _, a := range agg {
		if matcher != nil && !matcher(a.name) {
			continue
		}
		if runtimeFilter != "" && strings.ToLower(a.lang) != runtimeFilter {
			continue
		}
		var selfPct, totalPct float64
		if total > 0 {
			selfPct = roundPct(float64(a.self) / float64(total) * 100)
			totalPct = roundPct(float64(a.total) / float64(total) * 100)
		}
		rows = append(rows, FunctionStat{
			Name:           a.name,
			Language:       a.lang,
			Self:           a.self,
			SelfFormatted:  formatProfileValue(a.self, opts.ProfileType),
			SelfPct:        selfPct,
			Total:          a.total,
			TotalFormatted: formatProfileValue(a.total, opts.ProfileType),
			TotalPct:       totalPct,
		})
	}

	sortBy := strings.ToLower(strings.TrimSpace(opts.SortBy))
	sort.Slice(rows, func(i, j int) bool {
		if sortBy == "total" {
			if rows[i].Total != rows[j].Total {
				return rows[i].Total > rows[j].Total
			}
			return rows[i].Self > rows[j].Self
		}
		if rows[i].Self != rows[j].Self {
			return rows[i].Self > rows[j].Self
		}
		return rows[i].Total > rows[j].Total
	})

	totalMatched := len(rows)
	limit := clampLimit(opts.Limit, defaultTopLimit, maxTopLimit)
	if len(rows) > limit {
		rows = rows[:limit]
	}
	return rows, totalMatched, nil
}

type HotPath struct {
	Path          []string `json:"path"`
	Leaf          string   `json:"leaf"`
	LeafLanguage  string   `json:"leaf_language"`
	Self          int64    `json:"self"`
	SelfFormatted string   `json:"self_formatted"`
	SelfPct       float64  `json:"self_pct"`
}

type HotPathsOptions struct {
	ProfileType   string
	FocusFunction string
	Runtime       string
	Limit         int
	MaxDepth      int
}

func computeHotPaths(total int64, children []flamegraph.ResponseFrame, opts HotPathsOptions) []HotPath {
	focusLower := strings.ToLower(strings.TrimSpace(opts.FocusFunction))
	runtimeLower := strings.ToLower(strings.TrimSpace(opts.Runtime))
	maxDepth := opts.MaxDepth
	if maxDepth <= 0 {
		maxDepth = 64
	}

	paths := make([]HotPath, 0)
	var walk func(n flamegraph.ResponseFrame, stack []string, seenFocus bool)
	walk = func(n flamegraph.ResponseFrame, stack []string, seenFocus bool) {
		cur := append(stack, n.Name)
		matchedFocus := seenFocus
		if focusLower == "" || strings.Contains(strings.ToLower(n.Name), focusLower) {
			matchedFocus = true
		}

		var childSum int64
		for _, ch := range n.Children {
			childSum += ch.Value
		}
		selfVal := n.Value - childSum
		if selfVal > 0 && matchedFocus {
			lang := n.Language
			if lang == "" {
				lang = "Other"
			}
			if runtimeLower == "" || strings.ToLower(lang) == runtimeLower {
				displayPath := make([]string, len(cur))
				copy(displayPath, cur)
				if len(displayPath) > maxDepth {
					// Keep root + tail frames when trimming very deep stacks.
					trimmed := make([]string, 0, maxDepth)
					trimmed = append(trimmed, displayPath[0], "...")
					trimmed = append(trimmed, displayPath[len(displayPath)-(maxDepth-2):]...)
					displayPath = trimmed
				}
				var pct float64
				if total > 0 {
					pct = roundPct(float64(selfVal) / float64(total) * 100)
				}
				paths = append(paths, HotPath{
					Path:          displayPath,
					Leaf:          n.Name,
					LeafLanguage:  lang,
					Self:          selfVal,
					SelfFormatted: formatProfileValue(selfVal, opts.ProfileType),
					SelfPct:       pct,
				})
			}
		}

		for _, ch := range n.Children {
			walk(ch, cur, matchedFocus)
		}
	}

	for _, ch := range children {
		walk(ch, nil, focusLower == "")
	}

	sort.Slice(paths, func(i, j int) bool {
		if paths[i].Self != paths[j].Self {
			return paths[i].Self > paths[j].Self
		}
		return paths[i].Leaf < paths[j].Leaf
	})

	limit := clampLimit(opts.Limit, defaultPathsLimit, maxPathsLimit)
	if len(paths) > limit {
		paths = paths[:limit]
	}
	return paths
}

type SandwichEntry struct {
	Name           string  `json:"name"`
	Language       string  `json:"language"`
	Value          int64   `json:"value"`
	ValueFormatted string  `json:"value_formatted"`
	PctOfFocus     float64 `json:"pct_of_focus"`
	PctOfTotal     float64 `json:"pct_of_total"`
	Direct         bool    `json:"direct"`
}

type SandwichResult struct {
	FunctionName   string          `json:"function_name"`
	MatchedNames   []string        `json:"matched_names"`
	Language       string          `json:"language"`
	Occurrences    int             `json:"occurrences"`
	Self           int64           `json:"self"`
	SelfFormatted  string          `json:"self_formatted"`
	SelfPct        float64         `json:"self_pct"`
	Total          int64           `json:"total"`
	TotalFormatted string          `json:"total_formatted"`
	TotalPct       float64         `json:"total_pct"`
	Callers        []SandwichEntry `json:"callers"`
	Callees        []SandwichEntry `json:"callees"`
}

func computeSandwich(total int64, children []flamegraph.ResponseFrame, target, profileType string, limit int) SandwichResult {
	limit = clampLimit(limit, 15, 100)
	trimmed := strings.TrimSpace(target)
	targetLower := strings.ToLower(trimmed)

	// Prefer exact match; fall back to case-insensitive substring if no exact match exists.
	hasExact := false
	var checkExact func(n flamegraph.ResponseFrame)
	checkExact = func(n flamegraph.ResponseFrame) {
		if hasExact {
			return
		}
		if n.Name == trimmed {
			hasExact = true
			return
		}
		for _, ch := range n.Children {
			checkExact(ch)
		}
	}
	for _, ch := range children {
		checkExact(ch)
	}

	matchesTarget := func(name string) bool {
		if hasExact {
			return name == trimmed
		}
		return strings.Contains(strings.ToLower(name), targetLower)
	}

	type sideAcc struct {
		name   string
		lang   string
		value  int64
		direct bool
	}
	callersMap := make(map[string]*sideAcc)
	calleesMap := make(map[string]*sideAcc)
	matchedSet := make(map[string]struct{})

	var (
		focusTotal  int64
		focusSelf   int64
		occurrences int
		focusLang   string
	)

	var collectCallees func(n flamegraph.ResponseFrame, depth int, seen map[string]struct{})
	collectCallees = func(n flamegraph.ResponseFrame, depth int, seen map[string]struct{}) {
		if _, dup := seen[n.Name]; !dup {
			seen[n.Name] = struct{}{}
			acc, ok := calleesMap[n.Name]
			if !ok {
				lang := n.Language
				if lang == "" {
					lang = "Other"
				}
				acc = &sideAcc{name: n.Name, lang: lang}
				calleesMap[n.Name] = acc
			}
			acc.value += n.Value
			if depth == 1 {
				acc.direct = true
			}
			for _, ch := range n.Children {
				collectCallees(ch, depth+1, seen)
			}
			delete(seen, n.Name)
		} else {
			for _, ch := range n.Children {
				collectCallees(ch, depth+1, seen)
			}
		}
	}

	type ancestorInfo struct {
		name string
		lang string
	}

	var walk func(n flamegraph.ResponseFrame, ancestors []ancestorInfo, insideFocus bool)
	walk = func(n flamegraph.ResponseFrame, ancestors []ancestorInfo, insideFocus bool) {
		if matchesTarget(n.Name) {
			occurrences++
			matchedSet[n.Name] = struct{}{}
			if focusLang == "" && n.Language != "" {
				focusLang = n.Language
			}
			var childSum int64
			for _, ch := range n.Children {
				childSum += ch.Value
			}
			if self := n.Value - childSum; self > 0 {
				focusSelf += self
			}

			if !insideFocus {
				focusTotal += n.Value
				// Record callers once per ancestor name on this path.
				seenCaller := make(map[string]struct{}, len(ancestors))
				for idx, anc := range ancestors {
					if _, dup := seenCaller[anc.name]; dup {
						continue
					}
					seenCaller[anc.name] = struct{}{}
					acc, ok := callersMap[anc.name]
					if !ok {
						lang := anc.lang
						if lang == "" {
							lang = "Other"
						}
						acc = &sideAcc{name: anc.name, lang: lang}
						callersMap[anc.name] = acc
					}
					acc.value += n.Value
					if idx == len(ancestors)-1 {
						acc.direct = true
					}
				}
				// Record callees underneath this occurrence.
				seenCallee := map[string]struct{}{n.Name: {}}
				for _, ch := range n.Children {
					collectCallees(ch, 1, seenCallee)
				}
			}

			nextAnc := append(ancestors, ancestorInfo{name: n.Name, lang: n.Language})
			for _, ch := range n.Children {
				walk(ch, nextAnc, true)
			}
			return
		}

		nextAnc := append(ancestors, ancestorInfo{name: n.Name, lang: n.Language})
		for _, ch := range n.Children {
			walk(ch, nextAnc, insideFocus)
		}
	}

	for _, ch := range children {
		walk(ch, nil, false)
	}

	toSlice := func(m map[string]*sideAcc) []SandwichEntry {
		out := make([]SandwichEntry, 0, len(m))
		for _, a := range m {
			var pctFocus, pctTotal float64
			if focusTotal > 0 {
				pctFocus = roundPct(float64(a.value) / float64(focusTotal) * 100)
			}
			if total > 0 {
				pctTotal = roundPct(float64(a.value) / float64(total) * 100)
			}
			out = append(out, SandwichEntry{
				Name:           a.name,
				Language:       a.lang,
				Value:          a.value,
				ValueFormatted: formatProfileValue(a.value, profileType),
				PctOfFocus:     pctFocus,
				PctOfTotal:     pctTotal,
				Direct:         a.direct,
			})
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Value != out[j].Value {
				return out[i].Value > out[j].Value
			}
			return out[i].Name < out[j].Name
		})
		if len(out) > limit {
			out = out[:limit]
		}
		return out
	}

	matchedNames := make([]string, 0, len(matchedSet))
	for name := range matchedSet {
		matchedNames = append(matchedNames, name)
	}
	sort.Strings(matchedNames)

	if focusLang == "" {
		focusLang = "Other"
	}

	var selfPct, totalPct float64
	if total > 0 {
		selfPct = roundPct(float64(focusSelf) / float64(total) * 100)
		totalPct = roundPct(float64(focusTotal) / float64(total) * 100)
	}

	return SandwichResult{
		FunctionName:   trimmed,
		MatchedNames:   matchedNames,
		Language:       focusLang,
		Occurrences:    occurrences,
		Self:           focusSelf,
		SelfFormatted:  formatProfileValue(focusSelf, profileType),
		SelfPct:        selfPct,
		Total:          focusTotal,
		TotalFormatted: formatProfileValue(focusTotal, profileType),
		TotalPct:       totalPct,
		Callers:        toSlice(callersMap),
		Callees:        toSlice(calleesMap),
	}
}

type DiffFunctionRow struct {
	Name          string  `json:"name"`
	Language      string  `json:"language"`
	Status        string  `json:"status"` // "regression", "improvement", "new", "removed", "unchanged"
	BaseSelfPct   float64 `json:"base_self_pct"`
	CompSelfPct   float64 `json:"comp_self_pct"`
	SelfDeltaPct  float64 `json:"self_delta_pct"`
	BaseTotalPct  float64 `json:"base_total_pct"`
	CompTotalPct  float64 `json:"comp_total_pct"`
	TotalDeltaPct float64 `json:"total_delta_pct"`
	BaseSelf      int64   `json:"base_self"`
	CompSelf      int64   `json:"comp_self"`
}

type ProfileDiffSummary struct {
	BaseTotal          int64             `json:"base_total"`
	BaseTotalFormatted string            `json:"base_total_formatted"`
	CompTotal          int64             `json:"comp_total"`
	CompTotalFormatted string            `json:"comp_total_formatted"`
	VolumeChangePct    float64           `json:"volume_change_pct"`
	RegressionsCount   int               `json:"regressions_count"`
	ImprovementsCount  int               `json:"improvements_count"`
	NewFunctionsCount  int               `json:"new_functions_count"`
	RemovedCount       int               `json:"removed_functions_count"`
	TopRegressions     []DiffFunctionRow `json:"top_regressions"`
	TopImprovements    []DiffFunctionRow `json:"top_improvements"`
}

func computeProfileDiff(
	baseTotal int64, baseChildren []flamegraph.ResponseFrame,
	compTotal int64, compChildren []flamegraph.ResponseFrame,
	profileType, sortBy string, minAbsDeltaPct float64, limit int,
) ProfileDiffSummary {
	limit = clampLimit(limit, 20, 100)
	if minAbsDeltaPct <= 0 {
		minAbsDeltaPct = 0.05
	}

	baseStats, _, _ := computeTopFunctions(baseTotal, baseChildren, TopFunctionsOptions{
		ProfileType: profileType,
		Limit:       100000,
	})
	compStats, _, _ := computeTopFunctions(compTotal, compChildren, TopFunctionsOptions{
		ProfileType: profileType,
		Limit:       100000,
	})

	baseMap := make(map[string]FunctionStat, len(baseStats))
	for _, s := range baseStats {
		baseMap[s.Name] = s
	}
	compMap := make(map[string]FunctionStat, len(compStats))
	for _, s := range compStats {
		compMap[s.Name] = s
	}

	allNames := make(map[string]struct{}, len(baseMap)+len(compMap))
	for k := range baseMap {
		allNames[k] = struct{}{}
	}
	for k := range compMap {
		allNames[k] = struct{}{}
	}

	useTotal := strings.ToLower(strings.TrimSpace(sortBy)) == "total"

	var regressions []DiffFunctionRow
	var improvements []DiffFunctionRow
	var regCount, impCount, newCount, remCount int

	for name := range allNames {
		b, hasB := baseMap[name]
		c, hasC := compMap[name]

		lang := c.Language
		if lang == "" {
			lang = b.Language
		}
		if lang == "" {
			lang = "Other"
		}

		selfDelta := roundPct(c.SelfPct - b.SelfPct)
		totalDelta := roundPct(c.TotalPct - b.TotalPct)
		primaryDelta := selfDelta
		if useTotal {
			primaryDelta = totalDelta
		}

		status := "unchanged"
		switch {
		case !hasB && c.Total > 0:
			status = "new"
			newCount++
		case !hasC && b.Total > 0:
			status = "removed"
			remCount++
		case primaryDelta >= minAbsDeltaPct:
			status = "regression"
			regCount++
		case primaryDelta <= -minAbsDeltaPct:
			status = "improvement"
			impCount++
		}

		row := DiffFunctionRow{
			Name:          name,
			Language:      lang,
			Status:        status,
			BaseSelfPct:   b.SelfPct,
			CompSelfPct:   c.SelfPct,
			SelfDeltaPct:  selfDelta,
			BaseTotalPct:  b.TotalPct,
			CompTotalPct:  c.TotalPct,
			TotalDeltaPct: totalDelta,
			BaseSelf:      b.Self,
			CompSelf:      c.Self,
		}

		if primaryDelta >= minAbsDeltaPct {
			regressions = append(regressions, row)
		} else if primaryDelta <= -minAbsDeltaPct {
			improvements = append(improvements, row)
		}
	}

	deltaVal := func(r DiffFunctionRow) float64 {
		if useTotal {
			return r.TotalDeltaPct
		}
		return r.SelfDeltaPct
	}

	sort.Slice(regressions, func(i, j int) bool {
		return deltaVal(regressions[i]) > deltaVal(regressions[j])
	})
	sort.Slice(improvements, func(i, j int) bool {
		return deltaVal(improvements[i]) < deltaVal(improvements[j])
	})

	if len(regressions) > limit {
		regressions = regressions[:limit]
	}
	if len(improvements) > limit {
		improvements = improvements[:limit]
	}

	var volChange float64
	if baseTotal > 0 {
		volChange = roundPct(float64(compTotal-baseTotal) / float64(baseTotal) * 100)
	}

	return ProfileDiffSummary{
		BaseTotal:          baseTotal,
		BaseTotalFormatted: formatProfileValue(baseTotal, profileType),
		CompTotal:          compTotal,
		CompTotalFormatted: formatProfileValue(compTotal, profileType),
		VolumeChangePct:    volChange,
		RegressionsCount:   regCount,
		ImprovementsCount:  impCount,
		NewFunctionsCount:  newCount,
		RemovedCount:       remCount,
		TopRegressions:     regressions,
		TopImprovements:    improvements,
	}
}
