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

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"vihren/internal/config"

	_ "github.com/chdb-io/chdb-go/v2/chdb/driver"
	log "github.com/sirupsen/logrus"
)

const (
	StacksTable        = "flamedb.samples_in"
	StacksQueryTable   = "flamedb.samples"
	NamesTable         = "flamedb.samples_name"
	MetricsTable       = "flamedb.metrics"
	SchemaFile         = "sql/create_ch_schema.sql"
	maxStacksPerInsert = 5000
	maxWriteRetries    = 3
	maxSeenNameEntries = 500_000
)

type nameCacheKey struct {
	day     string
	service string
	hash    int64
}

type frameNameRow struct {
	day     time.Time
	service string
	hash    int64
	name    string
}

// dailyNameCache deduplicates (utcDay, service, callStackHash) writes to flamedb.samples_name
// so each frame name is inserted at most once per day instead of every 10-second flush.
type dailyNameCache struct {
	mu      sync.Mutex
	curDay  string
	entries map[nameCacheKey]struct{}
}

func newDailyNameCache() *dailyNameCache {
	return &dailyNameCache{
		entries: make(map[nameCacheKey]struct{}, 16384),
	}
}

func (c *dailyNameCache) filterUnseen(rows []StackRecord) []frameNameRow {
	c.mu.Lock()
	defer c.mu.Unlock()

	var unseen []frameNameRow
	batchSeen := make(map[nameCacheKey]struct{}, min(len(rows), 4096))

	for _, r := range rows {
		if r.CallStackName == "" {
			continue
		}
		dayTime := r.Timestamp.UTC().Truncate(24 * time.Hour)
		dayStr := dayTime.Format("20060102")

		// Reset cache on UTC day advance or when cap is reached to bound RAM usage.
		if c.curDay == "" {
			c.curDay = dayStr
		} else if dayStr > c.curDay || len(c.entries) >= maxSeenNameEntries {
			c.curDay = dayStr
			c.entries = make(map[nameCacheKey]struct{}, 16384)
		}

		key := nameCacheKey{day: dayStr, service: r.Service, hash: r.CallStackHash}
		if _, ok := c.entries[key]; ok {
			continue
		}
		if _, ok := batchSeen[key]; ok {
			continue
		}
		batchSeen[key] = struct{}{}
		unseen = append(unseen, frameNameRow{
			day:     dayTime,
			service: r.Service,
			hash:    r.CallStackHash,
			name:    r.CallStackName,
		})
	}
	return unseen
}

func (c *dailyNameCache) markSeen(rows []frameNameRow) {
	if len(rows) == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, r := range rows {
		if len(c.entries) >= maxSeenNameEntries {
			return
		}
		c.entries[nameCacheKey{
			day:     r.day.UTC().Format("20060102"),
			service: r.service,
			hash:    r.hash,
		}] = struct{}{}
	}
}

type ChDBClient struct {
	client      *sql.DB
	config      config.ChDBConfig
	nameCache   *dailyNameCache
	housekeepMu sync.Mutex
	lastOptDay  string
}

func NewChDBClient(cfg config.ChDBConfig) (*ChDBClient, error) {
	exePath, err := os.Executable()
	if err != nil {
		return nil, fmt.Errorf("failed to get executable path: %w", err)
	}

	exePath, err = filepath.EvalSymlinks(exePath)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve executable path: %w", err)
	}

	return NewChDBClientWithSchema(cfg, filepath.Join(filepath.Dir(exePath), SchemaFile))
}

func NewChDBClientWithSchema(cfg config.ChDBConfig, schemaPath string) (*ChDBClient, error) {
	if cfg.RetentionRawDays <= 0 {
		cfg.RetentionRawDays = 3
	}
	if cfg.RetentionDays <= 0 {
		cfg.RetentionDays = 14
	}
	if cfg.WriteBatchSize <= 0 {
		cfg.WriteBatchSize = 100_000
	}
	if cfg.FlushEvery <= 0 {
		cfg.FlushEvery = 10 * time.Second
	}

	db, err := sql.Open("chdb", "session="+cfg.Filename)
	if err != nil {
		return nil, fmt.Errorf("failed to open chdb: %w", err)
	}
	db.SetMaxOpenConns(16)
	db.SetMaxIdleConns(8)
	db.SetConnMaxLifetime(30 * time.Minute)

	sqlSchema, err := os.ReadFile(schemaPath)
	if err != nil {
		return nil, fmt.Errorf("failed to read schema file: %w", err)
	}

	if err := ensureSchemaV2(db); err != nil {
		return nil, fmt.Errorf("failed to check schema version: %w", err)
	}

	if _, err = db.Exec(string(sqlSchema)); err != nil {
		return nil, fmt.Errorf("failed to create schema: %w", err)
	}

	log.WithFields(log.Fields{
		"session":            cfg.Filename,
		"schema":             schemaPath,
		"retention_raw_days": cfg.RetentionRawDays,
		"retention_days":     cfg.RetentionDays,
	}).Info("chdb init")

	return &ChDBClient{
		client:    db,
		config:    cfg,
		nameCache: newDailyNameCache(),
	}, nil
}

// ensureSchemaV2 detects pre-v2 legacy flamedb tables (missing Namespace column) and resets
// flamedb cleanly so Schema v2 (reordered ORDER BY keys, codecs, direct samples_in MV fan-out)
// initializes without legacy migration conflicts.
func ensureSchemaV2(db *sql.DB) error {
	var hasSamples uint64
	if err := db.QueryRow(
		`SELECT count() FROM system.tables WHERE database = 'flamedb' AND name = 'samples'`,
	).Scan(&hasSamples); err != nil {
		return fmt.Errorf("check samples table: %w", err)
	}
	if hasSamples == 0 {
		return nil
	}

	var hasNamespace uint64
	if err := db.QueryRow(
		`SELECT count() FROM system.columns WHERE database = 'flamedb' AND table = 'samples' AND name = 'Namespace'`,
	).Scan(&hasNamespace); err != nil {
		return fmt.Errorf("check Namespace column: %w", err)
	}
	if hasNamespace > 0 {
		return nil
	}

	log.Warn("detected legacy v1 ClickHouse schema without Namespace; recreating flamedb cleanly for Schema v2")
	if _, err := db.Exec(`DROP DATABASE IF EXISTS flamedb SYNC`); err != nil {
		return fmt.Errorf("drop legacy flamedb: %w", err)
	}
	return nil
}

// rawRetentionCutoff returns the earliest UTC day boundary retained in flamedb.samples,
// matching the housekeeper's partition drop cutoff.
func (c *ChDBClient) rawRetentionCutoff(now time.Time) time.Time {
	rawDays := max(c.config.RetentionRawDays, 1)
	return now.UTC().Truncate(24*time.Hour).AddDate(0, 0, -rawDays)
}

func (c *ChDBClient) InsertStacks(ctx context.Context, rows []StackRecord) error {
	if len(rows) == 0 {
		return nil
	}
	unseenNames := c.nameCache.filterUnseen(rows)
	if len(unseenNames) > 0 {
		if err := insertFrameNames(ctx, c.client, unseenNames); err != nil {
			return err
		}
		c.nameCache.markSeen(unseenNames)
	}
	return insertStacks(ctx, c.client, rows)
}

func (c *ChDBClient) InsertMetrics(ctx context.Context, rows []MetricRecord) error {
	return insertMetrics(ctx, c.client, rows)
}

func (c *ChDBClient) Close() error {
	return c.client.Close()
}

func (c *ChDBClient) Exec(ctx context.Context, query string) error {
	_, err := c.client.ExecContext(ctx, query)
	return err
}

func (c *ChDBClient) RunProfileWriter(ctx context.Context, in <-chan ProfileBlock) error {
	log.WithFields(log.Fields{
		"batch_size":  c.config.WriteBatchSize,
		"flush_every": c.config.FlushEvery,
	}).Debug("chdb writer start")

	t := time.NewTicker(c.config.FlushEvery)
	defer t.Stop()

	pendingStacks := make([]StackRecord, 0, c.config.WriteBatchSize)
	pendingMetrics := make([]MetricRecord, 0, 1024)

	flush := func() {
		if len(pendingStacks) == 0 && len(pendingMetrics) == 0 {
			return
		}

		stacksCount := len(pendingStacks)
		metricsCount := len(pendingMetrics)
		if len(pendingStacks) > 0 {
			if err := retryWrite(ctx, "insert stacks", func() error {
				return c.InsertStacks(ctx, pendingStacks)
			}); err != nil {
				log.WithError(err).WithField("dropped_stacks", stacksCount).Error("chdb writer insert stacks failed after retries")
			}
		}
		if len(pendingMetrics) > 0 {
			if err := retryWrite(ctx, "insert metrics", func() error {
				return insertMetrics(ctx, c.client, pendingMetrics)
			}); err != nil {
				log.WithError(err).WithField("dropped_metrics", metricsCount).Error("chdb writer insert metrics failed after retries")
			}
		}

		pendingStacks = pendingStacks[:0]
		pendingMetrics = pendingMetrics[:0]
		log.WithFields(log.Fields{
			"stacks":  stacksCount,
			"metrics": metricsCount,
		}).Debug("chdb writer flushed")
	}

	for {
		select {
		case <-ctx.Done():
			log.WithError(ctx.Err()).Debug("chdb writer ctx done")
			flush()
			return ctx.Err()

		case <-t.C:
			flush()

		case pb, ok := <-in:
			if !ok {
				log.Debug("chdb writer input closed")
				flush()
				return nil
			}

			log.WithFields(log.Fields{
				"stacks":  len(pb.Stacks),
				"metrics": pb.Metrics != nil,
			}).Debug("chdb writer recv")
			if len(pb.Stacks) > 0 {
				pendingStacks = append(pendingStacks, pb.Stacks...)
			}
			if pb.Metrics != nil {
				pendingMetrics = append(pendingMetrics, *pb.Metrics)
			}

			if len(pendingStacks) >= c.config.WriteBatchSize {
				flush()
			}
		}
	}
}

func retryWrite(ctx context.Context, op string, fn func() error) error {
	var err error
	backoff := 200 * time.Millisecond
	for attempt := 1; attempt <= maxWriteRetries; attempt++ {
		err = fn()
		if err == nil {
			return nil
		}
		if attempt == maxWriteRetries || ctx.Err() != nil {
			return err
		}
		log.WithError(err).WithFields(log.Fields{
			"op":      op,
			"attempt": attempt,
		}).Warn("chdb write failed, retrying")
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
		backoff *= 2
	}
	return err
}

func insertFrameNames(ctx context.Context, db *sql.DB, rows []frameNameRow) error {
	for start := 0; start < len(rows); start += maxStacksPerInsert {
		end := min(start+maxStacksPerInsert, len(rows))
		if err := insertFrameNamesChunk(ctx, db, rows[start:end]); err != nil {
			return err
		}
	}
	return nil
}

func insertFrameNamesChunk(ctx context.Context, db *sql.DB, rows []frameNameRow) error {
	if len(rows) == 0 {
		return nil
	}
	const cols = "(Timestamp, Service, CallStackHash, CallStackName)"
	var b strings.Builder
	_, _ = fmt.Fprintf(&b, "INSERT INTO %s %s VALUES ", NamesTable, cols)

	args := make([]any, 0, len(rows)*4)
	for i, r := range rows {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString("(?, ?, ?, ?)")
		args = append(args, r.day.UTC().Truncate(24*time.Hour), r.service, r.hash, r.name)
	}
	_, err := db.ExecContext(ctx, b.String(), args...)
	return err
}

func insertStacks(ctx context.Context, db *sql.DB, rows []StackRecord) error {
	if len(rows) == 0 {
		return nil
	}
	for start := 0; start < len(rows); start += maxStacksPerInsert {
		end := min(start+maxStacksPerInsert, len(rows))
		if err := insertStacksChunk(ctx, db, rows[start:end]); err != nil {
			return err
		}
	}
	return nil
}

func insertStacksChunk(ctx context.Context, db *sql.DB, rows []StackRecord) error {
	if len(rows) == 0 {
		return nil
	}

	const cols = "(Timestamp, Service, ProfileType, InstanceType, Namespace, ContainerEnvName, HostName, ContainerName, NumSamples, CallStackHash, CallStackParent)"
	var b strings.Builder
	_, _ = fmt.Fprintf(&b, "INSERT INTO %s %s VALUES ", StacksTable, cols)

	args := make([]any, 0, len(rows)*11)
	for i, r := range rows {
		if i > 0 {
			b.WriteByte(',')
		}
		ts := r.Timestamp.UTC().Truncate(time.Second)
		pt := r.ProfileType
		if pt == "" {
			pt = "cpu"
		}
		b.WriteString("(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
		args = append(args,
			ts,
			r.Service,
			pt,
			r.InstanceType,
			r.Namespace,
			r.ContainerEnvName,
			r.HostName,
			r.ContainerName,
			uint64(max(r.NumSamples, 0)),
			r.CallStackHash,
			r.CallStackParent,
		)
	}

	_, err := db.ExecContext(ctx, b.String(), args...)
	return err
}

func insertMetrics(ctx context.Context, db *sql.DB, rows []MetricRecord) error {
	if len(rows) == 0 {
		return nil
	}

	const cols = "(Timestamp, Service, InstanceType, HostName, CPUAverageUsedPercent, MemoryAverageUsedPercent, ExtMetrics)"
	var b strings.Builder
	_, _ = fmt.Fprintf(&b, "INSERT INTO %s %s VALUES ", MetricsTable, cols)

	args := make([]any, 0, len(rows)*7)
	for i, r := range rows {
		if i > 0 {
			b.WriteByte(',')
		}
		ts := r.Timestamp.UTC().Truncate(time.Second)
		b.WriteString("(?, ?, ?, ?, ?, ?, ")
		args = append(args,
			ts,
			r.Service,
			r.InstanceType,
			r.HostName,
			r.CPUAverageUsedPercent,
			r.MemoryAverageUsedPercent,
		)

		if len(r.ExtMetrics) == 0 {
			b.WriteString("map())")
		} else {
			keys := make([]string, 0, len(r.ExtMetrics))
			for k := range r.ExtMetrics {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			b.WriteString("map(")
			for j, k := range keys {
				if j > 0 {
					b.WriteString(", ")
				}
				b.WriteString("?, ?")
				args = append(args, k, r.ExtMetrics[k])
			}
			b.WriteString("))")
		}
	}

	_, err := db.ExecContext(ctx, b.String(), args...)
	return err
}
