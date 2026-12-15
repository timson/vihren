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

package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"vihren/internal/flamegraph"
	"vihren/internal/model/request"
	"vihren/internal/model/response"
	"vihren/internal/stackframe"

	sq "github.com/Masterminds/squirrel"

	log "github.com/sirupsen/logrus"
	"golang.org/x/sync/errgroup"
)

const (
	day                            = time.Hour * 24
	defaultStep                    = "1 minute"
	frameQueryChunkLimitMultiplier = 3
	frameHashBatchSize             = 4096
	frameNameMaxConcurrency        = 4
	maxAncestorExpansionIters      = 16
)

var validIntervalRe = regexp.MustCompile(`(?i)^\s*([1-9][0-9]{0,4})\s+(second|minute|hour|day)s?\s*$`)

func sanitizeInterval(raw string) (string, bool) {
	m := validIntervalRe.FindStringSubmatch(raw)
	if len(m) != 3 {
		return "", false
	}
	return fmt.Sprintf("%s %s", m[1], strings.ToLower(m[2])), true
}

func resolveInterval(start, end time.Time, interval string) string {
	if strings.TrimSpace(interval) != "" {
		if clean, ok := sanitizeInterval(interval); ok {
			return clean
		}
		log.WithField("interval", interval).Warn("ignoring invalid interval parameter")
	}
	diff := end.Sub(start)
	if diff <= 0 {
		return "1 minute"
	}

	const maxBuckets = int64(180)
	target := time.Duration(int64(diff) / maxBuckets)
	if target <= 0 {
		target = time.Second
	}

	type cand struct {
		d   time.Duration
		txt string
	}
	cands := []cand{
		{1 * time.Second, "1 second"}, {2 * time.Second, "2 second"}, {5 * time.Second, "5 second"},
		{10 * time.Second, "10 second"}, {15 * time.Second, "15 second"}, {30 * time.Second, "30 second"},
		{1 * time.Minute, "1 minute"}, {2 * time.Minute, "2 minute"}, {5 * time.Minute, "5 minute"},
		{10 * time.Minute, "10 minute"}, {15 * time.Minute, "15 minute"}, {30 * time.Minute, "30 minute"},
		{1 * time.Hour, "1 hour"}, {2 * time.Hour, "2 hour"}, {3 * time.Hour, "3 hour"},
		{6 * time.Hour, "6 hour"}, {12 * time.Hour, "12 hour"},
		{24 * time.Hour, "1 day"}, {48 * time.Hour, "2 day"}, {7 * 24 * time.Hour, "7 day"},
	}

	for _, c := range cands {
		if c.d >= target {
			return c.txt
		}
	}
	return cands[len(cands)-1].txt
}

func normalizeRawFilterExpr(filterQuery string) string {
	q := strings.TrimSpace(filterQuery)
	if q == "" {
		return ""
	}
	// Strip legacy leading "AND " if a caller still includes it.
	if len(q) >= 4 && strings.EqualFold(q[:4], "AND ") {
		q = strings.TrimSpace(q[4:])
	}
	if q == "" {
		return ""
	}
	return "(" + q + ")"
}

func BuildConditionsSq(p *request.FiltersQuery, filterQuery string) (tablePrefix string, where sq.Sqlizer) {
	if clean := normalizeRawFilterExpr(filterQuery); clean != "" {
		return "", sq.Expr(clean) // raw override safely parenthesized
	}

	tablePrefix = "_all"
	parts := make([]sq.Sqlizer, 0, 5)

	if len(p.Namespace) > 0 {
		tablePrefix = ""
		parts = append(parts, sq.Eq{"Namespace": p.Namespace})
	}
	if len(p.ContainerName) > 0 {
		tablePrefix = ""
		parts = append(parts, sq.Eq{"ContainerName": p.ContainerName})
	}
	if len(p.HostName) > 0 {
		tablePrefix = ""
		parts = append(parts, sq.Eq{"HostName": p.HostName})
	}
	if len(p.InstanceType) > 0 {
		tablePrefix = ""
		parts = append(parts, sq.Eq{"InstanceType": p.InstanceType})
	}
	if len(p.Workload) > 0 {
		tablePrefix = ""
		parts = append(parts, sq.Eq{"ContainerEnvName": p.Workload})
	}

	if len(parts) == 0 {
		return tablePrefix, nil
	}
	return tablePrefix, sq.And(parts)
}

func buildMetricsConditions(p *request.FiltersQuery, filterQuery string) sq.Sqlizer {
	if clean := normalizeRawFilterExpr(filterQuery); clean != "" &&
		!strings.Contains(clean, "Namespace") &&
		!strings.Contains(clean, "ContainerName") &&
		!strings.Contains(clean, "ContainerEnvName") {
		return sq.Expr(clean)
	}
	if p == nil {
		return nil
	}
	parts := make([]sq.Sqlizer, 0, 2)
	if len(p.HostName) > 0 {
		parts = append(parts, sq.Eq{"HostName": p.HostName})
	}
	if len(p.InstanceType) > 0 {
		parts = append(parts, sq.Eq{"InstanceType": p.InstanceType})
	}
	if len(parts) == 0 {
		return nil
	}
	return sq.And(parts)
}

func getTableName(table string, tablePrefix string) string {
	if table == "raw" {
		return StacksQueryTable
	}
	if table == "1day_historical" {
		return fmt.Sprintf("%s_1day", StacksQueryTable)
	}
	return fmt.Sprintf("%s_%s%s", StacksQueryTable, table, tablePrefix)
}

type framePair struct {
	Hash       int64
	ParentHash int64
	Samples    int64
}

type frameAggregate struct {
	Samples       int64
	ParentSamples map[int64]int64
}

func scanFramePairs(rows *sql.Rows) ([]framePair, error) {
	pairs := make([]framePair, 0, 1024)
	for rows.Next() {
		var hash, parentHash int64
		var samples int64
		err := rows.Scan(&hash, &parentHash, &samples)
		if err != nil {
			log.WithError(err).Error("scan frame pair row failed")
			continue
		}
		if samples == 0 {
			continue
		}
		pairs = append(pairs, framePair{Hash: hash, ParentHash: parentHash, Samples: samples})
	}
	return pairs, rows.Err()
}

func mergeFramePairs(dst map[int64]*frameAggregate, pairs []framePair) {
	for _, p := range pairs {
		agg, ok := dst[p.Hash]
		if !ok {
			agg = &frameAggregate{ParentSamples: make(map[int64]int64)}
			dst[p.Hash] = agg
		}
		agg.Samples += p.Samples
		agg.ParentSamples[p.ParentHash] += p.Samples
	}
}

func mergeFrameAggregates(dst map[int64]*frameAggregate, src map[int64]*frameAggregate) {
	for hash, srcAgg := range src {
		dstAgg, ok := dst[hash]
		if !ok {
			dstAgg = &frameAggregate{ParentSamples: make(map[int64]int64)}
			dst[hash] = dstAgg
		}
		dstAgg.Samples += srcAgg.Samples
		for parentHash, samples := range srcAgg.ParentSamples {
			dstAgg.ParentSamples[parentHash] += samples
		}
	}
}

func stableParentHash(parentWeights map[int64]int64) int64 {
	if len(parentWeights) == 0 {
		return 0
	}
	var parent int64
	var maxSamples int64 = -1
	first := true
	for candidate, samples := range parentWeights {
		if first || samples > maxSamples || (samples == maxSamples && candidate < parent) {
			parent = candidate
			maxSamples = samples
			first = false
		}
	}
	return parent
}

func topFrameHashes(aggregates map[int64]*frameAggregate, n int) []int64 {
	if n <= 0 || len(aggregates) == 0 {
		return nil
	}
	hashes := make([]int64, 0, len(aggregates))
	for hash := range aggregates {
		hashes = append(hashes, hash)
	}
	sort.Slice(hashes, func(i, j int) bool {
		si := aggregates[hashes[i]].Samples
		sj := aggregates[hashes[j]].Samples
		if si == sj {
			return hashes[i] < hashes[j]
		}
		return si > sj
	})
	if n > len(hashes) {
		n = len(hashes)
	}
	return hashes[:n]
}

func hashSet(hashes []int64) map[int64]struct{} {
	out := make(map[int64]struct{}, len(hashes))
	for _, hash := range hashes {
		out[hash] = struct{}{}
	}
	return out
}

func sortedHashes(set map[int64]struct{}) []int64 {
	out := make([]int64, 0, len(set))
	for hash := range set {
		out = append(out, hash)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func expandKnownAncestors(selected map[int64]struct{}, aggregates map[int64]*frameAggregate) bool {
	changed := false
	for {
		expanded := false
		for hash := range selected {
			agg, ok := aggregates[hash]
			if !ok {
				continue
			}
			parentHash := stableParentHash(agg.ParentSamples)
			if parentHash == 0 {
				continue
			}
			if _, ok := selected[parentHash]; ok {
				continue
			}
			if _, ok := aggregates[parentHash]; !ok {
				continue
			}
			selected[parentHash] = struct{}{}
			expanded = true
			changed = true
		}
		if !expanded {
			return changed
		}
	}
}

func missingAncestors(selected map[int64]struct{}, aggregates map[int64]*frameAggregate) []int64 {
	missing := make(map[int64]struct{})
	for hash := range selected {
		agg, ok := aggregates[hash]
		if !ok {
			continue
		}
		parentHash := stableParentHash(agg.ParentSamples)
		if parentHash == 0 {
			continue
		}
		if _, ok := selected[parentHash]; ok {
			continue
		}
		if _, ok := aggregates[parentHash]; ok {
			continue
		}
		missing[parentHash] = struct{}{}
	}
	return sortedHashes(missing)
}

func buildFramesFromAggregates(aggregates map[int64]*frameAggregate, selected map[int64]struct{}) map[int64]stackframe.Frame {
	frames := make(map[int64]stackframe.Frame, len(selected))
	for hash := range selected {
		agg, ok := aggregates[hash]
		if !ok {
			continue
		}
		parentHash := stableParentHash(agg.ParentSamples)
		frames[hash] = stackframe.Frame{
			Hash:       hash,
			ParentHash: parentHash,
			Name:       "",
			Children:   make(map[int64]bool),
			Samples:    agg.Samples,
			IsRoot:     parentHash == 0,
		}
	}
	return frames
}

func calcFrameChunkLimit(stacksNum int) int {
	stacksNum = effectiveStacksNum(stacksNum)
	return stacksNum * frameQueryChunkLimitMultiplier
}

func effectiveStacksNum(stacksNum int) int {
	if stacksNum <= 0 {
		return 10_000
	}
	return stacksNum
}

func frameNamesTimeRange(start, end time.Time) (time.Time, time.Time) {
	startDay := start.Truncate(day)
	endDay := end.Truncate(day)
	if !end.Equal(endDay) {
		endDay = endDay.Add(day)
	}
	if !startDay.Before(endDay) {
		endDay = startDay.Add(day)
	}
	return startDay, endDay
}

func splitHashBatches(hashes []int64, size int) [][]int64 {
	if len(hashes) == 0 {
		return nil
	}
	if size <= 0 {
		size = len(hashes)
	}
	out := make([][]int64, 0, (len(hashes)+size-1)/size)
	for start := 0; start < len(hashes); start += size {
		end := start + size
		if end > len(hashes) {
			end = len(hashes)
		}
		batch := make([]int64, end-start)
		copy(batch, hashes[start:end])
		out = append(out, batch)
	}
	return out
}

func profileTypeCondition(profileType string) sq.Sqlizer {
	pt := request.NormalizeProfileType(profileType)
	if pt == request.DefaultProfileType {
		// Include empty string so rows migrated from legacy schemas (pre-ProfileType)
		// are seamlessly queried as "cpu".
		return sq.Eq{"ProfileType": []string{request.DefaultProfileType, ""}}
	}
	return sq.Eq{"ProfileType": pt}
}

func (c *ChDBClient) queryFramePairs(
	ctx context.Context,
	entry *log.Entry,
	tableName string,
	service string,
	profileType string,
	tr Chunk,
	conds sq.Sqlizer,
	limit int,
	hashes []int64,
) ([]framePair, error) {
	qb := sq.
		Select("CallStackHash", "CallStackParent", "toInt64(sum(NumSamples)) AS SumNumSamples").
		From(tableName).
		Where(sq.Eq{"Service": service}).
		Where(profileTypeCondition(profileType)).
		Where("Timestamp >= ? AND Timestamp < ?", tr.Start, tr.End).
		GroupBy("CallStackHash, CallStackParent")

	if len(hashes) > 0 {
		qb = qb.Where(sq.Eq{"CallStackHash": hashes})
	}
	if conds != nil {
		qb = qb.Where(conds)
	}
	if limit > 0 {
		qb = qb.OrderBy("SumNumSamples DESC").Limit(uint64(limit))
	}

	query, args, err := qb.ToSql()
	if err != nil {
		return nil, err
	}
	return QueryRows[[]framePair](ctx, c.client, entry, query, args, scanFramePairs)
}

func (c *ChDBClient) fetchFramePairsByHashes(
	ctx context.Context,
	params request.FlameGraphQuery,
	timeRanges []Chunk,
	tablePrefix string,
	conds sq.Sqlizer,
	hashes []int64,
) (map[int64]*frameAggregate, error) {
	aggregates := make(map[int64]*frameAggregate)
	if len(hashes) == 0 {
		return aggregates, nil
	}

	batches := splitHashBatches(hashes, frameHashBatchSize)
	var eg errgroup.Group
	var mu sync.Mutex

	for _, timeRange := range timeRanges {
		tr := timeRange
		tableName := getTableName(tr.Table, tablePrefix)
		for _, hashBatch := range batches {
			batch := hashBatch
			entry := log.WithFields(log.Fields{
				"service": params.Service,
				"table":   tableName,
				"start":   tr.Start,
				"end":     tr.End,
				"hashes":  len(batch),
			})
			eg.Go(func() error {
				pairs, err := c.queryFramePairs(ctx, entry, tableName, params.Service, params.ProfileType, tr, conds, 0, batch)
				if err != nil {
					return err
				}
				if len(pairs) == 0 {
					return nil
				}
				mu.Lock()
				mergeFramePairs(aggregates, pairs)
				mu.Unlock()
				return nil
			})
		}
	}

	if err := eg.Wait(); err != nil {
		return nil, err
	}
	return aggregates, nil
}

func scanFrameNames(rows *sql.Rows) (map[int64]string, error) {
	names := make(map[int64]string)
	for rows.Next() {
		var hash int64
		var name string
		if err := rows.Scan(&hash, &name); err != nil {
			log.WithError(err).Error("scan frame name row failed")
			continue
		}
		names[hash] = name
	}
	return names, rows.Err()
}

func (c *ChDBClient) fetchFrameNames(
	ctx context.Context,
	service string,
	hashes []int64,
	start time.Time,
	end time.Time,
) (map[int64]string, error) {
	names := make(map[int64]string)
	if len(hashes) == 0 {
		return names, nil
	}

	startDay, endDay := frameNamesTimeRange(start, end)
	batches := splitHashBatches(hashes, frameHashBatchSize)
	entry := log.WithFields(log.Fields{"service": service, "table": "flamedb.samples_name"})

	var (
		mu sync.Mutex
		eg errgroup.Group
	)
	eg.SetLimit(frameNameMaxConcurrency)

	for _, hashBatch := range batches {
		batch := hashBatch
		eg.Go(func() error {
			qb := sq.
				Select("CallStackHash", "any(CallStackName) AS CallStackName").
				From("flamedb.samples_name").
				Where(sq.Eq{"Service": service}).
				Where("Timestamp >= ? AND Timestamp < ?", startDay, endDay).
				Where(sq.Eq{"CallStackHash": batch}).
				GroupBy("CallStackHash").
				Suffix("SETTINGS max_query_size=4194304")

			query, args, err := qb.ToSql()
			if err != nil {
				return err
			}

			batchNames, err := QueryRows[map[int64]string](ctx, c.client, entry, query, args, scanFrameNames)
			if err != nil {
				return err
			}
			mu.Lock()
			for hash, name := range batchNames {
				names[hash] = name
			}
			mu.Unlock()
			return nil
		})
	}
	if err := eg.Wait(); err != nil {
		return nil, err
	}
	return names, nil
}

func (c *ChDBClient) GetTopFrames(ctx context.Context, params request.FlameGraphQuery, filterQuery string) (*flamegraph.Graph, error) {
	var eg errgroup.Group
	var mu sync.Mutex

	graph := flamegraph.NewGraph()
	timeRanges, err := BuildChunksWithRawCutoff(params.StartTime, params.EndTime, params.Resolution, c.rawRetentionCutoff(time.Now()))
	if err != nil {
		return nil, err
	}
	tablePrefix, conds := BuildConditionsSq(&params.FiltersQuery, filterQuery)
	chunkLimit := calcFrameChunkLimit(params.StacksNum)
	aggregates := make(map[int64]*frameAggregate)

	for _, timeRange := range timeRanges {
		tr := timeRange
		tableName := getTableName(tr.Table, tablePrefix)
		entry := log.WithFields(log.Fields{
			"service": params.Service,
			"table":   tableName,
			"start":   tr.Start,
			"end":     tr.End,
			"limit":   chunkLimit,
		})

		eg.Go(func() error {
			pairs, queryErr := c.queryFramePairs(ctx, entry, tableName, params.Service, params.ProfileType, tr, conds, chunkLimit, nil)
			if queryErr != nil {
				return queryErr
			}
			if len(pairs) == 0 {
				return nil
			}
			mu.Lock()
			mergeFramePairs(aggregates, pairs)
			mu.Unlock()
			return nil
		})
	}

	if err := eg.Wait(); err != nil {
		return nil, fmt.Errorf("unable fetch flamegraph from DB: %w", err)
	}

	if len(aggregates) > 0 {
		conflicts := 0
		for _, agg := range aggregates {
			if len(agg.ParentSamples) > 1 {
				conflicts++
			}
		}
		if conflicts > 0 {
			log.WithFields(log.Fields{
				"service":         params.Service,
				"conflict_hashes": conflicts,
			}).Warn("multiple parent candidates detected for frame hashes")
		}

		selected := hashSet(topFrameHashes(aggregates, effectiveStacksNum(params.StacksNum)))
		for iter := 0; iter < maxAncestorExpansionIters; iter++ {
			expanded := expandKnownAncestors(selected, aggregates)
			missing := missingAncestors(selected, aggregates)
			if len(missing) == 0 {
				if !expanded {
					break
				}
				continue
			}

			fetched, fetchErr := c.fetchFramePairsByHashes(ctx, params, timeRanges, tablePrefix, conds, missing)
			if fetchErr != nil {
				return nil, fmt.Errorf("unable fetch flamegraph ancestors: %w", fetchErr)
			}
			if len(fetched) == 0 {
				log.WithFields(log.Fields{
					"service":           params.Service,
					"missing_ancestors": len(missing),
				}).Warn("unable to resolve all missing ancestors for top frames")
				break
			}
			mergeFrameAggregates(aggregates, fetched)
		}
		expandKnownAncestors(selected, aggregates)
		graph.UpdateFrames(buildFramesFromAggregates(aggregates, selected))
	}

	if len(graph.Frames) > 0 {
		hashes := make([]int64, 0, len(graph.Frames))
		for hash := range graph.Frames {
			hashes = append(hashes, hash)
		}

		names, err := c.fetchFrameNames(ctx, params.Service, hashes, params.StartTime, params.EndTime)
		if err != nil {
			return nil, err
		}

		for hash, name := range names {
			frame := graph.Frames[hash]
			frame.Name = name
			graph.Frames[hash] = frame
		}
	}

	_, err = graph.PrepareFrames(0)
	if err != nil {
		return nil, err
	}

	return &graph, nil
}

func (c *ChDBClient) FetchInstanceTypeCount(ctx context.Context, params request.QueryMetaQuery,
	filterQuery string) ([]response.InstanceTypeCount, error) {
	entry := log.WithField("service", params.Service)
	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	query := sq.Select("InstanceType, COUNT(DISTINCT HostName) as InstanceCount").
		From("flamedb.samples_1min").
		Where(sq.Eq{"Service": params.Service}).
		Where(profileTypeCondition(params.ProfileType)).
		Where("InstanceType != ''").
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin).
		GroupBy("InstanceType").
		OrderBy("InstanceCount DESC")

	_, query = ApplyParams(query, &params.FiltersQuery, filterQuery)

	return SelectAllSq[response.InstanceTypeCount](ctx, c.client, entry, query, func(rows *sql.Rows) (response.InstanceTypeCount, error) {
		result := response.InstanceTypeCount{}
		err := rows.Scan(&result.InstanceType, &result.InstanceCount)
		return result, err
	})
}

func (c *ChDBClient) FetchFieldValues(ctx context.Context, field string, params request.QueryMetaQuery,
	filterQuery string) ([]string, error) {
	entry := log.WithFields(log.Fields{
		"service": params.Service,
		"field":   field,
	})
	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	qb := sq.Select(field).From("flamedb.samples_1min").
		Where(sq.Eq{"Service": params.Service}).
		Where(profileTypeCondition(params.ProfileType)).
		Where(fmt.Sprintf("%s != ''", field)).
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin).
		GroupBy(field).
		OrderBy(fmt.Sprintf("%s ASC", field))

	entry.Debug(qb.ToSql())

	_, qb = ApplyParams(qb, &params.FiltersQuery, filterQuery)

	return SelectAllSq[string](ctx, c.client, entry, qb, func(r *sql.Rows) (string, error) {
		var s string
		return s, r.Scan(&s)
	})
}

func (c *ChDBClient) FetchProfileTypes(ctx context.Context, params request.QueryMetaQuery,
	filterQuery string) ([]string, error) {
	entry := log.WithField("service", params.Service)
	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	qb := sq.Select("DISTINCT if(ProfileType = '', 'cpu', ProfileType) AS ProfileType").
		From("flamedb.samples_1min").
		Where(sq.Eq{"Service": params.Service}).
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin)

	_, qb = ApplyParams(qb, &params.FiltersQuery, filterQuery)

	types, err := SelectAllSq[string](ctx, c.client, entry, qb, func(r *sql.Rows) (string, error) {
		var s string
		return s, r.Scan(&s)
	})
	if err != nil {
		return nil, err
	}

	rank := map[string]int{"cpu": 0, "offcpu": 1, "allocation": 2}
	sort.Slice(types, func(i, j int) bool {
		ri, oki := rank[types[i]]
		rj, okj := rank[types[j]]
		if oki && okj {
			return ri < rj
		}
		if oki != okj {
			return oki
		}
		return types[i] < types[j]
	})
	return types, nil
}

// minuteTableRange aligns a query window to flamedb.samples_1min's 1-minute bucket timestamps
// (toStartOfMinute) so opening-minute samples are not dropped on non-minute-aligned windows.
func minuteTableRange(start, end time.Time) (time.Time, time.Time) {
	s := start.UTC().Truncate(time.Minute)
	e := end.UTC()
	if !e.After(s) {
		e = s.Add(time.Minute)
	}
	return s, e
}

// hourTableRange aligns a query window to flamedb.samples_1hour's 1-hour bucket timestamps
// (toStartOfHour) so opening-hour samples are not dropped on non-hour-aligned windows.
func hourTableRange(start, end time.Time) (time.Time, time.Time) {
	s := start.UTC().Truncate(time.Hour)
	e := end.UTC()
	if !e.After(s) {
		e = s.Add(time.Hour)
	}
	return s, e
}

func (c *ChDBClient) FetchSampleCount(ctx context.Context, params request.QueryMetaQuery,
	filterQuery string) ([]response.SamplePoint, error) {
	interval := resolveInterval(params.StartTime, params.EndTime, params.Interval)
	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	entry := log.WithField("service", params.Service)
	query := sq.Select(fmt.Sprintf("toStartOfInterval(Timestamp, INTERVAL %s) as Datetime, toInt64(SUM(NumSamples))", interval)).
		From("flamedb.samples_1min").
		Where(sq.Eq{"Service": params.Service}).
		Where(profileTypeCondition(params.ProfileType)).
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin).
		GroupBy("Datetime").
		OrderBy("Datetime ASC").
		Suffix(fmt.Sprintf("WITH FILL STEP INTERVAL %s", interval))
	_, query = ApplyParams(query, &params.FiltersQuery, filterQuery)

	return SelectAllSq[response.SamplePoint](ctx, c.client, entry, query, func(rows *sql.Rows) (response.SamplePoint, error) {
		sp := response.SamplePoint{}
		err := rows.Scan(&sp.Time, &sp.Samples)
		return sp, err
	})
}

func (c *ChDBClient) FetchMetricsGraph(ctx context.Context, params request.MetricsSummaryQuery,
	filterQuery string) ([]response.MetricsSummary, error) {
	entry := log.WithField("service", params.Service)
	interval := resolveInterval(params.StartTime, params.EndTime, params.Interval)
	percentile := float64(params.Percentile) / 100.0

	query := sq.
		Select(
			fmt.Sprintf("toStartOfInterval(Timestamp, INTERVAL %s) AS Datetime", interval),
			"ifNull(avg(CPUAverageUsedPercent), 0.0) AS AvgCPU",
			"ifNull(max(CPUAverageUsedPercent), 0.0) AS MaxCPU",
			"ifNull(avg(MemoryAverageUsedPercent), 0.0) AS AvgMemory",
			"ifNull(max(MemoryAverageUsedPercent), 0.0) AS MaxMemory",
			fmt.Sprintf("ifNull(quantile(%f)(MemoryAverageUsedPercent), 0.0) AS PercentileMemory", percentile),
			"if(countIf(mapContains(ExtMetrics, 'psi.cpu.some')) > 0, avgIf(ExtMetrics['psi.cpu.some'], mapContains(ExtMetrics, 'psi.cpu.some')), -1.0) AS PsiCpuSome",
			"if(countIf(mapContains(ExtMetrics, 'psi.io.some')) > 0, avgIf(ExtMetrics['psi.io.some'], mapContains(ExtMetrics, 'psi.io.some')), -1.0) AS PsiIoSome",
			"if(countIf(mapContains(ExtMetrics, 'psi.io.full')) > 0, avgIf(ExtMetrics['psi.io.full'], mapContains(ExtMetrics, 'psi.io.full')), -1.0) AS PsiIoFull",
			"if(countIf(mapContains(ExtMetrics, 'psi.memory.some')) > 0, avgIf(ExtMetrics['psi.memory.some'], mapContains(ExtMetrics, 'psi.memory.some')), -1.0) AS PsiMemSome",
			"if(countIf(mapContains(ExtMetrics, 'psi.memory.full')) > 0, avgIf(ExtMetrics['psi.memory.full'], mapContains(ExtMetrics, 'psi.memory.full')), -1.0) AS PsiMemFull",
		).
		From(MetricsTable).
		Where(sq.Eq{"Service": params.Service}).
		Where("Timestamp BETWEEN ? AND ?", params.StartTime, params.EndTime).
		GroupBy("Datetime").
		OrderBy("Datetime ASC").
		Suffix(fmt.Sprintf("WITH FILL STEP INTERVAL %s INTERPOLATE(PsiCpuSome AS -1.0, PsiIoSome AS -1.0, PsiIoFull AS -1.0, PsiMemSome AS -1.0, PsiMemFull AS -1.0)", interval))

	if metricsWhere := buildMetricsConditions(&request.FiltersQuery{
		HostName:     params.HostName,
		InstanceType: params.InstanceType,
	}, filterQuery); metricsWhere != nil {
		query = query.Where(metricsWhere)
	}

	return SelectAllSq[response.MetricsSummary](ctx, c.client, entry, query, func(rows *sql.Rows) (response.MetricsSummary, error) {
		ms := response.MetricsSummary{}
		var psiCpuSome, psiIoSome, psiIoFull, psiMemSome, psiMemFull float64
		err := rows.Scan(
			&ms.Time,
			&ms.AvgCpu,
			&ms.MaxCpu,
			&ms.AvgMemory,
			&ms.MaxMemory,
			&ms.PercentileMemory,
			&psiCpuSome,
			&psiIoSome,
			&psiIoFull,
			&psiMemSome,
			&psiMemFull,
		)
		if err != nil {
			return ms, err
		}
		psiValues := map[string]float64{}
		if psiCpuSome >= 0 {
			psiValues["psi.cpu.some"] = psiCpuSome
		}
		if psiIoSome >= 0 {
			psiValues["psi.io.some"] = psiIoSome
		}
		if psiIoFull >= 0 {
			psiValues["psi.io.full"] = psiIoFull
		}
		if psiMemSome >= 0 {
			psiValues["psi.memory.some"] = psiMemSome
		}
		if psiMemFull >= 0 {
			psiValues["psi.memory.full"] = psiMemFull
		}
		if len(psiValues) > 0 {
			ms.ExtMetrics = psiValues
		}
		return ms, nil
	})
}

func (c *ChDBClient) FetchSummaryStats(ctx context.Context, params request.SummaryQuery,
	filterQuery string) (response.SummaryStats, error) {
	entry := log.WithField("service", params.Service)

	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	samplesQuery := sq.
		Select(
			"toInt64(ifNull(sum(NumSamples), 0)) AS Samples",
			"ifNull(uniq(HostName), 0) AS Nodes",
		).
		From("flamedb.samples_1min").
		Where(sq.Eq{"Service": params.Service}).
		Where(profileTypeCondition(params.ProfileType)).
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin)
	_, samplesQuery = ApplyParams(samplesQuery, &params.FiltersQuery, filterQuery)

	metricsPerMin := sq.
		Select(
			"toStartOfMinute(Timestamp) AS Minute",
			"count() AS Cnt",
			"sum(CPUAverageUsedPercent) AS SumCpu",
			"avg(CPUAverageUsedPercent) AS MinuteAvgCpu",
			"max(CPUAverageUsedPercent) AS MinuteMaxCpu",
			"sum(MemoryAverageUsedPercent) AS SumMemory",
			"avg(MemoryAverageUsedPercent) AS MinuteAvgMemory",
			"max(MemoryAverageUsedPercent) AS MinuteMaxMemory",
		).
		From(MetricsTable).
		Where(sq.Eq{"Service": params.Service}).
		Where("Timestamp BETWEEN ? AND ?", params.StartTime, params.EndTime).
		GroupBy("Minute")
	if metricsWhere := buildMetricsConditions(&params.FiltersQuery, filterQuery); metricsWhere != nil {
		metricsPerMin = metricsPerMin.Where(metricsWhere)
	}

	metricsQuery := sq.
		Select(
			"ifNull(sum(SumCpu) / nullIf(sum(Cnt), 0), 0) AS AvgCpu",
			"ifNull(max(MinuteMaxCpu), 0) AS MaxCpu",
			"ifNull(argMax(MinuteAvgCpu, Minute), 0) AS CurrentCpu",
			"ifNull(sum(SumMemory) / nullIf(sum(Cnt), 0), 0) AS AvgMemory",
			"ifNull(max(MinuteMaxMemory), 0) AS MaxMemory",
			"ifNull(argMax(MinuteAvgMemory, Minute), 0) AS CurrentMemory",
		).
		FromSelect(metricsPerMin, "m")

	var samplesAgg, metricsAgg response.SummaryStats
	var eg errgroup.Group

	eg.Go(func() error {
		var err error
		samplesAgg, err = SelectOneSq[response.SummaryStats](ctx, c.client, entry, samplesQuery, func(rows *sql.Rows) (response.SummaryStats, error) {
			out := response.SummaryStats{}
			return out, rows.Scan(&out.Samples, &out.Nodes)
		})
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		return err
	})

	eg.Go(func() error {
		var err error
		metricsAgg, err = SelectOneSq[response.SummaryStats](ctx, c.client, entry, metricsQuery, func(rows *sql.Rows) (response.SummaryStats, error) {
			out := response.SummaryStats{}
			return out, rows.Scan(&out.AvgCpu, &out.MaxCpu, &out.CurrentCpu, &out.AvgMemory, &out.MaxMemory, &out.CurrentMemory)
		})
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		return err
	})

	if err := eg.Wait(); err != nil {
		return response.SummaryStats{}, err
	}

	return response.SummaryStats{
		Samples:       samplesAgg.Samples,
		Nodes:         samplesAgg.Nodes,
		AvgCpu:        metricsAgg.AvgCpu,
		MaxCpu:        metricsAgg.MaxCpu,
		CurrentCpu:    metricsAgg.CurrentCpu,
		AvgMemory:     metricsAgg.AvgMemory,
		MaxMemory:     metricsAgg.MaxMemory,
		CurrentMemory: metricsAgg.CurrentMemory,
	}, nil
}

func (c *ChDBClient) FetchServices(ctx context.Context, params request.ServicesQuery) ([]string, error) {
	entry := log.WithFields(log.Fields{"start": params.StartTime, "end": params.EndTime})
	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	qb := sq.Select("DISTINCT Service").
		From("flamedb.samples_1min").
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin).
		OrderBy("Service ASC")
	return SelectAllSq[string](ctx, c.client, entry, qb, func(r *sql.Rows) (string, error) {
		var s string
		return s, r.Scan(&s)
	})
}

func sortProfileTypesCanonical(types []string) []string {
	rank := map[string]int{"cpu": 0, "offcpu": 1, "allocation": 2}
	sort.Slice(types, func(i, j int) bool {
		ri, oki := rank[types[i]]
		rj, okj := rank[types[j]]
		if oki && okj {
			return ri < rj
		}
		if oki != okj {
			return oki
		}
		return types[i] < types[j]
	})
	return types
}

func (c *ChDBClient) FetchServicesOverview(ctx context.Context, params request.ServicesQuery) ([]response.ServiceOverview, error) {
	entry := log.WithFields(log.Fields{"start": params.StartTime, "end": params.EndTime})

	type sampleRow struct {
		Service    string
		CPUSamples int64
		OffCPUUs   int64
		Nodes      int
		ProfileCSV string
		LastSeen   time.Time
	}
	type metricRow struct {
		Service       string
		AvgCpu        float64
		MaxCpu        float64
		CurrentCpu    float64
		AvgMemory     float64
		MaxMemory     float64
		CurrentMemory float64
		MaxPsiCpu     float64
		MaxPsiIo      float64
		MaxPsiMemory  float64
	}

	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	samplesQb := sq.Select(
		"Service",
		"toInt64(sumIf(NumSamples, ProfileType IN ('cpu', ''))) AS CPUSamples",
		"toInt64(sumIf(NumSamples, ProfileType = 'offcpu')) AS OffCPUUs",
		"uniq(HostName) AS Nodes",
		"arrayStringConcat(arraySort(groupUniqArray(if(ProfileType = '', 'cpu', ProfileType))), ',') AS ProfileTypesCSV",
		"max(Timestamp) AS LastSeen",
	).
		From("flamedb.samples_1min").
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin).
		GroupBy("Service").
		OrderBy("Service ASC")

	metricsPerMin := sq.Select(
		"Service",
		"toStartOfMinute(Timestamp) AS Minute",
		"count() AS Cnt",
		"sum(CPUAverageUsedPercent) AS SumCpu",
		"avg(CPUAverageUsedPercent) AS MinuteAvgCpu",
		"max(CPUAverageUsedPercent) AS MinuteMaxCpu",
		"sum(MemoryAverageUsedPercent) AS SumMemory",
		"avg(MemoryAverageUsedPercent) AS MinuteAvgMemory",
		"max(MemoryAverageUsedPercent) AS MinuteMaxMemory",
		"ifNull(maxIf(ExtMetrics['psi.cpu.some'], mapContains(ExtMetrics, 'psi.cpu.some')), 0) AS MinuteMaxPsiCpu",
		"ifNull(maxIf(ExtMetrics['psi.io.some'], mapContains(ExtMetrics, 'psi.io.some')), 0) AS MinuteMaxPsiIo",
		"ifNull(maxIf(ExtMetrics['psi.memory.some'], mapContains(ExtMetrics, 'psi.memory.some')), 0) AS MinuteMaxPsiMemory",
	).
		From(MetricsTable).
		Where("Timestamp BETWEEN ? AND ?", params.StartTime, params.EndTime).
		GroupBy("Service", "Minute")

	metricsQb := sq.Select(
		"Service",
		"ifNull(sum(SumCpu) / nullIf(sum(Cnt), 0), 0)",
		"ifNull(max(MinuteMaxCpu), 0)",
		"ifNull(argMax(MinuteAvgCpu, Minute), 0)",
		"ifNull(sum(SumMemory) / nullIf(sum(Cnt), 0), 0)",
		"ifNull(max(MinuteMaxMemory), 0)",
		"ifNull(argMax(MinuteAvgMemory, Minute), 0)",
		"ifNull(max(MinuteMaxPsiCpu), 0)",
		"ifNull(max(MinuteMaxPsiIo), 0)",
		"ifNull(max(MinuteMaxPsiMemory), 0)",
	).
		FromSelect(metricsPerMin, "m").
		GroupBy("Service")

	var (
		sampleRows []sampleRow
		metricRows []metricRow
		eg         errgroup.Group
	)

	eg.Go(func() error {
		var err error
		sampleRows, err = SelectAllSq[sampleRow](ctx, c.client, entry, samplesQb, func(r *sql.Rows) (sampleRow, error) {
			var row sampleRow
			err := r.Scan(&row.Service, &row.CPUSamples, &row.OffCPUUs, &row.Nodes, &row.ProfileCSV, &row.LastSeen)
			return row, err
		})
		return err
	})

	eg.Go(func() error {
		var err error
		metricRows, err = SelectAllSq[metricRow](ctx, c.client, entry, metricsQb, func(r *sql.Rows) (metricRow, error) {
			var row metricRow
			err := r.Scan(
				&row.Service,
				&row.AvgCpu,
				&row.MaxCpu,
				&row.CurrentCpu,
				&row.AvgMemory,
				&row.MaxMemory,
				&row.CurrentMemory,
				&row.MaxPsiCpu,
				&row.MaxPsiIo,
				&row.MaxPsiMemory,
			)
			return row, err
		})
		return err
	})

	if err := eg.Wait(); err != nil {
		return nil, err
	}

	metricsByService := make(map[string]metricRow, len(metricRows))
	for _, m := range metricRows {
		metricsByService[m.Service] = m
	}

	out := make([]response.ServiceOverview, 0, len(sampleRows))
	for _, s := range sampleRows {
		var types []string
		for _, part := range strings.Split(s.ProfileCSV, ",") {
			part = strings.TrimSpace(part)
			if part != "" {
				types = append(types, part)
			}
		}
		if len(types) == 0 {
			types = []string{"cpu"}
		}
		sortProfileTypesCanonical(types)

		m := metricsByService[s.Service]
		out = append(out, response.ServiceOverview{
			Service:       s.Service,
			ProfileTypes:  types,
			Nodes:         s.Nodes,
			CPUSamples:    s.CPUSamples,
			OffCPUUs:      s.OffCPUUs,
			AvgCpu:        m.AvgCpu,
			MaxCpu:        m.MaxCpu,
			CurrentCpu:    m.CurrentCpu,
			AvgMemory:     m.AvgMemory,
			MaxMemory:     m.MaxMemory,
			CurrentMemory: m.CurrentMemory,
			MaxPsiCpu:     m.MaxPsiCpu,
			MaxPsiIo:      m.MaxPsiIo,
			MaxPsiMemory:  m.MaxPsiMemory,
			LastSeen:      s.LastSeen,
		})
	}
	return out, nil
}

func (c *ChDBClient) FetchFunctionTimeline(ctx context.Context, params request.QueryMetaQuery,
	filterQuery string) ([]response.SampleCountByFunction, error) {
	fnName := strings.TrimSpace(params.FunctionName)
	if fnName == "" {
		return []response.SampleCountByFunction{}, nil
	}

	entry := log.WithFields(log.Fields{
		"service":  params.Service,
		"function": fnName,
	})
	useHourly := params.EndTime.Sub(params.StartTime) > 24*time.Hour ||
		params.StartTime.Before(c.rawRetentionCutoff(time.Now()))

	interval := resolveInterval(params.StartTime, params.EndTime, params.Interval)
	lowerInterval := strings.ToLower(strings.TrimSpace(interval))
	if useHourly && (strings.HasSuffix(lowerInterval, "second") || strings.HasSuffix(lowerInterval, "minute")) {
		// flamedb.samples_1hour has 1-hour resolution; align numerator and denominator to >=1 hour.
		interval = "1 hour"
	} else if strings.HasSuffix(lowerInterval, "second") {
		// flamedb.samples_1min has 1-minute resolution; align numerator and denominator to >=1 minute.
		interval = "1 minute"
	}
	totalsParams := params
	totalsParams.Interval = interval
	queryStart, queryEnd := params.StartTime, params.EndTime
	if useHourly {
		queryStart, queryEnd = hourTableRange(params.StartTime, params.EndTime)
		totalsParams.StartTime = queryStart
		totalsParams.EndTime = queryEnd
	}
	startDay, endDay := frameNamesTimeRange(params.StartTime, params.EndTime)

	// 1. Resolve matching CallStackHash values for this function name (including gProfiler suffixes like _[k], _[p]).
	hashQb := sq.Select("DISTINCT CallStackHash").
		From("flamedb.samples_name").
		Where(sq.Eq{"Service": params.Service}).
		Where("Timestamp >= ? AND Timestamp < ?", startDay, endDay).
		Where("(CallStackName = ? OR startsWith(CallStackName, ?))", fnName, fnName+"_[")

	hashes, err := SelectAllSq[int64](ctx, c.client, entry, hashQb, func(r *sql.Rows) (int64, error) {
		var h int64
		return h, r.Scan(&h)
	})
	if err != nil {
		return nil, err
	}

	// 2. Fetch bucketed total samples (denominator) and function samples (numerator) concurrently.
	var (
		totals     []response.SamplePoint
		fnByBucket = make(map[int64]int64)
		mu         sync.Mutex
		eg         errgroup.Group
	)

	eg.Go(func() error {
		var tErr error
		totals, tErr = c.FetchSampleCount(ctx, totalsParams, filterQuery)
		return tErr
	})

	if len(hashes) > 0 {
		tablePrefix, conds := BuildConditionsSq(&params.FiltersQuery, filterQuery)
		sourceTable := StacksQueryTable
		if useHourly {
			sourceTable = getTableName("1hour", tablePrefix)
		}

		// Split into batches to avoid oversized IN clauses while excluding recursive children
		// across the full hash set when bounded.
		const maxGlobalParentExclude = 16384
		batches := splitHashBatches(hashes, frameHashBatchSize)
		for _, hashBatch := range batches {
			batch := hashBatch
			parentExclude := batch
			if len(hashes) <= maxGlobalParentExclude {
				parentExclude = hashes
			}
			eg.Go(func() error {
				qb := sq.Select(fmt.Sprintf("toStartOfInterval(Timestamp, INTERVAL %s) AS Datetime, toInt64(SUM(NumSamples))", interval)).
					From(sourceTable).
					Where(sq.Eq{"Service": params.Service}).
					Where(profileTypeCondition(params.ProfileType)).
					Where("Timestamp >= ? AND Timestamp < ?", queryStart, queryEnd).
					Where(sq.Eq{"CallStackHash": batch}).
					Where(sq.NotEq{"CallStackParent": parentExclude}).
					GroupBy("Datetime").
					OrderBy("Datetime ASC").
					Suffix("SETTINGS max_query_size=4194304")
				if conds != nil {
					qb = qb.Where(conds)
				}

				pts, qErr := SelectAllSq[response.SamplePoint](ctx, c.client, entry, qb, func(r *sql.Rows) (response.SamplePoint, error) {
					sp := response.SamplePoint{}
					return sp, r.Scan(&sp.Time, &sp.Samples)
				})
				if qErr != nil {
					return qErr
				}
				mu.Lock()
				for _, pt := range pts {
					fnByBucket[pt.Time.UTC().Unix()] += pt.Samples
				}
				mu.Unlock()
				return nil
			})
		}
	}

	if err := eg.Wait(); err != nil {
		return nil, err
	}

	result := make([]response.SampleCountByFunction, 0, len(totals))
	for _, t := range totals {
		fnSamples := fnByBucket[t.Time.UTC().Unix()]
		pct := 0.0
		if t.Samples > 0 && fnSamples > 0 {
			pct = (float64(fnSamples) / float64(t.Samples)) * 100.0
			if pct > 100.0 {
				pct = 100.0
			}
		}
		result = append(result, response.SampleCountByFunction{
			Time:       t.Time,
			Samples:    fnSamples,
			Total:      t.Samples,
			Percentage: pct,
		})
	}
	return result, nil
}

func (c *ChDBClient) FetchSessionsCount(ctx context.Context, params request.SessionsCountQuery,
	filterQuery string) (int, error) {
	entry := log.WithFields(log.Fields{"start": params.StartTime, "end": params.EndTime, "service": params.Service})
	startMin, endMin := minuteTableRange(params.StartTime, params.EndTime)
	qb := sq.
		Select("uniq(HostName, Timestamp)").
		From("flamedb.samples_1min").
		Where(sq.Eq{"Service": params.Service}).
		Where(profileTypeCondition(params.ProfileType)).
		Where("Timestamp >= ? AND Timestamp < ?", startMin, endMin)

	_, qb = ApplyParams(qb, &params.FiltersQuery, filterQuery)

	v, err := SelectOneSq[int](ctx, c.client, entry, qb, func(r *sql.Rows) (int, error) {
		var n int
		return n, r.Scan(&n)
	})

	if err != nil {
		return 0, err
	}
	return v, nil
}

func (c *ChDBClient) FetchDBStatus(ctx context.Context) (response.DBStatus, error) {
	entry := log.WithField("db", "flamedb")
	type tableRow struct {
		Name                  string
		Rows                  sql.NullInt64
		BytesOnDisk           sql.NullInt64
		DataUncompressedBytes sql.NullInt64
	}

	tableQuery := sq.Select(
		"name",
		"ifNull(total_rows, 0)",
		"ifNull(total_bytes, 0)",
		"ifNull(total_bytes_uncompressed, 0)",
	).
		From("system.tables").
		Where(sq.Eq{"database": "flamedb"}).
		Where("engine NOT IN ('MaterializedView', 'Null')").
		OrderBy("name ASC")

	tables, err := SelectAllSq[tableRow](ctx, c.client, entry, tableQuery, func(rows *sql.Rows) (tableRow, error) {
		var row tableRow
		err := rows.Scan(&row.Name, &row.Rows, &row.BytesOnDisk, &row.DataUncompressedBytes)
		return row, err
	})
	if err != nil {
		return response.DBStatus{}, err
	}

	type partTimeBounds struct {
		Table string
		Min   sql.NullTime
		Max   sql.NullTime
	}
	partsBounds := make(map[string]partTimeBounds)
	partsQuery := sq.Select(
		"table",
		"min(min_time)",
		"max(max_time)",
	).
		From("system.parts").
		Where(sq.Eq{"database": "flamedb", "active": 1}).
		Where("min_time > toDateTime(0)").
		GroupBy("table")

	partRows, err := SelectAllSq[partTimeBounds](ctx, c.client, entry, partsQuery, func(rows *sql.Rows) (partTimeBounds, error) {
		var row partTimeBounds
		err := rows.Scan(&row.Table, &row.Min, &row.Max)
		return row, err
	})
	if err == nil {
		for _, row := range partRows {
			partsBounds[row.Table] = row
		}
	}

	status := response.DBStatus{
		Tables: make([]response.TableStatus, 0, len(tables)),
	}

	for _, tbl := range tables {
		rows := int64(0)
		bytesOnDisk := int64(0)
		dataUncompressed := int64(0)
		if tbl.Rows.Valid {
			rows = tbl.Rows.Int64
		}
		if tbl.BytesOnDisk.Valid {
			bytesOnDisk = tbl.BytesOnDisk.Int64
		}
		if tbl.DataUncompressedBytes.Valid {
			dataUncompressed = tbl.DataUncompressedBytes.Int64
		}
		compressionRatio := 0.0
		if bytesOnDisk > 0 {
			compressionRatio = float64(dataUncompressed) / float64(bytesOnDisk)
		}
		tableStatus := response.TableStatus{
			Name:                  tbl.Name,
			Rows:                  rows,
			BytesOnDisk:           bytesOnDisk,
			DataUncompressedBytes: dataUncompressed,
			BytesOnDiskHuman:      formatBytes(bytesOnDisk),
			DataUncompressedHuman: formatBytes(dataUncompressed),
			CompressionRatio:      compressionRatio,
		}
		if rows > 0 {
			if bounds, ok := partsBounds[tbl.Name]; ok {
				if bounds.Min.Valid && bounds.Min.Time.Unix() > 0 {
					t := bounds.Min.Time
					tableStatus.MinTimestamp = &t
				}
				if bounds.Max.Valid && bounds.Max.Time.Unix() > 0 {
					t := bounds.Max.Time
					tableStatus.MaxTimestamp = &t
				}
			}
		}
		status.Tables = append(status.Tables, tableStatus)
		status.TotalRows += rows
		status.TotalBytes += bytesOnDisk
	}
	status.TotalBytesHuman = formatBytes(status.TotalBytes)

	return status, nil
}

func formatBytes(value int64) string {
	units := []string{"B", "KB", "MB", "GB", "TB", "PB"}
	v := float64(value)
	unitIndex := 0
	for v >= 1024 && unitIndex < len(units)-1 {
		v /= 1024
		unitIndex++
	}
	if unitIndex == 0 {
		return fmt.Sprintf("%d %s", value, units[unitIndex])
	}
	return fmt.Sprintf("%.1f %s", v, units[unitIndex])
}
