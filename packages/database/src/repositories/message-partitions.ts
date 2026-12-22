import { db, sql } from "../client"
import { addUtcMonths } from "./mac-partitions"

const TABLES = [
  {
    parent: "Message",
    defaultPartition: "Message_default",
    timestampColumn: "createdAt",
  },
  {
    parent: "Attachment",
    defaultPartition: "Attachment_default",
    timestampColumn: "createdAt",
  },
  {
    parent: "ConversionEvent",
    defaultPartition: "ConversionEvent_default",
    timestampColumn: "occurredAt",
  },
] as const

const CREATE_LOCK_TIMEOUT = "10s"
const CREATE_STATEMENT_TIMEOUT = "60s"
const PARTITIONS_AHEAD = 3

const monthStartUtc = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1))

const toUtcBound = (date: Date): string =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01 00:00:00+00`

const partitionName = (parent: string, monthStart: Date): string =>
  `${parent}_${monthStart.getUTCFullYear()}_${String(monthStart.getUTCMonth() + 1).padStart(2, "0")}`

async function listDefaultMonths(
  defaultPartition: string,
  timestampColumn: string,
): Promise<Date[]> {
  const result = await db.execute<{ month: string }>(sql`
    SELECT DISTINCT
      to_char(
        date_trunc(
          'month',
          ${sql.identifier(timestampColumn)} AT TIME ZONE 'UTC'
        )::date,
        'YYYY-MM-DD'
      ) AS "month"
    FROM ${sql.identifier(defaultPartition)}
    ORDER BY 1
  `)
  return result.rows.map((row) => new Date(`${row.month}T00:00:00.000Z`))
}

/**
 * Creates one UTC monthly partition and repairs rows that previously landed
 * in DEFAULT. The parent is locked before touching DEFAULT so writers cannot
 * race the move. All work is transactional; a failure restores the rows.
 */
async function createMonthlyPartition(
  parent: string,
  defaultPartition: string,
  timestampColumn: string,
  monthStart: Date,
): Promise<{ created: boolean; movedRows: number }> {
  const name = partitionName(parent, monthStart)
  const from = toUtcBound(monthStart)
  const to = toUtcBound(addUtcMonths(monthStart, 1))
  const tempTable = `${parent}_partition_heal`

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('lock_timeout', ${CREATE_LOCK_TIMEOUT}, true)`,
    )
    await tx.execute(
      sql`SELECT set_config('statement_timeout', ${CREATE_STATEMENT_TIMEOUT}, true)`,
    )
    await tx.execute(
      sql`LOCK TABLE ${sql.identifier(parent)} IN ACCESS EXCLUSIVE MODE`,
    )

    const exists = await tx.execute<{ exists: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_inherits i
        JOIN pg_class child ON child.oid = i.inhrelid
        JOIN pg_class parent_table ON parent_table.oid = i.inhparent
        WHERE parent_table.relname = ${parent}
          AND child.relname = ${name}
      ) AS "exists"
    `)
    if (exists.rows[0]?.exists) {
      return { created: false, movedRows: 0 }
    }

    await tx.execute(sql`
      CREATE TEMP TABLE ${sql.identifier(tempTable)} ON COMMIT DROP AS
      SELECT *
      FROM ${sql.identifier(defaultPartition)}
      WHERE ${sql.identifier(timestampColumn)} >= ${from}::timestamptz
        AND ${sql.identifier(timestampColumn)} < ${to}::timestamptz
    `)

    const count = await tx.execute<{ total: number }>(sql`
      SELECT count(*)::int AS "total" FROM ${sql.identifier(tempTable)}
    `)
    const movedRows = Number(count.rows[0]?.total ?? 0)

    await tx.execute(sql`
      DELETE FROM ${sql.identifier(defaultPartition)}
      WHERE ${sql.identifier(timestampColumn)} >= ${from}::timestamptz
        AND ${sql.identifier(timestampColumn)} < ${to}::timestamptz
    `)

    await tx.execute(sql`
      CREATE TABLE ${sql.identifier(name)}
      PARTITION OF ${sql.identifier(parent)}
      FOR VALUES FROM (${sql.raw(`'${from}'`)}) TO (${sql.raw(`'${to}'`)})
    `)

    await tx.execute(sql`
      INSERT INTO ${sql.identifier(parent)}
      SELECT * FROM ${sql.identifier(tempTable)}
    `)

    return { created: true, movedRows }
  })
}

/**
 * Drops only complete ConversionEvent month partitions whose upper bound is
 * older than the 13-month boundary. This mirrors whole-chunk retention: the
 * oldest retained month can therefore extend slightly beyond 13 months.
 * The parent lock makes concurrent maintenance runs safe.
 */
async function dropExpiredConversionPartitions(
  currentMonth: Date,
): Promise<number> {
  const retentionBoundary = addUtcMonths(currentMonth, -13)
  const result = await db.execute<{ name: string }>(sql`
    SELECT child.relname AS "name"
    FROM pg_inherits i
    JOIN pg_class child ON child.oid = i.inhrelid
    JOIN pg_class parent_table ON parent_table.oid = i.inhparent
    WHERE parent_table.relname = 'ConversionEvent'
      AND child.relname ~ '^ConversionEvent_[0-9]{4}_[0-9]{2}$'
    ORDER BY child.relname
  `)
  let dropped = 0

  for (const row of result.rows) {
    const match = /^ConversionEvent_(\d{4})_(\d{2})$/.exec(row.name)
    if (!match) continue

    const month = new Date(
      Date.UTC(Number(match[1]), Number(match[2]) - 1, 1),
    )
    if (addUtcMonths(month, 1).getTime() > retentionBoundary.getTime()) {
      continue
    }

    const didDrop = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('lock_timeout', ${CREATE_LOCK_TIMEOUT}, true)`,
      )
      await tx.execute(
        sql`LOCK TABLE "ConversionEvent" IN ACCESS EXCLUSIVE MODE`,
      )
      const attached = await tx.execute<{ exists: boolean }>(sql`
        SELECT EXISTS (
          SELECT 1
          FROM pg_inherits i
          JOIN pg_class child ON child.oid = i.inhrelid
          JOIN pg_class parent_table ON parent_table.oid = i.inhparent
          WHERE parent_table.relname = 'ConversionEvent'
            AND child.relname = ${row.name}
        ) AS "exists"
      `)
      if (!attached.rows[0]?.exists) return false

      await tx.execute(sql`DROP TABLE ${sql.identifier(row.name)}`)
      return true
    })
    if (didDrop) dropped++
  }

  return dropped
}

/**
 * Maintains Message, Attachment and ConversionEvent monthly partitions in UTC.
 * It creates the current month plus three future months and heals every month
 * represented in each DEFAULT partition. ConversionEvent additionally retains
 * complete monthly partitions for at least 13 months.
 */
export async function maintainMessageAttachmentPartitions(): Promise<{
  created: number
  movedRows: number
  droppedExpiredPartitions: number
}> {
  const currentMonth = monthStartUtc(new Date())
  let created = 0
  let movedRows = 0

  for (const table of TABLES) {
    const months = new Map<number, Date>()
    for (const month of await listDefaultMonths(
      table.defaultPartition,
      table.timestampColumn,
    )) {
      months.set(month.getTime(), monthStartUtc(month))
    }
    for (let offset = 0; offset <= PARTITIONS_AHEAD; offset++) {
      const month = addUtcMonths(currentMonth, offset)
      months.set(month.getTime(), month)
    }

    const orderedMonths = [...months.values()].sort(
      (a, b) => a.getTime() - b.getTime(),
    )
    for (const month of orderedMonths) {
      const result = await createMonthlyPartition(
        table.parent,
        table.defaultPartition,
        table.timestampColumn,
        month,
      )
      if (result.created) created++
      movedRows += result.movedRows
    }
  }

  const droppedExpiredPartitions =
    await dropExpiredConversionPartitions(currentMonth)
  return { created, movedRows, droppedExpiredPartitions }
}
