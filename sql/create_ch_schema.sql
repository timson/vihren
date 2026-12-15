-- ClickHouse Schema v2 (chdb-core / ClickHouse 26.x)
CREATE DATABASE IF NOT EXISTS flamedb;

-- Null ingress table: all rollup MVs fan out directly from samples_in.
CREATE TABLE IF NOT EXISTS flamedb.samples_in
(
    Timestamp        DateTime('UTC'),
    Service          LowCardinality(String),
    ProfileType      LowCardinality(String) DEFAULT 'cpu',
    InstanceType     LowCardinality(String),
    Namespace        LowCardinality(String),
    ContainerEnvName LowCardinality(String),
    HostName         LowCardinality(String),
    ContainerName    LowCardinality(String),
    NumSamples       UInt64,
    CallStackHash    Int64,
    CallStackParent  Int64
)
    ENGINE = Null();

-- Raw samples (fine-grained zoom, shorter retention)
CREATE TABLE IF NOT EXISTS flamedb.samples
(
    Timestamp        DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service          LowCardinality(String),
    ProfileType      LowCardinality(String) DEFAULT 'cpu',
    InstanceType     LowCardinality(String),
    Namespace        LowCardinality(String),
    ContainerEnvName LowCardinality(String),
    HostName         LowCardinality(String),
    ContainerName    LowCardinality(String),
    NumSamples       UInt64 CODEC(T64, ZSTD(1)),
    CallStackHash    Int64 CODEC(ZSTD(1)),
    CallStackParent  Int64 CODEC(ZSTD(1))
)
    ENGINE = MergeTree
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (Service, ProfileType, toStartOfHour(Timestamp), Namespace, ContainerEnvName, HostName, ContainerName, Timestamp)
    TTL Timestamp + INTERVAL 3 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

CREATE MATERIALIZED VIEW IF NOT EXISTS flamedb.samples_mv
TO flamedb.samples
AS
SELECT
    Timestamp,
    Service,
    ProfileType,
    InstanceType,
    Namespace,
    ContainerEnvName,
    HostName,
    ContainerName,
    NumSamples,
    CallStackHash,
    CallStackParent
FROM flamedb.samples_in;

-- Frame hash -> name dictionary (deduplicated per UTC day by Go writer)
CREATE TABLE IF NOT EXISTS flamedb.samples_name
(
    Timestamp     DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service       LowCardinality(String),
    CallStackHash Int64 CODEC(ZSTD(1)),
    CallStackName String CODEC(ZSTD(3)),
    INDEX idx_callstack_name CallStackName TYPE tokenbf_v1(10240, 3, 0) GRANULARITY 4
)
    ENGINE = ReplacingMergeTree
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (Service, Timestamp, CallStackHash)
    TTL Timestamp + INTERVAL 14 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

-- Host metrics & Linux PSI pressure
CREATE TABLE IF NOT EXISTS flamedb.metrics
(
    Timestamp                DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service                  LowCardinality(String),
    InstanceType             LowCardinality(String),
    HostName                 LowCardinality(String),
    CPUAverageUsedPercent    Float64 CODEC(ZSTD(1)),
    MemoryAverageUsedPercent Float64 CODEC(ZSTD(1)),
    ExtMetrics               Map(LowCardinality(String), Float64) DEFAULT map() CODEC(ZSTD(1))
)
    ENGINE = MergeTree
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (Service, toStartOfHour(Timestamp), HostName, InstanceType, Timestamp)
    TTL Timestamp + INTERVAL 14 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

-- 1 hour aggregated (service-wide, across all hosts & containers)
CREATE TABLE IF NOT EXISTS flamedb.samples_1hour_all
(
    Timestamp       DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service         LowCardinality(String),
    ProfileType     LowCardinality(String) DEFAULT 'cpu',
    CallStackHash   Int64 CODEC(ZSTD(1)),
    CallStackParent Int64 CODEC(ZSTD(1)),
    NumSamples      UInt64 CODEC(T64, ZSTD(1))
)
    ENGINE = SummingMergeTree(NumSamples)
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (Service, ProfileType, Timestamp, CallStackHash, CallStackParent)
    TTL Timestamp + INTERVAL 14 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

CREATE MATERIALIZED VIEW IF NOT EXISTS flamedb.samples_1hour_all_mv
TO flamedb.samples_1hour_all
AS
SELECT
    toStartOfHour(Timestamp) AS Timestamp,
    Service,
    ProfileType,
    CallStackHash,
    CallStackParent,
    sum(NumSamples) AS NumSamples
FROM flamedb.samples_in
GROUP BY
    Service,
    ProfileType,
    Timestamp,
    CallStackHash,
    CallStackParent;

-- 1 hour aggregated (by namespace / workload / host / instance / container)
CREATE TABLE IF NOT EXISTS flamedb.samples_1hour
(
    Timestamp        DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service          LowCardinality(String),
    ProfileType      LowCardinality(String) DEFAULT 'cpu',
    InstanceType     LowCardinality(String),
    Namespace        LowCardinality(String),
    ContainerEnvName LowCardinality(String),
    HostName         LowCardinality(String),
    ContainerName    LowCardinality(String),
    CallStackHash    Int64 CODEC(ZSTD(1)),
    CallStackParent  Int64 CODEC(ZSTD(1)),
    NumSamples       UInt64 CODEC(T64, ZSTD(1))
)
    ENGINE = SummingMergeTree(NumSamples)
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (
        Service,
        ProfileType,
        Timestamp,
        Namespace,
        ContainerEnvName,
        HostName,
        InstanceType,
        ContainerName,
        CallStackHash,
        CallStackParent
    )
    TTL Timestamp + INTERVAL 14 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

CREATE MATERIALIZED VIEW IF NOT EXISTS flamedb.samples_1hour_mv
TO flamedb.samples_1hour
AS
SELECT
    toStartOfHour(Timestamp) AS Timestamp,
    Service,
    ProfileType,
    InstanceType,
    Namespace,
    ContainerEnvName,
    HostName,
    ContainerName,
    CallStackHash,
    CallStackParent,
    sum(NumSamples) AS NumSamples
FROM flamedb.samples_in
GROUP BY
    Service,
    ProfileType,
    Timestamp,
    Namespace,
    ContainerEnvName,
    HostName,
    InstanceType,
    ContainerName,
    CallStackHash,
    CallStackParent;

-- 1 day aggregated (service-wide, across all hosts & containers)
CREATE TABLE IF NOT EXISTS flamedb.samples_1day_all
(
    Timestamp       DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service         LowCardinality(String),
    ProfileType     LowCardinality(String) DEFAULT 'cpu',
    CallStackHash   Int64 CODEC(ZSTD(1)),
    CallStackParent Int64 CODEC(ZSTD(1)),
    NumSamples      UInt64 CODEC(T64, ZSTD(1))
)
    ENGINE = SummingMergeTree(NumSamples)
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (Service, ProfileType, Timestamp, CallStackHash, CallStackParent)
    TTL Timestamp + INTERVAL 14 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

CREATE MATERIALIZED VIEW IF NOT EXISTS flamedb.samples_1day_all_mv
TO flamedb.samples_1day_all
AS
SELECT
    toStartOfDay(Timestamp) AS Timestamp,
    Service,
    ProfileType,
    CallStackHash,
    CallStackParent,
    sum(NumSamples) AS NumSamples
FROM flamedb.samples_in
GROUP BY
    Service,
    ProfileType,
    Timestamp,
    CallStackHash,
    CallStackParent;

-- 1 day aggregated (by namespace / workload / host / instance / container)
CREATE TABLE IF NOT EXISTS flamedb.samples_1day
(
    Timestamp        DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service          LowCardinality(String),
    ProfileType      LowCardinality(String) DEFAULT 'cpu',
    InstanceType     LowCardinality(String),
    Namespace        LowCardinality(String),
    ContainerEnvName LowCardinality(String),
    HostName         LowCardinality(String),
    ContainerName    LowCardinality(String),
    CallStackHash    Int64 CODEC(ZSTD(1)),
    CallStackParent  Int64 CODEC(ZSTD(1)),
    NumSamples       UInt64 CODEC(T64, ZSTD(1))
)
    ENGINE = SummingMergeTree(NumSamples)
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (
        Service,
        ProfileType,
        Timestamp,
        Namespace,
        ContainerEnvName,
        HostName,
        InstanceType,
        ContainerName,
        CallStackHash,
        CallStackParent
    )
    TTL Timestamp + INTERVAL 14 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

CREATE MATERIALIZED VIEW IF NOT EXISTS flamedb.samples_1day_mv
TO flamedb.samples_1day
AS
SELECT
    toStartOfDay(Timestamp) AS Timestamp,
    Service,
    ProfileType,
    InstanceType,
    Namespace,
    ContainerEnvName,
    HostName,
    ContainerName,
    CallStackHash,
    CallStackParent,
    sum(NumSamples) AS NumSamples
FROM flamedb.samples_in
GROUP BY
    Service,
    ProfileType,
    Timestamp,
    Namespace,
    ContainerEnvName,
    HostName,
    InstanceType,
    ContainerName,
    CallStackHash,
    CallStackParent;

-- 1 minute aggregated (roots only — KPIs, sample timelines, filters, fleet overview)
CREATE TABLE IF NOT EXISTS flamedb.samples_1min
(
    Timestamp        DateTime('UTC') CODEC(DoubleDelta, ZSTD(1)),
    Service          LowCardinality(String),
    ProfileType      LowCardinality(String) DEFAULT 'cpu',
    InstanceType     LowCardinality(String),
    Namespace        LowCardinality(String),
    ContainerEnvName LowCardinality(String),
    HostName         LowCardinality(String),
    ContainerName    LowCardinality(String),
    NumSamples       UInt64 CODEC(T64, ZSTD(1))
)
    ENGINE = SummingMergeTree(NumSamples)
    PARTITION BY toYYYYMMDD(Timestamp)
    ORDER BY (Service, ProfileType, toStartOfHour(Timestamp), Namespace, ContainerEnvName, HostName, InstanceType, ContainerName, Timestamp)
    TTL Timestamp + INTERVAL 14 DAY
    SETTINGS ttl_only_drop_parts = 1, old_parts_lifetime = 60;

CREATE MATERIALIZED VIEW IF NOT EXISTS flamedb.samples_1min_mv
TO flamedb.samples_1min
AS
SELECT
    toStartOfMinute(Timestamp) AS Timestamp,
    Service,
    ProfileType,
    InstanceType,
    Namespace,
    ContainerEnvName,
    HostName,
    ContainerName,
    sum(NumSamples) AS NumSamples
FROM flamedb.samples_in
WHERE CallStackParent = 0
GROUP BY
    Service,
    ProfileType,
    Timestamp,
    Namespace,
    ContainerEnvName,
    HostName,
    InstanceType,
    ContainerName;
