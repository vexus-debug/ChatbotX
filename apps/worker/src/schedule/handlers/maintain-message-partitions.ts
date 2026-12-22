import { maintainMessageAttachmentPartitions } from "@chatbotx.io/database/repositories"
import { logger } from "../../lib/logger"

/**
 * Keeps Message and Attachment UTC month partitions ahead of writes and moves
 * any rows that accumulated in DEFAULT into their corresponding partitions.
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
