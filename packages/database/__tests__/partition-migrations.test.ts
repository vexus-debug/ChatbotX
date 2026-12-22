import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const drizzleDir = join(import.meta.dirname, "../drizzle")

const analyticsSql = readFileSync(
  join(
    drizzleDir,
    "20260517074023_migrate_analytics_to_timescaledb_table/migration.sql",
  ),
  "utf8",
)

const agentResponseSql = readFileSync(
  join(drizzleDir, "20261018142305_working_hours/migration.sql"),
  "utf8",
)

const conversionHistorySql = readFileSync(
  join(
    drizzleDir,
    "20261203050120_conversion_history_and_enums/migration.sql",
  ),
  "utf8",
)

const messagePartitionsSource = readFileSync(
  join(import.meta.dirname, "../src/repositories/message-partitions.ts"),
  "utf8",
)

const contactOnBroadcastSql = readFileSync(
  join(
    drizzleDir,
    "20260612235000_partition_contact_on_broadcast/migration.sql",
  ),
  "utf8",
)

const messageAttachmentSql = readFileSync(
  join(
    drizzleDir,
    "20260622040000_align_message_attachment_to_shard_schema/migration.sql",
  ),
  "utf8",
)

const messageUpdateSql = readFileSync(
  join(drizzleDir, "20260622055234_update_message_table/migration.sql"),
  "utf8",
)

const attachmentKeepOriginalSql = readFileSync(
  join(drizzleDir, "20261013051918_add_attachment_keep_original/migration.sql"),
  "utf8",
)

const messageSendErrorSql = readFileSync(
  join(drizzleDir, "20260812160037_add-message-send-error/migration.sql"),
  "utf8",
)

const sequenceSql = readFileSync(
  join(
    drizzleDir,
    "20260612235500_partition_contact_on_sequence_and_dispatch/migration.sql",
  ),
  "utf8",
)

function insertColumns(sql: string, tableName: string) {
  const match = new RegExp(
    `INSERT INTO "${tableName}" \\((?<columns>[\\s\\S]*?)\\)\\s*SELECT`,
  ).exec(sql)

  if (!match?.groups?.columns) {
    throw new Error(`Missing INSERT column list for ${tableName}`)
  }

  return match.groups.columns
}

describe("partition migrations", () => {
  test("Message and Attachment use native PostgreSQL monthly partition-compatible keys", () => {
    expect(messageAttachmentSql).toContain(
      'CREATE TABLE "Message" (',
    )
    expect(messageAttachmentSql).toContain(
      ') PARTITION BY RANGE ("createdAt");',
    )
    expect(messageAttachmentSql).toContain(
      'CREATE TABLE "Message_default" PARTITION OF "Message" DEFAULT;',
    )
    expect(messageAttachmentSql).toContain(
      'CREATE TABLE "Attachment_default" PARTITION OF "Attachment" DEFAULT;',
    )
    expect(messageAttachmentSql).toContain(
      'PRIMARY KEY ("id", "createdAt")',
    )
    expect(messageAttachmentSql).toContain(
      'CREATE UNIQUE INDEX "Message_source_dedup_idx"',
    )
    expect(messageAttachmentSql).toContain(
      'ON "Message" ("contactInboxId", "sourceId", "createdAt")',
    )
    expect(messageAttachmentSql).not.toMatch(/timescaledb|create_hypertable|add_compression_policy/i)
  })

  test("later Message and Attachment migrations remain valid on partitioned parents", () => {
    expect(messageUpdateSql).toContain(
      'ALTER TABLE "Message" ADD COLUMN "deletedAt"',
    )
    expect(messageUpdateSql).toContain(
      'CREATE INDEX IF NOT EXISTS "Message_conversationId_type_idx"',
    )
    expect(messageUpdateSql).toContain(
      'CREATE INDEX IF NOT EXISTS "Message_parentId_idx"',
    )
    expect(messageSendErrorSql).toContain(
      'ALTER TABLE "Message" ADD COLUMN "sendError" text',
    )
    expect(attachmentKeepOriginalSql).toContain(
      'ALTER TABLE "Attachment" ADD COLUMN "keepOriginal" boolean',
    )
  })

  test("analytics events and hourly rollups use native PostgreSQL", () => {
    expect(analyticsSql).not.toMatch(/timescaledb|create_hypertable|time_bucket|add_retention_policy|add_compression_policy/i)
    expect(analyticsSql).toContain("CREATE TABLE analytics_contact_events_hourly_rollup")
    expect(analyticsSql).toContain("CREATE TABLE analytics_bot_message_events_hourly_rollup")
    expect(analyticsSql).toContain("CREATE TABLE analytics_conversation_events_hourly_rollup")
    expect(analyticsSql).toContain("CREATE TABLE analytics_message_events_hourly_rollup")
    expect(analyticsSql).toContain("NULLS NOT DISTINCT")
    expect(analyticsSql).toContain("CREATE VIEW analytics_contact_events_hourly")
    expect(analyticsSql).toContain("CREATE VIEW analytics_bot_message_events_hourly")
    expect(analyticsSql).toContain("CREATE VIEW analytics_conversation_events_hourly")
    expect(analyticsSql).toContain("CREATE VIEW analytics_message_events_hourly")
    expect(analyticsSql).toContain("analytics_hourly_rollup_state")
    expect(analyticsSql).toContain('REFERENCES "Workspace"("id") ON DELETE CASCADE')
    expect(analyticsSql).toContain('"AnalyticsContactEvent_occurredAt_retention_idx"')
    expect(analyticsSql).toContain('"AnalyticsMessageEvent_occurredAt_retention_idx"')
    expect(agentResponseSql).toContain('"AnalyticsAgentResponseEvent_occurredAt_retention_idx"')
    expect(agentResponseSql).not.toMatch(/timescaledb|create_hypertable|add_retention_policy|add_compression_policy/i)
  })

  test("ConversionEvent uses native monthly partitions and preserves its history keys", () => {
    expect(conversionHistorySql).toContain(
      'CREATE TABLE "ConversionEvent" (',
    )
    expect(conversionHistorySql).toContain(
      ') PARTITION BY RANGE ("occurredAt");',
    )
    expect(conversionHistorySql).toContain(
      'CREATE TABLE "ConversionEvent_default" PARTITION OF "ConversionEvent" DEFAULT;',
    )
    expect(conversionHistorySql).toContain('FOR month_offset IN 0..3 LOOP')
    expect(conversionHistorySql).toContain(
      'PRIMARY KEY("occurredAt","id")',
    )
    expect(conversionHistorySql).toContain(
      'REFERENCES "Workspace"("id") ON DELETE CASCADE',
    )
    expect(conversionHistorySql).not.toMatch(
      /timescaledb|create_hypertable|add_compression_policy|add_retention_policy/i,
    )
  })

  test("ConversionEvent partition maintenance heals DEFAULT and enforces retention", () => {
    expect(messagePartitionsSource).toContain('parent: "ConversionEvent"')
    expect(messagePartitionsSource).toContain('timestampColumn: "occurredAt"')
    expect(messagePartitionsSource).toContain("CREATE TEMP TABLE")
    expect(messagePartitionsSource).toContain("LOCK TABLE")
    expect(messagePartitionsSource).toContain("addUtcMonths(currentMonth, -13)")
    expect(messagePartitionsSource).toContain('DROP TABLE ${sql.identifier(row.name)}')
  })

  test("ContactOnBroadcast copy uses explicit columns and excludes generated isRead", () => {
    expect(contactOnBroadcastSql).not.toContain("SELECT *")

    const columns = insertColumns(
      contactOnBroadcastSql,
      "ContactOnBroadcast_new",
    )
    expect(columns).toContain('"broadcastId"')
    expect(columns).toContain('"sent"')
    expect(columns).not.toContain('"isRead"')
  })

  test("SequenceDispatch copy excludes generated isRead and stale ContactOnSequence columns", () => {
    expect(sequenceSql).not.toContain("SELECT *")

    const dispatchColumns = insertColumns(sequenceSql, "SequenceDispatch_new")
    expect(dispatchColumns).toContain('"status"')
    expect(dispatchColumns).toContain('"workspaceId"')
    expect(dispatchColumns).not.toContain('"isRead"')

    const enrollmentColumns = insertColumns(
      sequenceSql,
      "ContactOnSequence_new",
    )
    expect(enrollmentColumns).not.toContain('"errorCount"')
  })

  test("validates new partitioned tables before irreversible drops", () => {
    const broadcastValidation = contactOnBroadcastSql.indexOf(
      "ContactOnBroadcast_new expected 64 partitions",
    )
    const broadcastDrop = contactOnBroadcastSql.indexOf(
      'DROP TABLE "ContactOnBroadcast_old"',
    )
    expect(broadcastValidation).toBeGreaterThanOrEqual(0)
    expect(broadcastValidation).toBeLessThan(broadcastDrop)

    const sequenceValidation = sequenceSql.indexOf(
      "SequenceDispatch_new expected 64 partitions",
    )
    const sequenceDrop = sequenceSql.indexOf(
      'DROP TABLE "SequenceDispatch_old"',
    )
    expect(sequenceValidation).toBeGreaterThanOrEqual(0)
    expect(sequenceValidation).toBeLessThan(sequenceDrop)
  })

  test("SequenceDispatch uses workspace hash partitioning without idempotency registry", () => {
    expect(sequenceSql).toContain(
      'CONSTRAINT "SequenceDispatch_new_pkey" PRIMARY KEY ("id", "workspaceId")',
    )
    expect(sequenceSql).toContain('PARTITION BY HASH ("workspaceId")')
    expect(sequenceSql).toContain(
      'CREATE UNIQUE INDEX "SequenceDispatch_idempotencyKey_key_new"',
    )
    expect(sequenceSql).toContain(
      'ON "SequenceDispatch_new" ("idempotencyKey", "workspaceId")',
    )
    expect(sequenceSql).toContain(
      'CREATE INDEX "SequenceDispatch_pending_runAtMs_idx_new"',
    )
    expect(sequenceSql).toContain(
      'CREATE INDEX "SequenceDispatch_pending_bucket_runAtMs_idx_new"',
    )
    expect(sequenceSql).not.toContain('PARTITION BY LIST ("status")')
    expect(sequenceSql).not.toContain('"SequenceDispatchIdempotency"')
  })
})
