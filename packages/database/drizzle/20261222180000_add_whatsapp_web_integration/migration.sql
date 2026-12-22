CREATE TABLE "IntegrationWhatsappWeb" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"auth" jsonb NOT NULL,
	"accountJid" text NOT NULL,
	"name" text NOT NULL,
	"profilePictureUrl" text,
	"lastError" text,
	"lastConnectedAt" timestamp(6) with time zone,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "IntegrationWhatsappWeb_workspaceId_idx" ON "IntegrationWhatsappWeb" USING btree ("workspaceId" ASC NULLS LAST);
--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationWhatsappWeb_inboxId_key" ON "IntegrationWhatsappWeb" USING btree ("inboxId" ASC NULLS LAST);
--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationWhatsappWeb_accountJid_key" ON "IntegrationWhatsappWeb" USING btree ("accountJid" ASC NULLS LAST);
--> statement-breakpoint
ALTER TABLE "IntegrationWhatsappWeb" ADD CONSTRAINT "IntegrationWhatsappWeb_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
ALTER TABLE "IntegrationWhatsappWeb" ADD CONSTRAINT "IntegrationWhatsappWeb_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
