# Contact full name — upgrade steps (2026-12)

Who must act: every operator who upgrades past the release that adds
`Contact.displayName` (self-hosted installs included).

What it does: a contact keeps the full name the channel or a member gave it
(`Contact.displayName`, internal; the API and the UI call it **Full name**,
`fullName`). `Contact.fullName` stops being a generated column and becomes a
plain column kept by two triggers, so every writer, including raw SQL and an old
app version during a rolling deploy, gets the same result. Keyword search also
matches the full name, through a new index.

## Before you start

- **PostgreSQL 13 or newer.** The first migration checks the version and stops
  with a clear message on an older server (`ALTER COLUMN ... DROP EXPRESSION`
  needs 13).
- **Logical replication.** DDL is not replicated, and logical apply does not fire
  ordinary triggers. If you replicate `Contact` logically: pause the
  subscription, migrate the subscriber, migrate the publisher, check that the
  publication publishes both `"displayName"` and `"fullName"` (a column list does
  not pick up new columns), resume, then compare `"fullName"` on both sides.
  Physical replicas need nothing.
- **Disk headroom for the new index.** `contact_name_phone_search_index` builds
  the new search index while the old one still exists, so the `Contact` table's
  index storage needs room for both until the old one is dropped.
- **No long transactions open.** `CREATE INDEX CONCURRENTLY` waits for every
  transaction that started before it (a long report, a stuck session) to finish
  before it can complete; check `pg_stat_activity` first and end idle-in-
  transaction sessions, or the migration looks hung.

## Steps

1. **Migrate before deploying the code**, off-peak, with `RUN_DB_MIGRATE` unset
   for the deploy (the Docker builder would migrate at start, at peak):

   ```bash
   pnpm --filter @chatbotx.io/database db:migrate
   ```

   - `contact_full_name_display_name` runs in one transaction. It rewrites no
     table and no index, and gives up after 5 seconds if it cannot get its lock.
   - `contact_name_phone_search_index` builds the new search index with
     `CONCURRENTLY` and drops the old one only when the new one is valid. If it
     fails, rerun it: a leftover invalid index is removed and rebuilt.

2. **Deploy** the builder and the worker. An older release keeps working against
   the migrated database, with one limit: until every old builder and worker is
   drained, an old automatic profile lookup does not know about a full name set
   without first and last name, and may replace it with the channel's first +
   last name. Finish the rollout promptly, or drain the old workers before you
   deploy, so no old process runs next to the new builder.

## What changes for users

- Exports, webhooks, sorting and saved filters use the corrected full name. A
  saved filter on a name as it used to show ("Tuan Anh") can stop matching.
- Existing contacts keep their stored name until a channel or a member sets a
  full name for them; nothing is backfilled by this release.
- `PATCH /v1/contacts/{identifier}` and the old `PUT` now honour `fullName`
  (`""` clears it) and reject one over 200 characters. A client that reads a
  contact, changes the first name and sends back the whole body with the old
  `fullName` keeps that `fullName`: the first name changes, the name shown does
  not. Send the new `fullName` too (or `""`) when the shown name must follow.
- `POST /v1/contacts/{identifier}/refresh-profile` now always re-reads the
  channel, also for a contact that already has a name, and replaces the names no
  member edited and the avatar (a picture set by hand is kept). Repeated calls
  for the same channel wait a few minutes (`status: "skipped"`,
  `reason: "coolingDown"`).
