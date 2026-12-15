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
	"fmt"
	"regexp"
	"time"

	log "github.com/sirupsen/logrus"
)

const housekeepInterval = time.Hour

var yyyymmddRe = regexp.MustCompile(`^\d{8}$`)

type retentionPolicy struct {
	table         string
	retentionDays int
	compactClosed bool
}

// RunHousekeeper runs periodic partition drops and closed-day compaction in embedded chdb,
// where ClickHouse background TTL/merge threads do not reliably evict idle day partitions.
func (c *ChDBClient) RunHousekeeper(ctx context.Context) {
	if err := c.RunHousekeepingOnce(ctx, time.Now().UTC()); err != nil {
		log.WithError(err).Warn("initial chdb housekeeping failed")
	}

	ticker := time.NewTicker(housekeepInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			if err := c.RunHousekeepingOnce(ctx, now.UTC()); err != nil {
				log.WithError(err).Warn("periodic chdb housekeeping failed")
			}
		}
	}
}

// RunHousekeepingOnce drops expired (and epoch-0) day partitions across all flamedb MergeTree
// tables and compacts yesterday's closed partition once per UTC day on Summing/Replacing tables.
func (c *ChDBClient) RunHousekeepingOnce(ctx context.Context, now time.Time) error {
	c.housekeepMu.Lock()
	defer c.housekeepMu.Unlock()

	now = now.UTC()
	rawDays := max(c.config.RetentionRawDays, 1)
	rollupDays := max(c.config.RetentionDays, rawDays)

	policies := []retentionPolicy{
		{table: "samples", retentionDays: rawDays, compactClosed: false},
		{table: "samples_1hour_all", retentionDays: rollupDays, compactClosed: true},
		{table: "samples_1hour", retentionDays: rollupDays, compactClosed: true},
		{table: "samples_1day_all", retentionDays: rollupDays, compactClosed: true},
		{table: "samples_1day", retentionDays: rollupDays, compactClosed: true},
		{table: "samples_1min", retentionDays: rollupDays, compactClosed: true},
		{table: "samples_name", retentionDays: rollupDays, compactClosed: true},
		{table: "metrics", retentionDays: rollupDays, compactClosed: false},
	}

	todayDay := now.Format("20060102")
	yesterdayDay := now.AddDate(0, 0, -1).Format("20060102")
	shouldCompact := c.lastOptDay != todayDay

	for _, p := range policies {
		cutoff := now.Truncate(24*time.Hour).AddDate(0, 0, -p.retentionDays).Format("20060102")
		parts, err := c.listActivePartitions(ctx, p.table)
		if err != nil {
			log.WithError(err).WithField("table", p.table).Warn("housekeeper list partitions failed")
			continue
		}

		hasYesterday := false
		for _, partID := range parts {
			if !yyyymmddRe.MatchString(partID) {
				continue
			}
			if partID < cutoff {
				stmt := fmt.Sprintf("ALTER TABLE flamedb.%s DROP PARTITION '%s' SETTINGS alter_sync = 2", p.table, partID)
				if _, err := c.client.ExecContext(ctx, stmt); err != nil {
					log.WithError(err).WithFields(log.Fields{
						"table":     p.table,
						"partition": partID,
					}).Warn("housekeeper drop partition failed")
				} else {
					log.WithFields(log.Fields{
						"table":     p.table,
						"partition": partID,
						"cutoff":    cutoff,
					}).Info("housekeeper dropped expired partition")
				}
				continue
			}
			if partID == yesterdayDay {
				hasYesterday = true
			}
		}

		if shouldCompact && p.compactClosed && hasYesterday {
			stmt := fmt.Sprintf("OPTIMIZE TABLE flamedb.%s PARTITION '%s' FINAL", p.table, yesterdayDay)
			if _, err := c.client.ExecContext(ctx, stmt); err != nil {
				log.WithError(err).WithFields(log.Fields{
					"table":     p.table,
					"partition": yesterdayDay,
				}).Warn("housekeeper optimize partition failed")
			} else {
				log.WithFields(log.Fields{
					"table":     p.table,
					"partition": yesterdayDay,
				}).Debug("housekeeper compacted closed partition")
			}
		}
	}

	if shouldCompact {
		c.lastOptDay = todayDay
	}
	return nil
}

func (c *ChDBClient) listActivePartitions(ctx context.Context, table string) ([]string, error) {
	rows, err := c.client.QueryContext(
		ctx,
		`SELECT DISTINCT partition_id FROM system.parts WHERE database = 'flamedb' AND table = ? AND active = 1 ORDER BY partition_id ASC`,
		table,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	var out []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
