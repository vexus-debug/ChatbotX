import { db, sql } from "@chatbotx.io/database/client"

/**
 * Rebuilds the recent hourly analytics window from source events.
 *
 * The refresh watermark is committed in the same transaction as the rollups.
 * The SQL views add raw events at or after that watermark, so readers never
 * observe a gap between a refresh and the live tail. Rebuilding (rather than
 * incrementing) buckets makes retries and late-arriving events idempotent.
 */
export async function refreshHourlyAnalyticsRollups(): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('chatbotx:analytics-hourly-rollups'))`,
    )

    // Capture one exact cutoff for every delete, insert and watermark update.
    // Computing now() separately would create a small uncovered interval.
    const bounds = await tx.execute<{ startAt: Date; refreshUntil: Date }>(sql`
      SELECT
        date_trunc('hour', now() - interval '7 days', 'UTC') AS "startAt",
        now() - interval '1 minute' AS "refreshUntil"
    `)
    const row = bounds.rows[0]
    if (!row) throw new Error("Could not determine analytics rollup refresh window")
    const { startAt, refreshUntil } = row
    const lastBucket = new Date(
      Math.floor(refreshUntil.getTime() / 3_600_000) * 3_600_000,
    )

    await tx.execute(sql`
      DELETE FROM analytics_contact_events_hourly_rollup
      WHERE bucket >= ${startAt} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_contact_events_hourly_rollup
        (bucket, "workspaceId", "eventType", channel, "senderType", country, source, "adminId", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "eventType", channel, "senderType", country, source, "adminId",
        COUNT(*)::bigint
      FROM "AnalyticsContactEvent"
      WHERE "occurredAt" >= ${startAt} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    `)

    await tx.execute(sql`
      DELETE FROM analytics_bot_message_events_hourly_rollup
      WHERE bucket >= ${startAt} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_bot_message_events_hourly_rollup
        (bucket, "workspaceId", "hasResponse", "responseType", "routeType", result, "aiProvider", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "hasResponse", "responseType", "routeType", result, "aiProvider",
        COUNT(*)::bigint
      FROM "AnalyticsBotMessageEvent"
      WHERE "occurredAt" >= ${startAt} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4, 5, 6, 7
    `)

    await tx.execute(sql`
      DELETE FROM analytics_conversation_events_hourly_rollup
      WHERE bucket >= ${startAt} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_conversation_events_hourly_rollup
        (bucket, "workspaceId", "eventType", "toAssignee", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "eventType", "toAssignee", COUNT(*)::bigint
      FROM "AnalyticsConversationEvent"
      WHERE "occurredAt" >= ${startAt} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4
    `)

    await tx.execute(sql`
      DELETE FROM analytics_message_events_hourly_rollup
      WHERE bucket >= ${startAt} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_message_events_hourly_rollup
        (bucket, "workspaceId", "eventType", channel, "senderType", "adminId", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "eventType", channel, "senderType", "adminId", COUNT(*)::bigint
      FROM "AnalyticsMessageEvent"
      WHERE "occurredAt" >= ${startAt} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4, 5, 6
    `)

    // Preserve the original ten-year raw-event retention and the original
    // three-/ten-year rollup retention without unbounded DELETE statements.
    const pruneExpired = async (table: string, age: string) => {
      for (let batch = 0; batch < 2; batch += 1) {
        const result = await tx.execute(sql`
          DELETE FROM ${sql.raw(table)}
          WHERE ctid IN (
            SELECT ctid
            FROM ${sql.raw(table)}
            WHERE "occurredAt" < now() - ${age}::interval
            ORDER BY "occurredAt"
            LIMIT 5000
          )
        `)
        if ((result.rowCount ?? 0) < 5000) break
      }
    }
    await pruneExpired('"AnalyticsBotMessageEvent"', "10 years")
    await pruneExpired('"AnalyticsContactEvent"', "10 years")
    await pruneExpired('"AnalyticsConversationEvent"', "10 years")
    await pruneExpired('"AnalyticsMessageEvent"', "10 years")
    await pruneExpired('"AnalyticsAgentResponseEvent"', "10 years")

    const pruneRollup = async (table: string, age: string) => {
      for (let batch = 0; batch < 2; batch += 1) {
        const result = await tx.execute(sql`
          DELETE FROM ${sql.raw(table)}
          WHERE ctid IN (
            SELECT ctid
            FROM ${sql.raw(table)}
            WHERE bucket < now() - ${age}::interval
            ORDER BY bucket
            LIMIT 5000
          )
        `)
        if ((result.rowCount ?? 0) < 5000) break
      }
    }
    await pruneRollup("analytics_contact_events_hourly_rollup", "3 years")
    await pruneRollup("analytics_bot_message_events_hourly_rollup", "3 years")
    await pruneRollup("analytics_conversation_events_hourly_rollup", "3 years")
    await pruneRollup("analytics_message_events_hourly_rollup", "10 years")

    await tx.execute(sql`
      UPDATE analytics_hourly_rollup_state
      SET refreshed_until = ${refreshUntil}
      WHERE id = TRUE
    `)
  })
}
