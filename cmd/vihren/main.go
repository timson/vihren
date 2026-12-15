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

package main

import (
	"context"
	"os/signal"
	"syscall"

	"vihren/internal/config"
	"vihren/internal/db"
	"vihren/internal/indexer"
	"vihren/internal/logging"
	"vihren/internal/server"

	"github.com/kelseyhightower/envconfig"
	log "github.com/sirupsen/logrus"
)

func main() {
	logging.Init()

	cfg := config.VihrenConfig{}
	if err := envconfig.Process("vihren", &cfg); err != nil {
		log.WithError(err).Fatal("failed to load config")
	}
	log.WithFields(log.Fields{
		"server_port":     cfg.Server.Port,
		"queue_path":      cfg.Queue.PayloadPath,
		"queue_depth":     cfg.Queue.QueueDepth,
		"indexer_workers": cfg.Indexer.Workers,
		"chdb_session":    cfg.DB.Filename,
	}).Info("config loaded")

	queue, err := indexer.NewQueue(cfg.Queue)
	if err != nil {
		log.WithError(err).Fatal("failed to init queue")
	}

	dbClient, err := db.NewChDBClient(cfg.DB)
	if err != nil {
		log.WithError(err).Fatal("failed to init db")
	}

	profileCh := make(chan db.ProfileBlock, cfg.Indexer.Workers*2)
	idx, err := indexer.NewIndexer(cfg.Indexer, queue, profileCh)
	if err != nil {
		log.WithError(err).Fatal("failed to init indexer")
	}
	idx.Start()

	writerDone := make(chan error, 1)
	go func() {
		writerDone <- dbClient.RunProfileWriter(context.Background(), profileCh)
	}()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	housekeeperDone := make(chan struct{})
	go func() {
		defer close(housekeeperDone)
		dbClient.RunHousekeeper(ctx)
	}()

	srv := server.NewServer(queue, dbClient, idx)
	if err = srv.RunWithContext(ctx, cfg.Server.Port); err != nil {
		log.WithError(err).Error("server stopped with error")
	}

	// Graceful drain: wait for housekeeper -> close queue -> wait for workers -> close profileCh -> flush ClickHouse -> close DB.
	<-housekeeperDone
	log.Info("draining indexer queue and flushing ClickHouse buffers")
	queue.Close()
	if err := idx.Wait(); err != nil {
		log.WithError(err).Warn("indexer workers exited with error")
	}
	close(profileCh)
	if err := <-writerDone; err != nil {
		log.WithError(err).Warn("profile writer exited with error")
	}
	if err := dbClient.Close(); err != nil {
		log.WithError(err).Warn("chdb close error")
	}
	log.Info("vihren shutdown complete")
}
