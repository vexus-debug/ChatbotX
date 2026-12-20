import { conversationEmbeddingService } from "@chatbotx.io/business"
import {
  AIJobAction,
  type AIJobProcessConversationSourceEmbedding,
  aiAgentQueue,
} from "@chatbotx.io/worker-config"
import { embed } from "ai"
import { logger } from "../../lib/logger"
import { CLAIM_RETRY_MS, withEmbeddingClaim } from "../lib/embedding-claim"
import { resolveEmbeddingModel } from "../lib/embedding-model"

export function processConversationSourceEmbedding(
  data: AIJobProcessConversationSourceEmbedding["data"],
) {
  const id = data.conversationEmbeddingId
  return withEmbeddingClaim(
    `conversation-embedding:claim:${id}`,
    id,
    (signal) => embedChunk(id, signal),
    async () => {
      const retry = data.claimRetry ?? 0
      if (retry >= 2) {
        logger.warn(
          { embeddingId: id },
          "Conversation embedding claim busy, recovery deferred until next read",
        )
        return
      }
      await aiAgentQueue.add(
        AIJobAction.processConversationSourceEmbedding,
        {
          type: AIJobAction.processConversationSourceEmbedding,
          data: { ...data, claimRetry: retry + 1 },
        },
        {
          delay: CLAIM_RETRY_MS,
          jobId: `conversation-retry-${id}-${retry}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
    },
  )
}

async function embedChunk(id: string, signal: AbortSignal) {
  const row = await conversationEmbeddingService.findPending(id)
  if (!row) {
    return
  }
  const { content, ...scope } = row
  if (!scope.modelKey) {
    await conversationEmbeddingService.finish(scope, {
      errorMessage: "embeddingReindexRequired",
    })
    return
  }
  let vector: number[]
  try {
    const resolved = await resolveEmbeddingModel(scope.workspaceId)
    if (signal.aborted) {
      return
    }
    if (resolved.modelKey !== scope.modelKey) {
      throw new Error("Embedding model changed")
    }
    const result = await embed({
      model: resolved.model,
      value: content,
      abortSignal: signal,
      maxRetries: 0,
      providerOptions: { google: { outputDimensionality: 1536 } },
    })
    vector = result.embedding as number[]
  } catch {
    if (signal.aborted) {
      return
    }
    logger.error(
      { embeddingId: id, sourceId: scope.sourceId },
      "Failed to embed conversation chunk",
    )
    await conversationEmbeddingService.finish(scope, {
      errorMessage: "Failed to embed conversation chunk",
    })
    return
  }
  if (!signal.aborted) {
    await conversationEmbeddingService.finish(scope, { embedding: vector })
  }
}
