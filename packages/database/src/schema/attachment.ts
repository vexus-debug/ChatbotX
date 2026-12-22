import { createId } from "@chatbotx.io/utils"
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import type { FileType } from "../partials"
import { fileTypes } from "../partials"
import { bigintAsString, timestampConfig } from "../partials/shared"

export const fileType = pgEnum(
  "fileType",
  fileTypes.options as [string, ...string[]],
)

export const attachmentModel = pgTable(
  "Attachment",
  {
    id: bigintAsString()
      .notNull()
      .$defaultFn(() => createId()),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp(timestampConfig).defaultNow().notNull(),
    // Attachment is range-partitioned by createdAt. Its cleanup follows the
    // MessageCleanup lifecycle; messageCreatedAt is retained as the second
    // component of the parent Message key and for efficient parent lookups.
    workspaceId: bigintAsString().notNull(),
    conversationId: bigintAsString().notNull(),
    messageId: bigintAsString().notNull(),
    // Exact createdAt component of the composite Message key. The repository
    // carries it through attachment writes and lookups to avoid ambiguous IDs.
    messageCreatedAt: timestamp(timestampConfig).notNull(),
    fileType: fileType().$type<FileType>().notNull(),
    sourceId: text(),
    mimeType: text().notNull(),
    width: integer(),
    height: integer(),
    size: integer().default(0).notNull(),
    thumbnailPath: text(),
    originPath: text().notNull(),
    name: text(),
    // true: the sender attached the image as a file (scan, invoice) — never
    // re-encode. null/false: a photo. Legacy rows are null and are treated as
    // photos. Nullable with no default so the column is safe to add on a
    // compressed hypertable; mirrored in sharding/scripts/init-message-shard.sql.
    keepOriginal: boolean(),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.createdAt] }),
    index("Attachment_message_idx").using(
      "btree",
      table.messageId.asc().nullsLast(),
      table.messageCreatedAt.desc().nullsLast(),
    ),
    index("Attachment_workspaceId_createdAt_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.createdAt.desc().nullsLast(),
    ),
    index("Attachment_conversationId_idx").using(
      "btree",
      table.conversationId.asc().nullsLast(),
      table.createdAt.desc().nullsLast(),
    ),
  ],
)
