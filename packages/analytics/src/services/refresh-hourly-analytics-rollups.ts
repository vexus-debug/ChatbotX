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

    const windowStart = sql`date_trunc('hour', now() - interval '7 days')`
    const refreshUntil = sql`now() - interval '1 minute'`
    const lastBucket = sql`date_bin('1 hour', now() - interval '1 minute', TIMESTAMPTZ '2000-01-01 00:00:00+00')`

    await tx.execute(sql`
      DELETE FROM analytics_contact_events_hourly_rollup
      WHERE bucket >= ${windowStart} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_contact_events_hourly_rollup
        (bucket, "workspaceId", "eventType", channel, "senderType", country, source, "adminId", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "eventType", channel, "senderType", country, source, "adminId",
        COUNT(*)::bigint
      FROM "AnalyticsContactEvent"
      WHERE "occurredAt" >= ${windowStart} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    `)

    await tx.execute(sql`
      DELETE FROM analytics_bot_message_events_hourly_rollup
      WHERE bucket >= ${windowStart} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_bot_message_events_hourly_rollup
        (bucket, "workspaceId", "hasResponse", "responseType", "routeType", result, "aiProvider", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "hasResponse", "responseType", "routeType", result, "aiProvider",
        COUNT(*)::bigint
      FROM "AnalyticsBotMessageEvent"
      WHERE "occurredAt" >= ${windowStart} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4, 5, 6, 7
    `)

    await tx.execute(sql`
      DELETE FROM analytics_conversation_events_hourly_rollup
      WHERE bucket >= ${windowStart} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_conversation_events_hourly_rollup
        (bucket, "workspaceId", "eventType", "toAssignee", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "eventType", "toAssignee", COUNT(*)::bigint
      FROM "AnalyticsConversationEvent"
      WHERE "occurredAt" >= ${windowStart} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4
    `)

    await tx.execute(sql`
      DELETE FROM analytics_message_events_hourly_rollup
      WHERE bucket >= ${windowStart} AND bucket <= ${lastBucket}
    `)
    await tx.execute(sql`
      INSERT INTO analytics_message_events_hourly_rollup
        (bucket, "workspaceId", "eventType", channel, "senderType", "adminId", count)
      SELECT
        date_bin('1 hour', "occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
        "workspaceId", "eventType", channel, "senderType", "adminId", COUNT(*)::bigint
      FROM "AnalyticsMessageEvent"
      WHERE "occurredAt" >= ${windowStart} AND "occurredAt" < ${refreshUntil}
      GROUP BY 1, 2, 3, 4, 5, 6
    `)

    // Match the original continuous-aggregate retention windows.
    await tx.execute(sql`
      DELETE FROM analytics_contact_events_hourly_rollup
      WHERE bucket < now() - interval '3 years'
    `)
    await tx.execute(sql`
      DELETE FROM analytics_bot_message_events_hourly_rollup
      WHERE bucket < now() - interval '3 years'
    `)
    await tx.execute(sql`
      DELETE FROM analytics_conversation_events_hourly_rollup
      WHERE bucket < now() - interval '3 years'
    `)
    await tx.execute(sql`
      DELETE FROM analytics_message_events_hourly_rollup
      WHERE bucket < now() - interval '10 years'
    `)

    await tx.execute(sql`
      UPDATE analytics_hourly_rollup_state
      SET refreshed_until = ${refreshUntil}
      WHERE id = TRUE
    `)
  })
}
