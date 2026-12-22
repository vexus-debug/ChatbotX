-- DROP TABLE IF EXISTS "AnalyticsManifestStatus" CASCADE;--> statement-breakpoint
-- DROP MATERIALIZED VIEW IF EXISTS analytics_contact_events_hourly CASCADE;--> statement-breakpoint
-- DROP MATERIALIZED VIEW IF EXISTS analytics_bot_message_events_hourly CASCADE;--> statement-breakpoint
-- DROP MATERIALIZED VIEW IF EXISTS analytics_conversation_events_hourly CASCADE;--> statement-breakpoint
-- DROP MATERIALIZED VIEW IF EXISTS analytics_message_events_hourly CASCADE;--> statement-breakpoint
-- DROP TABLE IF EXISTS "AnalyticsBotMessageEvent" CASCADE;--> statement-breakpoint
-- DROP TABLE IF EXISTS "AnalyticsContactEvent" CASCADE;--> statement-breakpoint
-- DROP TABLE IF EXISTS "AnalyticsConversationEvent" CASCADE;--> statement-breakpoint
-- DROP TABLE IF EXISTS "AnalyticsMessageEvent" CASCADE;--> statement-breakpoint
-- DROP TYPE IF EXISTS "analyticsBotResponseType" CASCADE;--> statement-breakpoint
-- DROP TYPE IF EXISTS "analyticsBotResult" CASCADE;--> statement-breakpoint
-- DROP TYPE IF EXISTS "analyticsBotRouteType" CASCADE;--> statement-breakpoint
-- DROP TYPE IF EXISTS "analyticsContactEventType" CASCADE;--> statement-breakpoint
-- DROP TYPE IF EXISTS "analyticsMessageEventType" CASCADE;--> statement-breakpoint
-- DROP TYPE IF EXISTS "analyticsContactSenderType" CASCADE;--> statement-breakpoint
-- DROP TYPE IF EXISTS "analyticsConversationEventType" CASCADE;--> statement-breakpoint
CREATE TYPE "analyticsBotResponseType" AS ENUM('automated_response', 'ai_agent', 'flow', 'none');--> statement-breakpoint
CREATE TYPE "analyticsBotResult" AS ENUM('success', 'fallback');--> statement-breakpoint
CREATE TYPE "analyticsBotRouteType" AS ENUM('flow', 'agent', 'fallback');--> statement-breakpoint
CREATE TYPE "analyticsContactEventType" AS ENUM('contact_created', 'contact_deleted', 'contact_blocked');--> statement-breakpoint
CREATE TYPE "analyticsMessageEventType" AS ENUM('message_human_sent', 'message_bot_sent');--> statement-breakpoint
CREATE TYPE "analyticsContactSenderType" AS ENUM('bot', 'human');--> statement-breakpoint
CREATE TYPE "analyticsConversationEventType" AS ENUM('conversation_created', 'conversation_assigned', 'conversation_unassigned', 'conversation_transferred_to_human', 'conversation_transferred_to_bot', 'conversation_followed', 'conversation_unfollowed', 'conversation_archived', 'conversation_unarchived');--> statement-breakpoint
CREATE TABLE "AnalyticsBotMessageEvent" (
	"eventId" text,
	"workspaceId" bigint NOT NULL,
	"messageId" bigint NOT NULL,
	"conversationId" bigint NOT NULL,
	"occurredAt" timestamp(6) with time zone,
	"hasResponse" boolean DEFAULT false NOT NULL,
	"responseType" "analyticsBotResponseType",
	"routeType" "analyticsBotRouteType",
	"result" "analyticsBotResult",
	"aiProvider" text,
	"channel" text,
	"source" text,
	"metadata" jsonb,
	"insertedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AnalyticsBotMessageEvent_pkey" PRIMARY KEY("occurredAt","eventId")
);
--> statement-breakpoint
CREATE TABLE "AnalyticsContactEvent" (
	"eventId" text,
	"workspaceId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"eventType" "analyticsContactEventType" NOT NULL,
	"occurredAt" timestamp(6) with time zone,
	"source" text,
	"sourceId" text,
	"channel" text,
	"country" text,
	"senderType" "analyticsContactSenderType",
	"adminId" bigint,
	"metadata" jsonb,
	"insertedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AnalyticsContactEvent_pkey" PRIMARY KEY("occurredAt","eventId")
);
--> statement-breakpoint
CREATE TABLE "AnalyticsConversationEvent" (
	"eventId" text,
	"workspaceId" bigint NOT NULL,
	"conversationId" bigint NOT NULL,
	"eventType" "analyticsConversationEventType" NOT NULL,
	"occurredAt" timestamp(6) with time zone,
	"fromAssignee" bigint,
	"toAssignee" bigint,
	"channel" text,
	"metadata" jsonb,
	"insertedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AnalyticsConversationEvent_pkey" PRIMARY KEY("occurredAt","eventId")
);
--> statement-breakpoint
CREATE TABLE "AnalyticsMessageEvent" (
	"eventId" text NOT NULL,
	"workspaceId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"eventType" "analyticsMessageEventType" NOT NULL,
	"occurredAt" timestamp(6) with time zone NOT NULL,
	"senderType" "analyticsContactSenderType",
	"adminId" bigint,
	"channel" text,
	"source" text,
	"sourceId" text,
	"metadata" jsonb,
	"insertedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AnalyticsMessageEvent_pkey" PRIMARY KEY("occurredAt","eventId")
);
--> statement-breakpoint
CREATE INDEX "AnalyticsBotMessageEvent_workspaceId_occurredAt_idx" ON "AnalyticsBotMessageEvent" ("workspaceId","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsBotMessageEvent_workspaceId_aiProvider_occurredAt_idx" ON "AnalyticsBotMessageEvent" ("workspaceId","aiProvider","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsBotMessageEvent_workspaceId_hasResponse_result_occurredAt_idx" ON "AnalyticsBotMessageEvent" ("workspaceId","hasResponse","result","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsContactEvent_workspaceId_occurredAt_eventType_idx" ON "AnalyticsContactEvent" ("workspaceId","occurredAt","eventType");--> statement-breakpoint
CREATE INDEX "AnalyticsContactEvent_workspaceId_eventType_occurredAt_idx" ON "AnalyticsContactEvent" ("workspaceId","eventType","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsContactEvent_workspaceId_adminId_occurredAt_idx" ON "AnalyticsContactEvent" ("workspaceId","adminId","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsConversationEvent_workspaceId_occurredAt_eventType_idx" ON "AnalyticsConversationEvent" ("workspaceId","occurredAt","eventType");--> statement-breakpoint
CREATE INDEX "AnalyticsConversationEvent_workspaceId_toAssignee_occurredAt_idx" ON "AnalyticsConversationEvent" ("workspaceId","toAssignee","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsMessageEvent_workspaceId_occurredAt_eventType_idx" ON "AnalyticsMessageEvent" ("workspaceId","occurredAt","eventType");--> statement-breakpoint
CREATE INDEX "AnalyticsMessageEvent_workspaceId_eventType_occurredAt_idx" ON "AnalyticsMessageEvent" ("workspaceId","eventType","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsMessageEvent_workspaceId_adminId_occurredAt_idx" ON "AnalyticsMessageEvent" ("workspaceId","adminId","occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsMessageEvent_workspaceId_senderType_occurredAt_idx" ON "AnalyticsMessageEvent" ("workspaceId","senderType","occurredAt");--> statement-breakpoint
ALTER TABLE "AnalyticsBotMessageEvent" ADD CONSTRAINT "AnalyticsBotMessageEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "AnalyticsContactEvent" ADD CONSTRAINT "AnalyticsContactEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "AnalyticsConversationEvent" ADD CONSTRAINT "AnalyticsConversationEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "AnalyticsMessageEvent" ADD CONSTRAINT "AnalyticsMessageEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- Native PostgreSQL hourly rollups. The worker refreshes the materialized
-- seven-day window every five minutes; views below add the raw event tail after
-- the last successful refresh to preserve real-time aggregate semantics.
CREATE INDEX "AnalyticsBotMessageEvent_occurredAt_retention_idx" ON "AnalyticsBotMessageEvent" ("occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsContactEvent_occurredAt_retention_idx" ON "AnalyticsContactEvent" ("occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsConversationEvent_occurredAt_retention_idx" ON "AnalyticsConversationEvent" ("occurredAt");--> statement-breakpoint
CREATE INDEX "AnalyticsMessageEvent_occurredAt_retention_idx" ON "AnalyticsMessageEvent" ("occurredAt");--> statement-breakpoint
CREATE TABLE analytics_hourly_rollup_state (
  id boolean PRIMARY KEY DEFAULT TRUE CHECK (id),
  refreshed_until timestamptz
);--> statement-breakpoint
INSERT INTO analytics_hourly_rollup_state (id, refreshed_until) VALUES (TRUE, NULL);--> statement-breakpoint

CREATE TABLE analytics_contact_events_hourly_rollup (
  bucket timestamptz NOT NULL,
  "workspaceId" bigint NOT NULL REFERENCES "Workspace"("id") ON DELETE CASCADE,
  "eventType" "analyticsContactEventType" NOT NULL,
  channel text,
  "senderType" "analyticsContactSenderType",
  country text,
  source text,
  "adminId" bigint,
  count bigint NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX analytics_contact_events_hourly_rollup_key
  ON analytics_contact_events_hourly_rollup
  (bucket, "workspaceId", "eventType", channel, "senderType", country, source, "adminId")
  NULLS NOT DISTINCT;--> statement-breakpoint
CREATE INDEX analytics_contact_events_hourly_rollup_workspace_bucket_idx
  ON analytics_contact_events_hourly_rollup ("workspaceId", bucket);--> statement-breakpoint

CREATE TABLE analytics_bot_message_events_hourly_rollup (
  bucket timestamptz NOT NULL,
  "workspaceId" bigint NOT NULL REFERENCES "Workspace"("id") ON DELETE CASCADE,
  "hasResponse" boolean NOT NULL,
  "responseType" "analyticsBotResponseType",
  "routeType" "analyticsBotRouteType",
  result "analyticsBotResult",
  "aiProvider" text,
  count bigint NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX analytics_bot_message_events_hourly_rollup_key
  ON analytics_bot_message_events_hourly_rollup
  (bucket, "workspaceId", "hasResponse", "responseType", "routeType", result, "aiProvider")
  NULLS NOT DISTINCT;--> statement-breakpoint
CREATE INDEX analytics_bot_message_events_hourly_rollup_workspace_bucket_idx
  ON analytics_bot_message_events_hourly_rollup ("workspaceId", bucket);--> statement-breakpoint

CREATE TABLE analytics_conversation_events_hourly_rollup (
  bucket timestamptz NOT NULL,
  "workspaceId" bigint NOT NULL REFERENCES "Workspace"("id") ON DELETE CASCADE,
  "eventType" "analyticsConversationEventType" NOT NULL,
  "toAssignee" bigint,
  count bigint NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX analytics_conversation_events_hourly_rollup_key
  ON analytics_conversation_events_hourly_rollup
  (bucket, "workspaceId", "eventType", "toAssignee")
  NULLS NOT DISTINCT;--> statement-breakpoint
CREATE INDEX analytics_conversation_events_hourly_rollup_workspace_bucket_idx
  ON analytics_conversation_events_hourly_rollup ("workspaceId", bucket);--> statement-breakpoint

CREATE TABLE analytics_message_events_hourly_rollup (
  bucket timestamptz NOT NULL,
  "workspaceId" bigint NOT NULL REFERENCES "Workspace"("id") ON DELETE CASCADE,
  "eventType" "analyticsMessageEventType" NOT NULL,
  channel text,
  "senderType" "analyticsContactSenderType",
  "adminId" bigint,
  count bigint NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX analytics_message_events_hourly_rollup_key
  ON analytics_message_events_hourly_rollup
  (bucket, "workspaceId", "eventType", channel, "senderType", "adminId")
  NULLS NOT DISTINCT;--> statement-breakpoint
CREATE INDEX analytics_message_events_hourly_rollup_workspace_bucket_idx
  ON analytics_message_events_hourly_rollup ("workspaceId", bucket);--> statement-breakpoint

CREATE VIEW analytics_contact_events_hourly AS
SELECT bucket, "workspaceId", "eventType", channel, "senderType", country, source, "adminId", count
FROM analytics_contact_events_hourly_rollup
UNION ALL
SELECT
  date_bin('1 hour', e."occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
  e."workspaceId", e."eventType", e.channel, e."senderType", e.country, e.source, e."adminId",
  COUNT(*)::bigint
FROM "AnalyticsContactEvent" e
WHERE e."occurredAt" >= COALESCE(
  (SELECT refreshed_until FROM analytics_hourly_rollup_state WHERE id = TRUE),
  '-infinity'::timestamptz
)
GROUP BY 1, 2, 3, 4, 5, 6, 7, 8;--> statement-breakpoint

CREATE VIEW analytics_bot_message_events_hourly AS
SELECT bucket, "workspaceId", "hasResponse", "responseType", "routeType", result, "aiProvider", count
FROM analytics_bot_message_events_hourly_rollup
UNION ALL
SELECT
  date_bin('1 hour', e."occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
  e."workspaceId", e."hasResponse", e."responseType", e."routeType", e.result, e."aiProvider",
  COUNT(*)::bigint
FROM "AnalyticsBotMessageEvent" e
WHERE e."occurredAt" >= COALESCE(
  (SELECT refreshed_until FROM analytics_hourly_rollup_state WHERE id = TRUE),
  '-infinity'::timestamptz
)
GROUP BY 1, 2, 3, 4, 5, 6, 7;--> statement-breakpoint

CREATE VIEW analytics_conversation_events_hourly AS
SELECT bucket, "workspaceId", "eventType", "toAssignee", count
FROM analytics_conversation_events_hourly_rollup
UNION ALL
SELECT
  date_bin('1 hour', e."occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
  e."workspaceId", e."eventType", e."toAssignee", COUNT(*)::bigint
FROM "AnalyticsConversationEvent" e
WHERE e."occurredAt" >= COALESCE(
  (SELECT refreshed_until FROM analytics_hourly_rollup_state WHERE id = TRUE),
  '-infinity'::timestamptz
)
GROUP BY 1, 2, 3, 4;--> statement-breakpoint

CREATE VIEW analytics_message_events_hourly AS
SELECT bucket, "workspaceId", "eventType", channel, "senderType", "adminId", count
FROM analytics_message_events_hourly_rollup
UNION ALL
SELECT
  date_bin('1 hour', e."occurredAt", TIMESTAMPTZ '2000-01-01 00:00:00+00'),
  e."workspaceId", e."eventType", e.channel, e."senderType", e."adminId", COUNT(*)::bigint
FROM "AnalyticsMessageEvent" e
WHERE e."occurredAt" >= COALESCE(
  (SELECT refreshed_until FROM analytics_hourly_rollup_state WHERE id = TRUE),
  '-infinity'::timestamptz
)
GROUP BY 1, 2, 3, 4, 5, 6;--> statement-breakpoint
