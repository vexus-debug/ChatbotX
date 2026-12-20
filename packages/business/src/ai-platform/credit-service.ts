import { db } from "@chatbotx.io/database/client"
import {
  type AiCredits,
  userQuotaRepository,
} from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import { userQuotaService } from "../user-quota/service"
import { providerModelKey } from "./catalog"
import {
  costPicoToMicroUsd,
  costPicoUsd,
  milliCreditsToString,
  normalizePlatformUsage,
  type PlatformAiTokenUsage,
  toMilliCredits,
} from "./pricing"
import { normalizeAIModelId } from "./provider-model-id"
import { referenceCost } from "./reference-cost"
import { AiPlatformError, type PlatformAiBilling } from "./types"
import { aiPlatformUsageService } from "./usage-service"

export type { AiCredits } from "@chatbotx.io/database/repositories"

/** What one charged call came to. */
export type AiPlatformChargeResult = {
  /** Credits added to `aiCreditUsed` (0 when free), in milli-credits. */
  milliCredits: bigint
  /** Provider cost price, whole micro-USD (rounded up). */
  costMicroUsd: bigint
  /** A token count the pricing needed was missing and counted as 0. */
  usageMissing: boolean
}

/**
 * AI credit balances and the runtime charge. `aiCreditLimit` is written only
 * by enterprise `publishEntitlements` (top-ups, grants); OSS only adds to
 * `aiCreditUsed` (in `charge`). There is no `adjust`.
 */
class AiPlatformCreditService {
  /**
   * `{limit, used, remaining}` as exact numeric strings, straight from the
   * database (`remaining` computed in SQL, may be slightly negative).
   * `undefined` when the owner has no `UserQuota` row.
   */
  getCredits(ownerId: string): Promise<AiCredits | undefined> {
    return userQuotaRepository.getAiCredits(ownerId)
  }

  /**
   * Refuses to start a run when the owner has no AI credits left
   * (`aiCreditLimit - aiCreditUsed <= 0`, or no `UserQuota` row at all):
   * `AiPlatformError("creditsExhausted")`, before any provider call. A free
   * grant (the owner holds the key) is never refused. Called once per run;
   * the run may then go slightly negative (no reservation).
   */
  async assertCanStart(
    billing: Pick<PlatformAiBilling, "ownerId" | "free">,
  ): Promise<void> {
    if (billing.free) {
      return
    }
    const credits = await this.getCredits(billing.ownerId)
    if (!(credits && Number(credits.remaining) > 0)) {
      throw new AiPlatformError("creditsExhausted")
    }
  }

  /**
   * Charges one successful provider call, one path for every case: cost price
   * from the model's pricing and the reported usage, credits = cost with the
   * tenant's markup, written with the Daily rollup in one transaction.
   * An uncertain commit requires reconciliation, never a blind retry.
   */
  async charge(
    billing: PlatformAiBilling,
    call: { model: string; usage: PlatformAiTokenUsage | undefined },
  ): Promise<AiPlatformChargeResult> {
    const context = {
      callId: crypto.randomUUID(),
      action: "aiPlatform.charge",
      workspaceId: billing.workspaceId,
      ownerId: billing.ownerId,
      tenantId: billing.tenantId,
      provider: billing.provider,
      model: call.model,
      free: billing.free,
    }
    const pricing = billing.models.find(
      ({ model }) => model === call.model,
    )?.pricing
    if (!pricing) {
      // The factory only runs enabled models, so this is a model disabled
      // between resolving the grant and the call: nothing to price it with.
      logger.error(
        { ...context, reconciliationRequired: true },
        "AI Platform charge: model has no price",
      )
      return { milliCredits: 0n, costMicroUsd: 0n, usageMissing: true }
    }

    const { usage, invalidFields } = normalizePlatformUsage(call.usage)
    const { costPico, divisor, usageMissing } = costPicoUsd(pricing, usage)
    if (usageMissing || invalidFields.length) {
      logger.warn(
        {
          ...context,
          usage,
          invalidFields,
          unit: pricing.type,
          reconciliationRequired: true,
        },
        "AI Platform charge: usageMissing, missing measurements require reconciliation",
      )
    }
    const milliCredits = billing.free
      ? 0n
      : toMilliCredits(costPico, billing.markupBps, divisor)
    const costMicroUsd = costPicoToMicroUsd(costPico, divisor)
    const credits = milliCreditsToString(milliCredits)

    let stage = "rangeCheck"
    let balance: AiCredits | undefined
    try {
      if (
        costMicroUsd > BigInt(Number.MAX_SAFE_INTEGER) ||
        milliCredits >= 10n ** 20n
      ) {
        throw new RangeError("AI usage exceeds accounting range")
      }
      stage = "transaction"
      balance = await db.transaction(async (tx) => {
        stage = "debit"
        const updated =
          milliCredits > 0n
            ? await userQuotaRepository.incrementAiCreditUsed(
                billing.ownerId,
                credits,
                tx,
              )
            : undefined
        if (milliCredits > 0n && !updated) {
          throw new Error("AI quota disappeared before debit")
        }
        stage = "daily"
        await aiPlatformUsageService.record(
          {
            billing,
            model: call.model,
            inputTokens: usage.inputTokens ?? 0,
            outputTokens: usage.outputTokens ?? 0,
            audioDurationMs: usage.audioDurationMs ?? 0,
            costMicroUsd: Number(costMicroUsd),
            creditsCharged: credits,
          },
          tx,
        )
        stage = "commit"
        return updated
      })
    } catch (error) {
      logger.error(
        {
          ...context,
          usage,
          stage,
          commitUncertain: stage === "commit",
          expectedCredits: credits,
          costMicroUsd: costMicroUsd.toString(),
          reconciliationRequired: true,
        },
        "AI Platform could not confirm aiCreditUsed and daily usage commit",
      )
      throw error
    }
    if (balance) {
      if (Number(balance.remaining) < 0) {
        logger.warn(
          { ...context, remaining: balance.remaining, credits },
          "AI Platform negative credit balance",
        )
      }
      try {
        await userQuotaService.invalidate(billing.ownerId)
      } catch {
        logger.warn(
          context,
          "AI Platform charge committed but quota invalidation failed",
        )
      }
    }

    const providerModel = normalizeAIModelId(
      billing.provider,
      providerModelKey(billing.modelEntries, call.model),
    )
    const estimate =
      pricing.type === "token"
        ? referenceCost(billing.provider, providerModel, usage, new Date())
        : undefined
    logger.info(
      {
        ...context,
        providerModel,
        referencePicoUsd: estimate?.toString(),
        referenceIncomplete: pricing.type === "token" && estimate === undefined,
        usageMissing,
        audioDurationMs: usage.audioDurationMs,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        credits,
        costMicroUsd: costMicroUsd.toString(),
      },
      "AI Platform charge",
    )
    return { milliCredits, costMicroUsd, usageMissing }
  }
}

export const aiPlatformCreditService = new AiPlatformCreditService()
