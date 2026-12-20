import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { logger } from "../../lib/logger"

const TTL_SECONDS = 120
export const CLAIM_RETRY_MS = (TTL_SECONDS + 5) * 1000
export async function withEmbeddingClaim(
  key: string,
  embeddingId: string,
  run: (signal: AbortSignal) => Promise<void>,
  busy: () => Promise<void>,
) {
  const owner = createId()
  if (!(await distributedStore.claimKey(key, owner, TTL_SECONDS))) {
    return busy()
  }
  const controller = new AbortController()
  const heartbeat = setInterval(
    () => {
      distributedStore
        .renewKeyIfOwner(key, owner, TTL_SECONDS)
        .then((renewed) => {
          if (!renewed) {
            controller.abort()
          }
        })
        .catch(() => controller.abort())
    },
    (TTL_SECONDS * 1000) / 3,
  )
  try {
    await run(
      AbortSignal.any([controller.signal, AbortSignal.timeout(100_000)]),
    )
  } finally {
    clearInterval(heartbeat)
    await distributedStore.releaseKeyIfOwner(key, owner).catch(() => {
      logger.warn({ embeddingId }, "Could not release embedding claim")
    })
  }
}
