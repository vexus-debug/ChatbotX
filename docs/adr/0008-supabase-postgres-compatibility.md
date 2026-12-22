# ADR 0008: Supabase-compatible PostgreSQL storage architecture

## Status

Accepted for the Supabase compatibility implementation. Phase 2 source changes are in progress; no live database objects have been changed.

Date: 2026-12-22

## Context

The target Supabase project is PostgreSQL 17.12. The current ChatbotX database implementation is not plain-PostgreSQL portable:

- `Message` and `Attachment` were created as TimescaleDB hypertables, with seven-day chunks and compression after 30 days.
- The analytics schema has **five** Timescale hypertables: `AnalyticsBotMessageEvent`, `AnalyticsContactEvent`, `AnalyticsConversationEvent`, `AnalyticsMessageEvent`, and `AnalyticsAgentResponseEvent`. The first four have hourly continuous aggregates; the agent-response table has no continuous aggregate.
- The four hourly aggregates use `time_bucket()`, refresh a seven-day lookback every five minutes, exclude the newest minute from materialization, and have real-time aggregation enabled. Contact, bot-message and conversation rollups retain three years; message rollups retain ten years. The five raw analytics event tables retain ten years.
- `ConversionEvent` is a separate Timescale hypertable introduced by the conversion-history feature. It has a 13-month raw retention policy and a separate worker-managed daily/monthly rollup design; it is not one of the four hourly analytics aggregates.
- Analytics repository readers use `time_bucket()` against both raw event tables and hourly aggregates. Replacing only the migration would therefore leave runtime SQL incompatible with PostgreSQL.
- The shared workspace-purge path calls `liftDecompressionLimit` while draining analytics rows. The helper must remain until every hypertable caller is converted.
- Optional message sharding has a shard registry, routing and connection-management layer. The main client can be reused when external shards are not configured, but the deployment configuration and migration tooling still expose this infrastructure.
- The current Message and Attachment schemas use composite primary keys containing their time columns. Message source deduplication also includes `createdAt`. Those key shapes are compatible with PostgreSQL declarative range partitioning because each unique key includes its partition key.

The target Supabase project was previously inspected read-only and had no application tables in `public`. No production or live database changes are authorized.

## Decision

Use Supabase's managed PostgreSQL as the single operational database for the initial hosted deployment. Do not require TimescaleDB, external message-shard databases, or a separately installed database extension for core operation.

### 1. Message and attachment storage

- Replace Timescale hypertables with native PostgreSQL declarative range partitioning by `createdAt`.
- Start with monthly partitions, with a default partition to prevent inserts from failing if a future partition has not yet been provisioned.
- Keep existing composite primary-key and source-deduplication semantics. PostgreSQL partitioned unique constraints must include the partition key; verify every unique constraint and conflict target before migration.
- Keep workspace/conversation/time indexes aligned with the existing query patterns and validate them with representative query plans.
- Provision the current UTC month and three future months in the fresh-install migration. Keep the window rolling with the existing schedule worker's daily maintenance job; it creates missing partitions and transactionally moves any missed-month rows out of the DEFAULT partition before attaching the month. The parent table is locked before moving rows, with bounded lock and statement timeouts. Do not make correctness depend on `pg_cron` being enabled.
- Remove Timescale compression and decompression-limit handling. Use ordinary PostgreSQL indexes, partition pruning, bounded retention/archival operations and operational monitoring instead.
- Do not introduce a message-retention deletion policy as part of this conversion. The current operational-message retention contract must be preserved until a separate product decision authorizes a change.
- Re-evaluate the current lack of foreign keys on Message and Attachment after Timescale removal. Add constraints only where existing delete flows, data integrity and migration order are understood; do not blindly add cascading deletes to high-volume tables.

### 2. Message sharding

- The Supabase deployment profile uses one PostgreSQL database and does not require external message shards.
- Preserve the existing repository contract while routing the Supabase profile to the primary database only.
- Disable and remove shard-registry provisioning, per-shard migration and shard connection configuration from the Supabase path only after all callers and tests have been mapped.
- Do not silently delete the general sharding implementation if another supported self-hosted deployment still relies on it. Isolate it behind an explicit non-Supabase capability or remove it only after a repository-wide usage check proves it is unused.
- The existing Timescale decompression helper and Timescale shard initializer remain confined to the optional legacy external message-shard path; the Supabase single-database profile must not initialize or route through that path.
- Keep the initial implementation bounded to one database. Future horizontal scale should be an explicit architecture decision, not an implicit dependency on multiple Supabase projects.

### 3. Analytics event storage and rollups

- Replace all five `Analytics*Event` hypertables with native PostgreSQL tables. Use monthly range partitioning by `occurredAt` where justified by measured volume and query plans; all five existing primary keys include `occurredAt`, so their unique-key shape is compatible with partitioning.
- Preserve all event fields, enum values, workspace indexes and raw retention intent: ten years for all five event tables. `AnalyticsAgentResponseEvent` has no hourly aggregate today and remains a raw-event source for response/SLA statistics.
- Replace the four Timescale continuous aggregates with ordinary hourly rollup tables, preserving their exact grouping dimensions:
  - contact: workspace, event type, channel, sender type, country, source and admin;
  - bot message: workspace, response flag, response type, route type, result and AI provider;
  - conversation: workspace, event type and destination assignee;
  - message: workspace, event type, channel, sender type and admin.
- The current aggregate tables do not include every raw-event filter dimension (notably inbox ID, and in some cases channel). Preserve the current reader behavior: filtered queries that cannot be answered by the aggregate must continue to query raw events.
- Preserve real-time aggregate semantics. The existing aggregates are configured with `materialized_only = FALSE`; a native rollup refresh that ends one minute behind now must pair stored hourly buckets with a raw-event tail so recent events are not omitted. Recompute complete UTC-hour buckets and cover the unmaterialized tail from raw events.
- Recompute and upsert affected hourly buckets in bounded windows through an idempotent worker job. The current policy refreshes a seven-day lookback every five minutes and excludes the newest minute from materialization. Late events and retries must be safe: replace/recompute a bucket, never blindly add counts a second time.
- Preserve rollup retention: three years for contact, bot-message and conversation; ten years for message. Implement cleanup as explicit worker-managed PostgreSQL operations rather than Timescale policies.
- Replace every analytics `time_bucket()` call, including raw-event readers, with PostgreSQL-native bucketing. Use `date_bin()` for fixed minute/hour intervals and timezone-explicit `date_trunc()` expressions for day/month intervals; verify daylight-saving boundaries and result types.
- Provide an explicit backfill/rebuild path and validate aggregate parity against direct source-table queries, including null dimensions, late events, filtered reads, bucket boundaries and the real-time tail.
- Do not assume a full PostgreSQL materialized-view refresh is an acceptable substitute: it is not equivalent to the existing incremental continuous-aggregate behavior.

### 4. Conversion history

- Treat `ConversionEvent` separately from the five analytics event tables. It has a 13-month raw retention intent and an existing worker-managed `ConversionDailyStat` rollup/housekeeping design.
- Use native PostgreSQL monthly range partitions by `occurredAt`, with a DEFAULT partition and current-month plus three-future-month provisioning in the fresh-install migration.
- Extend the daily partition-maintenance worker to heal rows that reach DEFAULT and drop only complete monthly partitions whose upper bound is beyond the 13-month retention boundary. This preserves whole-chunk retention semantics; the oldest retained month may extend slightly beyond 13 months.
- Preserve the existing conversion daily/monthly rollup, backfill, dirty-day, claim, keyset-read and terminal-write semantics. Do not merge conversion history into the four hourly event rollups.
- Workspace purge deletes ConversionEvent through ordinary PostgreSQL deletes; it no longer needs Timescale decompression settings.

### 5. Connection and pooling

- Use the Supabase transaction pooler for short-lived/serverless Builder request traffic with the PostgreSQL driver configured for transaction-pooling compatibility (including disabling prepared statements where required by the selected pooler/driver mode).
- Use a direct or session-pooled connection for long-running Worker processes when required by worker transaction/session behavior. Keep the number of worker replicas and pool sizes within the project's connection budget.
- Replace the current high worker defaults with explicit deployment-profile limits and document the total connection budget across Builder, Worker, Realtime, migrations and maintenance jobs.
- Keep migrations on a direct/session-capable connection, not a transaction pooler if the migration runner uses session state or advisory locks.
- Verify TLS, connection timeouts, retry behavior, transaction semantics and graceful pool shutdown.

### 6. Object storage

- Treat Supabase Storage as a separate compatibility workstream. Validate upload, download, signed URL, copy, delete, content-type, large-file and retry semantics against the current S3-compatible storage abstraction.
- Do not assume Supabase Storage is a drop-in S3 API. If required semantics cannot be preserved, keep the abstraction and use an S3-compatible object store such as R2 or another provider rather than weakening file behavior.

## Migration and rollout approach

1. Inventory every Timescale SQL statement, extension reference, helper import, shard-routing call, analytics reader and maintenance command before editing.
2. Implement native schemas and migrations in a disposable PostgreSQL 17 environment first. Do not run migration or bootstrap commands against the user's live Supabase project.
3. For fresh databases, create the native schema directly. For any database with existing application data, use a separately tested copy/backfill/cutover migration; do not assume the empty target project represents every future deployment.
4. Keep migration steps idempotent where feasible and provide preflight checks for existing table shape, indexes, constraints and partition coverage.
5. Run schema-drift checks, migration tests, repository tests, query-plan checks and analytics parity tests after the related changes are complete.
6. Only after those checks pass should the Supabase deployment profile be considered compatible. Live database migration and deployment require separate explicit authorization.

## Acceptance criteria

- No required runtime path invokes Timescale-only SQL or requires the TimescaleDB extension.
- Message, attachment, all analytics event tables and conversion history work on native PostgreSQL with their existing identity, deduplication, retention and query semantics.
- Missing future partitions do not cause data loss or an unhandled insert outage; writes fall back to DEFAULT, and maintenance repairs missed months transactionally. Maintenance failures are logged and surfaced as failed worker jobs.
- Hourly analytics rollups match source-table aggregates for all supported dimensions, including late-arriving events, filtered reads, DST/bucket boundaries and the real-time raw tail.
- Conversion daily/monthly rollups remain exact under retries, status changes and retention housekeeping.
- Retention and backfill behavior are explicit, testable and do not delete operational messages unexpectedly.
- Supabase connection modes work without exhausting the project connection budget.
- Object-storage behavior is verified before changing the production storage provider.
- No live Supabase database, deployment or merge is performed as part of this phase without explicit authorization.

## Known open questions

- Determine whether monthly partitioning is justified for each analytics event table and ConversionEvent from measured volume and query plans; confirm the default-partition and maintenance strategy.
- Map every event writer and reader, including the response/SLA analytics path, before changing event storage.
- Verify the current raw-tail boundary and seven-day cutoff against the exact continuous-aggregate refresh behavior with parity tests.
- Verify conversion-history housekeeping and keyset reads on the native partitioned table.
- Determine whether any supported self-hosted deployment still depends on external message shards.
- Verify Supabase pooler behavior against the exact Node PostgreSQL driver version and all transaction/session features used by Builder and Worker.
- Complete the storage compatibility test matrix before selecting Supabase Storage versus an external S3-compatible provider.
