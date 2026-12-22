import { refreshHourlyAnalyticsRollups as refresh } from "@chatbotx.io/analytics"
import { logger } from "../../lib/logger"

/** Rebuilds the native PostgreSQL hourly analytics rollups and advances the raw-tail watermark atomically. */
export async function refreshHourlyAnalyticsRollups(): Promise<void> {
  try {
    await refresh()
    logger.info("[refreshHourlyAnalyticsRollups] hourly analytics rollups refreshed")
  } catch (err) {
    logger.error({ err }, "[refreshHourlyAnalyticsRollups] failed")
    throw err
  }
}
