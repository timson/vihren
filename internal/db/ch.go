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
	"time"
	"vihren/internal/config"

	_ "github.com/chdb-io/chdb-go/chdb/driver"
	log "github.com/sirupsen/logrus"
)

const (
	StacksTable      = "flamedb.samples_in"
	StacksQueryTable = "flamedb.samples"
	MetricsTable     = "flamedb.metrics"
	SchemaFile       = "sql/create_ch_schema.sql"
)

type ChDBClient struct {
	client *sql.DB
	config config.ChDBConfig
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
	db, err := sql.Open("chdb", "session="+cfg.Filename)
	if err != nil {
		return nil, fmt.Errorf("failed to open chdb: %w", err)
	}

	sqlSchema, err := os.ReadFile(schemaPath)
	if err != nil {
		return nil, fmt.Errorf("failed to read schema file: %w", err)
	}

	// Migrate existing legacy tables BEFORE applying sqlSchema so CREATE MATERIALIZED VIEW
	// IF NOT EXISTS statements referencing newly added columns (ProfileType) validate cleanly.
	if err := migrateSchema(db); err != nil {
		return nil, fmt.Errorf("failed to migrate existing schema: %w", err)
	}

	_, err = db.Exec(string(sqlSchema))
	if err != nil {
		return nil, fmt.Errorf("failed to create schema: %w", err)
	}

	log.WithFields(log.Fields{
		"session": cfg.Filename,
		"schema":  schemaPath,
	}).Info("chdb init")

	return &ChDBClient{
		client: db,
		config: cfg,
	}, nil
}

// migrateSchema performs non-destructive in-place migrations for existing ClickHouse
// databases created before ProfileType, UInt64 NumSamples, and ExtMetrics existed.
// It is a no-op on fresh databases where tables do not yet exist.
func migrateSchema(db *sql.DB) error {
	// 1. Ensure existing samples_in (ENGINE = Null) has ProfileType and UInt64 NumSamples.
	hasSamplesIn, err := tableExists(db, "samples_in")
	if err != nil {
		return err
	}
	if hasSamplesIn {
		hasProfileTypeIn, err := tableHasColumn(db, "samples_in", "ProfileType")
		if err != nil {
			return err
		}
		numSamplesTypeIn, err := tableColumnType(db, "samples_in", "NumSamples")
		if err != nil {
			return err
		}
		if !hasProfileTypeIn || numSamplesTypeIn != "UInt64" {
			if _, err := db.Exec(`DROP TABLE IF EXISTS flamedb.samples_in`); err != nil {
				return fmt.Errorf("drop legacy samples_in: %w", err)
			}
			if _, err := db.Exec(`
CREATE TABLE flamedb.samples_in
(
    Timestamp        DateTime('UTC'),
    Service          LowCardinality(String),
    ProfileType      LowCardinality(String) DEFAULT 'cpu',
    InstanceType     LowCardinality(String),
    ContainerEnvName LowCardinality(String),
    HostName         LowCardinality(String),
    ContainerName    LowCardinality(String),
    NumSamples       UInt64,
    CallStackHash    Int64,
    CallStackName    String,
    CallStackParent  Int64
)
ENGINE = Null()`); err != nil {
				return fmt.Errorf("recreate samples_in: %w", err)
			}
			log.Info("migrated flamedb.samples_in to include ProfileType and UInt64 NumSamples")
		}
	}

	// 2. Widen NumSamples on existing flamedb.samples from UInt32 -> UInt64 if needed.
	hasSamples, err := tableExists(db, "samples")
	if err != nil {
		return err
	}
	if hasSamples {
		numSamplesType, err := tableColumnType(db, "samples", "NumSamples")
		if err != nil {
			return err
		}
		if numSamplesType != "" && numSamplesType != "UInt64" {
			if _, err := db.Exec(`ALTER TABLE flamedb.samples MODIFY COLUMN NumSamples UInt64`); err != nil {
				return fmt.Errorf("widen samples.NumSamples: %w", err)
			}
			log.WithField("previous_type", numSamplesType).Info("migrated flamedb.samples.NumSamples to UInt64")
		}
	}

	// 3. Add ProfileType column (DEFAULT 'cpu') and extend ORDER BY on existing MergeTree / SummingMergeTree tables
	// so CPU samples and off-CPU microseconds are never merged/summed together.
	type tableOrderMigration struct {
		table   string
		orderBy string
	}
	profileTypeTables := []tableOrderMigration{
		{table: "samples", orderBy: "(Service, InstanceType, ContainerEnvName, HostName, Timestamp, ProfileType)"},
		{table: "samples_1hour_all", orderBy: "(Service, Timestamp, CallStackHash, CallStackParent, ProfileType)"},
		{table: "samples_1hour", orderBy: "(Service, ContainerEnvName, InstanceType, HostName, ContainerName, Timestamp, CallStackHash, CallStackParent, ProfileType)"},
		{table: "samples_1day_all", orderBy: "(Service, Timestamp, CallStackHash, CallStackParent, ProfileType)"},
		{table: "samples_1day", orderBy: "(Service, ContainerEnvName, InstanceType, HostName, ContainerName, Timestamp, CallStackHash, CallStackParent, ProfileType)"},
		{table: "samples_1min", orderBy: "(Service, ContainerEnvName, InstanceType, ContainerName, HostName, Timestamp, ProfileType)"},
	}

	for _, m := range profileTypeTables {
		exists, err := tableExists(db, m.table)
		if err != nil {
			return err
		}
		if !exists {
			continue
		}
		hasCol, err := tableHasColumn(db, m.table, "ProfileType")
		if err != nil {
			return err
		}
		if !hasCol {
			// ClickHouse forbids adding a column with a DEFAULT expression directly to ORDER BY,
			// so add ProfileType without a DEFAULT first (extending ORDER BY so SummingMergeTree
			// never merges cpu and offcpu rows), then set DEFAULT 'cpu' for future inserts.
			// Legacy rows with empty ProfileType ('') are treated as 'cpu' at query time.
			stmt := fmt.Sprintf(
				`ALTER TABLE flamedb.%s ADD COLUMN IF NOT EXISTS ProfileType LowCardinality(String), MODIFY ORDER BY %s`,
				m.table, m.orderBy,
			)
			if _, err := db.Exec(stmt); err != nil {
				return fmt.Errorf("migrate %s with ProfileType and ORDER BY: %w", m.table, err)
			}
			setDefault := fmt.Sprintf(
				`ALTER TABLE flamedb.%s MODIFY COLUMN ProfileType LowCardinality(String) DEFAULT 'cpu'`,
				m.table,
			)
			if _, err := db.Exec(setDefault); err != nil {
				log.WithError(err).WithField("table", m.table).Warn("could not set DEFAULT 'cpu' on ProfileType")
			}
			log.WithField("table", m.table).Info("migrated table with ProfileType column and ORDER BY")
		}
	}

	// 4. Add ExtMetrics column on existing flamedb.metrics if missing.
	hasMetrics, err := tableExists(db, "metrics")
	if err != nil {
		return err
	}
	if hasMetrics {
		hasExtMetrics, err := tableHasColumn(db, "metrics", "ExtMetrics")
		if err != nil {
			return err
		}
		if !hasExtMetrics {
			if _, err := db.Exec(`ALTER TABLE flamedb.metrics ADD COLUMN IF NOT EXISTS ExtMetrics Map(LowCardinality(String), Float64) DEFAULT map()`); err != nil {
				return fmt.Errorf("add ExtMetrics to flamedb.metrics: %w", err)
			}
			log.Info("migrated flamedb.metrics to include ExtMetrics")
		}
	}

	// 5. Recreate existing materialized views (non-destructive; all MVs use TO <table>) if their
	// definition does not yet project/group by ProfileType.
	mvDefs := []struct {
		name string
		ddl  string
	}{
		{
			name: "samples_mv",
			ddl: `CREATE MATERIALIZED VIEW flamedb.samples_mv TO flamedb.samples AS
SELECT Timestamp, Service, ProfileType, InstanceType, ContainerEnvName, HostName, ContainerName, NumSamples, CallStackHash, CallStackParent
FROM flamedb.samples_in`,
		},
		{
			name: "samples_1hour_all_mv",
			ddl: `CREATE MATERIALIZED VIEW flamedb.samples_1hour_all_mv TO flamedb.samples_1hour_all AS
SELECT toStartOfHour(Timestamp) AS Timestamp, Service, ProfileType, CallStackHash, CallStackParent, toInt64(sum(NumSamples)) AS NumSamples
FROM flamedb.samples
GROUP BY Service, ProfileType, CallStackHash, CallStackParent, Timestamp`,
		},
		{
			name: "samples_1hour_mv",
			ddl: `CREATE MATERIALIZED VIEW flamedb.samples_1hour_mv TO flamedb.samples_1hour AS
SELECT toStartOfHour(Timestamp) AS Timestamp, Service, ProfileType, ContainerEnvName, InstanceType, HostName, ContainerName, CallStackHash, CallStackParent, toInt64(sum(NumSamples)) AS NumSamples
FROM flamedb.samples
GROUP BY Service, ProfileType, InstanceType, ContainerEnvName, HostName, ContainerName, CallStackHash, CallStackParent, Timestamp`,
		},
		{
			name: "samples_1day_all_mv",
			ddl: `CREATE MATERIALIZED VIEW flamedb.samples_1day_all_mv TO flamedb.samples_1day_all AS
SELECT toStartOfDay(Timestamp) AS Timestamp, Service, ProfileType, CallStackHash, CallStackParent, toInt64(sum(NumSamples)) AS NumSamples
FROM flamedb.samples
GROUP BY Service, ProfileType, CallStackHash, CallStackParent, Timestamp`,
		},
		{
			name: "samples_1day_mv",
			ddl: `CREATE MATERIALIZED VIEW flamedb.samples_1day_mv TO flamedb.samples_1day AS
SELECT toStartOfDay(Timestamp) AS Timestamp, Service, ProfileType, ContainerEnvName, InstanceType, HostName, ContainerName, CallStackHash, CallStackParent, toInt64(sum(NumSamples)) AS NumSamples
FROM flamedb.samples
GROUP BY Service, ProfileType, InstanceType, ContainerEnvName, HostName, ContainerName, CallStackHash, CallStackParent, Timestamp`,
		},
		{
			name: "samples_1min_mv",
			ddl: `CREATE MATERIALIZED VIEW flamedb.samples_1min_mv TO flamedb.samples_1min AS
SELECT toStartOfMinute(Timestamp) AS Timestamp, Service, ProfileType, InstanceType, ContainerEnvName, HostName, ContainerName, toInt64(sum(NumSamples)) AS NumSamples
FROM flamedb.samples
WHERE CallStackParent = 0
GROUP BY Service, ProfileType, InstanceType, ContainerEnvName, HostName, ContainerName, Timestamp`,
		},
	}

	for _, mv := range mvDefs {
		createSQL, err := tableCreateQuery(db, mv.name)
		if err != nil {
			return err
		}
		if createSQL != "" && !strings.Contains(createSQL, "ProfileType") {
			if _, err := db.Exec(fmt.Sprintf(`DROP VIEW IF EXISTS flamedb.%s`, mv.name)); err != nil {
				return fmt.Errorf("drop legacy view %s: %w", mv.name, err)
			}
			if _, err := db.Exec(mv.ddl); err != nil {
				return fmt.Errorf("recreate view %s: %w", mv.name, err)
			}
			log.WithField("view", mv.name).Info("migrated materialized view with ProfileType")
		}
	}

	return nil
}

func tableExists(db *sql.DB, table string) (bool, error) {
	var cnt uint64
	err := db.QueryRow(
		`SELECT count() FROM system.tables WHERE database = 'flamedb' AND name = ?`,
		table,
	).Scan(&cnt)
	if err != nil {
		return false, fmt.Errorf("check table %s: %w", table, err)
	}
	return cnt > 0, nil
}

func tableHasColumn(db *sql.DB, table, column string) (bool, error) {
	var cnt uint64
	err := db.QueryRow(
		`SELECT count() FROM system.columns WHERE database = 'flamedb' AND table = ? AND name = ?`,
		table, column,
	).Scan(&cnt)
	if err != nil {
		return false, fmt.Errorf("check column %s.%s: %w", table, column, err)
	}
	return cnt > 0, nil
}

func tableColumnType(db *sql.DB, table, column string) (string, error) {
	var colType string
	err := db.QueryRow(
		`SELECT type FROM system.columns WHERE database = 'flamedb' AND table = ? AND name = ?`,
		table, column,
	).Scan(&colType)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("check column type %s.%s: %w", table, column, err)
	}
	return colType, nil
}

func tableCreateQuery(db *sql.DB, table string) (string, error) {
	var q string
	err := db.QueryRow(
		`SELECT create_table_query FROM system.tables WHERE database = 'flamedb' AND name = ?`,
		table,
	).Scan(&q)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("check create query %s: %w", table, err)
	}
	return q, nil
}

func (c *ChDBClient) InsertStacks(ctx context.Context, rows []StackRecord) error {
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
			if err := insertStacks(ctx, c.client, pendingStacks); err != nil {
				log.WithError(err).Error("chdb writer insert stacks failed")
			}
		}
		if len(pendingMetrics) > 0 {
			if err := insertMetrics(ctx, c.client, pendingMetrics); err != nil {
				log.WithError(err).Error("chdb writer insert metrics failed")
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

func insertStacks(ctx context.Context, db *sql.DB, rows []StackRecord) error {
	if len(rows) == 0 {
		return nil
	}

	const cols = "(Timestamp, Service, ProfileType, InstanceType, ContainerEnvName, HostName, ContainerName, NumSamples, CallStackHash, CallStackName, CallStackParent)"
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
			r.ContainerEnvName,
			r.HostName,
			r.ContainerName,
			uint64(max(r.NumSamples, 0)),
			r.CallStackHash,
			r.CallStackName,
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
