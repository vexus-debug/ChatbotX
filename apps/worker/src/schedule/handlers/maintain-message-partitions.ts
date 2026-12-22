import { maintainMessageAttachmentPartitions } from "@chatbotx.io/database/repositories"
import { logger } from "../../lib/logger"

/**
 * Keeps Message, Attachment and ConversionEvent UTC month partitions ahead of
 * writes, heals rows accumulated in DEFAULT, and enforces conversion history retention.
 */
export async function maintainMessagePartitions(): Promise<void> {
  try {
    const result = await maintainMessageAttachmentPartitions()
    logger.info(
      result,
      "[maintainMessagePartitions] monthly partitions maintained",
    )
  } catch (err) {
    logger.error({ err }, "[maintainMessagePartitions] failed")
    throw err
  }
}
