import type { EncryptedData } from "@chatbotx.io/encryption"
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns, timestampConfig } from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

/**
 * WhatsApp Web (Baileys) account connected by QR scan. `auth` contains the
 * encrypted Baileys credentials and Signal keys; it is never stored in clear.
 * The official Meta Cloud API remains in IntegrationWhatsapp.
 */
export const integrationWhatsappWebModel = pgTable(
  "IntegrationWhatsappWeb",
  {
    ...sharedColumns,
    auth: jsonb().$type<EncryptedData>().notNull(),
    /** Provider account JID, populated only after a successful QR login. */
    accountJid: text().notNull(),
    name: text().notNull(),
    profilePictureUrl: text(),
    lastError: text(),
    lastConnectedAt: timestamp(timestampConfig),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade", onUpdate: "cascade" }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, { onDelete: "cascade", onUpdate: "cascade" }),
  },
  (table) => [
    index("IntegrationWhatsappWeb_workspaceId_idx").on(table.workspaceId),
    uniqueIndex("IntegrationWhatsappWeb_inboxId_key").on(table.inboxId),
    uniqueIndex("IntegrationWhatsappWeb_accountJid_key").on(table.accountJid),
  ],
)
