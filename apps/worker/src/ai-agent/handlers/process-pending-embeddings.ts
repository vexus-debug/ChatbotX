import { isInvalidApiKeyError } from "@chatbotx.io/ai"
import type { ResolvedEmbeddingModel } from "@chatbotx.io/ai/server"
import { aiFileService } from "@chatbotx.io/business"
import { logProviderError } from "@chatbotx.io/business/error-log"
import {
  AIJobAction,
  type AIJobProcessPendingEmbedding,
  aiAgentQueue,
} from "@chatbotx.io/worker-config"
import { embed } from "ai"
import { resolveEmbeddingModel } from "../../ai-agent/lib/embedding-model"
import { aiErrorLogProvider } from "../../integration/handlers/shared/ai-error-log-provider"
import { logger } from "../../lib/logger"
import { CLAIM_RETRY_MS, withEmbeddingClaim } from "../lib/embedding-claim"

export function processPendingEmbedding(
  data: AIJobProcessPendingEmbedding["data"],
) {
  const id = data.aiEmbeddingId
  return withEmbeddingClaim(
    `ai-file-embedding:claim:${id}`,
    id,
    (signal) => embedChunk(data, signal),
    async () => {
      const retry = data.claimRetry ?? 0
      if (retry >= 2) {
        logger.warn(
          { embeddingId: id },
          "Embedding claim still busy, recovery deferred until next search",
        )
        return
      }
      await aiAgentQueue.add(
        AIJobAction.processPendingEmbedding,
        {
          type: AIJobAction.processPendingEmbedding,
          data: { ...data, claimRetry: retry + 1 },
        },
        {
          delay: CLAIM_RETRY_MS,
          jobId: `file-retry-${id}-${data.runId ?? "legacy"}-${retry}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
    },
  )
}

async function embedChunk(
  data: AIJobProcessPendingEmbedding["data"],
  signal: AbortSignal,
) {
  const aiEmbedding = await aiFileService.findEmbedding(data.aiEmbeddingId)
  if (
    !(aiEmbedding && ["pending", "processing"].includes(aiEmbedding.status))
  ) {
    return
  }
  const file = await aiFileService.findBy({
    where: { id: aiEmbedding.aiFileId, workspaceId: aiEmbedding.workspaceId },
  })
  if (
    !file ||
    file.processingRun?.id !== data.runId ||
    (data.modelKey && data.modelKey !== file.embeddingModelKey)
  ) {
    return
  }
  const scope = {
    embeddingId: aiEmbedding.id,
    workspaceId: aiEmbedding.workspaceId,
    runId: data.runId,
    modelKey: file.embeddingModelKey ?? undefined,
  }
  if (!file.embeddingModelKey) {
    logger.warn(
      { embeddingId: aiEmbedding.id },
      "Unknown embedding model, manual reindex required",
    )
    await aiFileService.markEmbeddingFailed(scope)
    return
  }
  let resolved: ResolvedEmbeddingModel | undefined
  try {
    resolved = await resolveEmbeddingModel(aiEmbedding.workspaceId)
    if (signal.aborted) {
      return
    }
    if (resolved.modelKey !== file.embeddingModelKey) {
      await aiFileService.markEmbeddingFailed(scope)
      return
    }
    const { embedding } = await embed({
      model: resolved.model,
      value: aiEmbedding.content,
      abortSignal: signal,
      maxRetries: 0,
      providerOptions: { google: { outputDimensionality: 1536 } },
    })
    if (signal.aborted) {
      return
    }
    await aiFileService.saveChunkEmbedding({
      ...scope,
      embedding: embedding as number[],
      modelKey: resolved.modelKey,
    })
  } catch (error) {
    if (signal.aborted) {
      return
    }
    if (resolved?.source === "own" && isInvalidApiKeyError(error)) {
      await logProviderError({
        provider: aiErrorLogProvider(resolved.provider),
        workspaceId: aiEmbedding.workspaceId,
        error,
      })
    }
    logger.error(
      { embeddingId: aiEmbedding.id, source: resolved?.source },
      "Failed to embed AI file chunk",
    )
    await aiFileService.markEmbeddingFailed(scope)
  }
}
