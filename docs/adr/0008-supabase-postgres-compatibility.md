# ADR 0008: Supabase-compatible PostgreSQL storage architecture

## Status

Accepted for the Supabase compatibility implementation. Phase 2 source changes are in progress; no live database objects have been changed.

Date: 2026-12-22

## Context

The target Supabase project is PostgreSQL 17.12. The current ChatbotX database implementation is not plain-PostgreSQL portable:

- `Message` and `Attachment` are created as TimescaleDB hypertables, with seven-day chunks and compression after 30 days.
- The analytics migration creates four Timescale hypertables, applies compression and retention policies, and creates four hourly continuous aggregates using `time_bucket()`.
- `packages/database/src/timescale.ts` exports `liftDecompressionLimit`, which issues a Timescale-only transaction-local setting. The shared database client re-exports it.
- Optional message sharding has a shard registry, routing and connection-management layer. The main client can be reused when external shards are not configured, but the deployment configuration and migration tooling still expose this infrastructure.
- The current message and attachment schemas use composite primary keys containing their time columns. Message source deduplication also includes `createdAt`. Those key shapes are compatible with PostgreSQL declarative range partitioning because each unique key includes its partition key.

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
- Keep the initial implementation bounded to one database. Future horizontal scale should be an explicit architecture decision, not an implicit dependency on multiple Supabase projects.

### 3. Analytics event storage and rollups

- Replace the four analytics hypertables with native PostgreSQL tables, using monthly range partitioning by `occurredAt` where query volume and retention justify it. Their existing primary keys include `occurredAt`, satisfying the partitioned unique-key requirement.
- Preserve event fields, enum values, workspace indexes and current retention intent: source event tables currently retain ten years; hourly rollups retain three years for contact, bot-message and conversation events, and ten years for message events.
- Replace the four Timescale continuous aggregates with ordinary hourly rollup tables.
- Recompute and upsert affected hourly buckets in bounded windows through an idempotent worker job. The existing Timescale policy refreshes a seven-day lookback every five minutes and excludes the newest minute; preserve this initial freshness/lookback contract unless tests show a different requirement.
- Make late-arriving events and retries safe. Rollup refresh must replace/recompute a bucket, not blindly add counts a second time.
- Provide an explicit backfill/rebuild command for older windows and validate aggregate parity against direct source-table queries.
- Use PostgreSQL date/time truncation or an equivalent stable UTC bucket expression in place of `time_bucket()`. Preserve timezone semantics explicitly.
- Do not assume a full materialized-view refresh is an acceptable substitute: standard PostgreSQL materialized-view refresh is not equivalent to Timescale's incremental continuous aggregate refresh for these workloads.

### 4. Connection and pooling

- Use the Supabase transaction pooler for short-lived/serverless Builder request traffic with the PostgreSQL driver configured for transaction-pooling compatibility (including disabling prepared statements where required by the selected pooler/driver mode).
- Use a direct or session-pooled connection for long-running Worker processes when required by worker transaction/session behavior. Keep the number of worker replicas and pool sizes within the project's connection budget.
- Replace the current high worker defaults with explicit deployment-profile limits and document the total connection budget across Builder, Worker, Realtime, migrations and maintenance jobs.
- Keep migrations on a direct/session-capable connection, not a transaction pooler if the migration runner uses session state or advisory locks.
- Verify TLS, connection timeouts, retry behavior, transaction semantics and graceful pool shutdown.

### 5. Object storage

- Treat Supabase Storage as a separate compatibility workstream. Validate upload, download, signed URL, copy, delete, content-type, large-file and retry semantics against the current S3-compatible storage abstraction.
- Do not assume Supabase Storage is a drop-in S3 API. If required semantics cannot be preserved, keep the abstraction and use an S3-compatible object store such as R2 or another provider rather than weakening file behavior.

## Migration and rollout approach

1. Inventory every Timescale SQL statement, extension reference, helper import, shard-routing call, analytics reader and maintenance command before editing.
2. Implement native schemas and migrations in a disposable PostgreSQL 17 environment first. Do not run migration or bootstrap commands against the user's live Supabase project.
3. For fresh databases, create the native partitioned schema directly. For any database with existing application data, use a separately tested copy/backfill/cutover migration; do not assume the empty target project represents every future deployment.
4. Keep migration steps idempotent where feasible and provide preflight checks for existing table shape, indexes, constraints and partition coverage.
5. Run schema-drift checks, migration tests, repository tests, query-plan checks and analytics parity tests after the related changes are complete.
6. Only after those checks pass should the Supabase deployment profile be considered compatible. Live database migration and deployment require separate explicit authorization.

## Acceptance criteria

- No required runtime path invokes Timescale-only SQL or requires the TimescaleDB extension.
- Message and attachment inserts, deduplication, history reads, attachment lookups and cleanup work across partition boundaries.
- Missing future partitions do not cause data loss or an unhandled insert outage; writes fall back to DEFAULT, and the maintenance job repairs missed months transactionally. Maintenance failures are logged and surfaced as failed worker jobs for operational monitoring.
- Analytics hourly rollups match source-table aggregates for all supported dimensions, including late-arriving events and bucket boundaries.
- Retention and backfill behavior are explicit, testable and do not delete operational messages unexpectedly.
- Supabase connection modes work without exhausting the project connection budget.
- Object-storage behavior is verified before changing the production storage provider.
- No live Supabase database, deployment or merge is performed as part of this phase without explicit authorization.

## Known open questions

- Confirm the exact query and conflict-target usage for all Message and Attachment repositories before finalizing partition DDL.
- Determine whether any supported self-hosted deployment still depends on external message shards.
- Map every analytics reader to the existing hourly aggregate names and confirm whether dashboards depend on real-time/raw-event fallback behavior.
- Verify Supabase pooler behavior against the exact Node PostgreSQL driver version and all transaction/session features used by Builder and Worker.
- Complete the storage compatibility test matrix before selecting Supabase Storage versus an external S3-compatible provider.
