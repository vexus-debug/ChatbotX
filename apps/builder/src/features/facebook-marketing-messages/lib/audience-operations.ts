import "server-only"

import {
  createTemporaryFile,
  findOwnedTemporaryFile,
  messengerIntegrationService,
  temporaryFileService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  type AudienceUploadSource,
  facebookMarketingMessageAudienceService,
} from "@chatbotx.io/business/facebook-marketing-message-audience"
import { facebookMarketingMessageAudienceUploadService } from "@chatbotx.io/business/facebook-marketing-message-audience/upload"
import { temporaryFileRepository } from "@chatbotx.io/database/repositories"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { uploader } from "@chatbotx.io/filesystem"
import { getTranslations } from "next-intl/server"
import { z } from "zod"
import { toUploadOutcome, withAudienceErrors } from "./audience-errors"
import type { UploadOutcome } from "./audience-upload"
import { requireValidGrant } from "./grant"
import { requireTosAcceptedAdAccount } from "./tos-accepted-account"
import {
  AUDIENCE_DESCRIPTION_MAX,
  AUDIENCE_NAME_MAX,
} from "../schema/audience"
import {
  audienceError,
  createFacebookMarketingMessageAudienceImportIntake,
  FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
} from "@chatbotx.io/business/facebook-marketing-message-audience"

/**
 * The one implementation behind the builder's audience actions and the public
 * API (AGENTS.md invariant 23). The source is either an uploaded `File` (UI) or
 * already-parsed rows (API) — only the file-reading step differs; the service
 * applies the same limits and the same create path to both.
 */
export type AudienceSourceInput =
  | { file: File; table?: undefined }
  | { table: { headers: string[]; rows: string[][] }; file?: undefined }

async function toSource(
  input: AudienceSourceInput,
): Promise<AudienceUploadSource> {
  if (input.file) {
    return {
      fileName: input.file.name,
      buffer: Buffer.from(await input.file.arrayBuffer()),
    }
  }
  return input.table
}

export type CreateAudienceOperationInput = AudienceSourceInput & {
  adAccountId: string
  pageId: string
  name: string
  description?: string
}

/**
 * Everything checked before the Graph create. A rejection here means nothing
 * was created, so it is reported as `invalid` (the client keeps Upload
 * enabled) rather than thrown (which the client must treat as uncertain).
 */
async function runPreflight({
  workspace,
  input,
}: {
  workspace: WorkspaceModel
  input: Pick<CreateAudienceOperationInput, "adAccountId" | "pageId" | "name" | "description">
}) {
  try {
    const grant = await requireValidGrant(workspace)
    await requireTosAcceptedAdAccount(grant, input.adAccountId)
    const t = await getTranslations()

    const page = await messengerIntegrationService.findByPageId({
      workspaceId: workspace.id,
      pageId: input.pageId,
    })
    if (!page) {
      throw new ChatbotXException(
        t("facebookMarketingMessages.audiences.errors.pageNotConnected"),
      )
    }
    return { ok: true as const, grant }
  } catch (error) {
    if (error instanceof ChatbotXException) {
      return {
        ok: false as const,
        outcome: {
          status: "invalid" as const,
          message: error.message,
        },
      }
    }
    throw error
  }
}

/**
 * Server-side boundary (the client selects are conveniences): the ad account
 * must be visible to THIS grant with ToS accepted, and the Page must belong
 * to this workspace.
 */
export async function createAudience({
  workspace,
  input,
}: {
  workspace: WorkspaceModel
  input: CreateAudienceOperationInput
}): Promise<UploadOutcome> {
  const preflight = await runPreflight({ workspace, input })
  if (!preflight.ok) {
    return preflight.outcome
  }
  const { grant } = preflight

  const file = await toSource(input)
  return await toUploadOutcome(() =>
    facebookMarketingMessageAudienceUploadService.create({
      workspaceId: workspace.id,
      grant,
      adAccountId: input.adAccountId,
      pageId: input.pageId,
      name: input.name,
      description: input.description ? input.description : null,
      file,
    }),
  )
}

export async function uploadMoreAudience({
  workspace,
  input,
}: {
  workspace: WorkspaceModel
  input: AudienceSourceInput & { id: string }
}): Promise<UploadOutcome> {
  const grant = await requireValidGrant(workspace)
  const file = await toSource(input)
  return await toUploadOutcome(() =>
    facebookMarketingMessageAudienceUploadService.uploadMore({
      workspaceId: workspace.id,
      grant,
      id: input.id,
      file,
    }),
  )
}

/** Deletes on Meta first; the row goes only if Meta deleted it or it was already gone. */
export async function deleteAudience({
  workspace,
  id,
}: {
  workspace: WorkspaceModel
  id: string
}): Promise<void> {
  const grant = await requireValidGrant(workspace)
  await withAudienceErrors(() =>
    facebookMarketingMessageAudienceService.delete({
      workspaceId: workspace.id,
      grant,
      id,
    }),
  )
}

const audienceImportIntake = createFacebookMarketingMessageAudienceImportIntake()

const audienceImportMetadataSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("create"),
    adAccountId: z.string().min(1),
    pageId: z.string().min(1),
    name: z.string().min(1).max(AUDIENCE_NAME_MAX),
    description: z.string().max(AUDIENCE_DESCRIPTION_MAX).optional(),
  }),
  z.object({
    mode: z.literal("append"),
    id: z.string().min(1),
  }),
])

type AudienceImportMetadata = z.infer<typeof audienceImportMetadataSchema>

export type CreateAudienceUploadInput = AudienceImportMetadata & {
  fileName: string
  sizeBytes: number
  mimeType: string
}

/** Presigns a private, workspace-owned object. Only metadata crosses the Vercel request. */
export async function createAudienceUpload({
  workspace,
  input,
}: {
  workspace: WorkspaceModel
  input: CreateAudienceUploadInput
}) {
  const { fileName, sizeBytes, mimeType, ...metadata } = input
  if (metadata.mode === "create") {
    const preflight = await runPreflight({ workspace, input: metadata })
    if (!preflight.ok) throw new ChatbotXException(preflight.outcome.message)
  } else {
    await requireValidGrant(workspace)
    if (!(await facebookMarketingMessageAudienceService.find({
      id: metadata.id,
      workspaceId: workspace.id,
    }))) {
      throw audienceError("audienceNotFound")
    }
  }
  const created = await createTemporaryFile(
    audienceImportIntake,
    { workspaceId: workspace.id },
    { fileName, sizeBytes, mimeType, metadata },
    null,
  )
  return {
    uploadId: created.id,
    uploadUrl: created.uploadUrl,
    expiresAt: created.expiresAt,
    maxBytes: created.maxBytes,
  }
}

/** Claims and processes one staged object. Failed or uncertain Meta calls are never replayed. */
export async function completeAudienceUpload({
  workspace,
  uploadId,
}: {
  workspace: WorkspaceModel
  uploadId: string
}): Promise<UploadOutcome> {
  const row = await findOwnedTemporaryFile(
    audienceImportIntake,
    { workspaceId: workspace.id },
    uploadId,
  )
  if (row.status !== "awaitingUpload") {
    throw new ChatbotXException(
      "This audience upload has already been finalized.",
      "audienceUploadNotReady",
      409,
    )
  }
  const metadata = audienceImportMetadataSchema.parse(row.metadata)
  let head: Awaited<ReturnType<typeof uploader.headObject>>
  try {
    head = await uploader.headObject(row.storagePath)
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number }; name?: string })
      ?.$metadata?.httpStatusCode
    const missing =
      status === 404 || (error as { name?: string })?.name === "NotFound"
    if (missing) {
      await temporaryFileService.end(
        row,
        { status: "failed", errorCode: "objectMissing" },
        FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
      )
    }
    return {
      status: "invalid",
      message: "The staged file could not be verified. Upload it again and retry.",
    }
  }
  if (
    !head.ETag ||
    head.ContentLength !== Number(row.sizeBytes) ||
    (head.ContentLength ?? 0) > 20 * 1024 * 1024
  ) {
    await temporaryFileService.end(
      row,
      { status: "failed", errorCode: "sizeMismatch" },
      FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
    )
    return await toUploadOutcome(async () => {
      throw audienceError("audienceInvalidFile")
    })
  }

  const leaseExpiresAt = new Date(
    Date.now() + FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY.leaseMs,
  )
  const claimed = await temporaryFileRepository.transition({
    from: { id: row.id, status: row.status, revision: row.revision },
    patch: {
      status: "processing",
      revision: row.revision + 1,
      leaseExpiresAt,
      nextActionAt: leaseExpiresAt,
      storageETag: head.ETag,
      verifiedAt: new Date(),
    },
  })
  if (!claimed) {
    throw new ChatbotXException(
      "This audience upload is already being processed.",
      "audienceUploadNotReady",
      409,
    )
  }

  let file: { fileName: string; buffer: Buffer }
  try {
    const { stream } = await uploader.getObjectStream(row.storagePath, {
      ifMatch: head.ETag,
    })
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    const buffer = Buffer.concat(chunks)
    if (buffer.length !== Number(row.sizeBytes)) {
      throw new Error("Staged audience file size changed")
    }
    file = { fileName: row.originalFileName, buffer }
  } catch {
    await temporaryFileService.end(
      claimed,
      { status: "failed", errorCode: "fileChanged" },
      FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
    )
    return await toUploadOutcome(async () => {
      throw audienceError("audienceInvalidFile")
    })
  }

  let metaOperationStarted = false
  try {
    const outcome = await toUploadOutcome(async () => {
      if (metadata.mode === "create") {
        const preflight = await runPreflight({ workspace, input: metadata })
        if (!preflight.ok) {
          throw audienceError("audienceCreateRejected", {
            reason: preflight.outcome.message,
          })
        }
        metaOperationStarted = true
        return await facebookMarketingMessageAudienceUploadService.create({
          workspaceId: workspace.id,
          grant: preflight.grant,
          adAccountId: metadata.adAccountId,
          pageId: metadata.pageId,
          name: metadata.name,
          description: metadata.description || null,
          file,
        })
      }
      const grant = await requireValidGrant(workspace)
      metaOperationStarted = true
      return await facebookMarketingMessageAudienceUploadService.uploadMore({
        workspaceId: workspace.id,
        grant,
        id: metadata.id,
        file,
      })
    })

    if (outcome.status === "ok") {
      const completed = await temporaryFileService.complete(
        claimed,
        outcome.customAudienceId,
      )
      if (!completed) {
        throw new ChatbotXException(
          "The audience result could not be confirmed. Do not submit the same file again.",
          "audienceUploadUncertain",
          409,
        )
      }
      await temporaryFileService.markRemoved(
        completed,
        FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
      )
    } else if (outcome.status === "partial") {
      await temporaryFileService.end(
        claimed,
        { status: "outcomeUnknown" },
        FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
      )
    } else {
      await temporaryFileService.end(
        claimed,
        { status: "failed", errorCode: "contentRejected" },
        FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
      )
    }
    return outcome
  } catch (error) {
    await temporaryFileService.end(
      claimed,
      metaOperationStarted
        ? { status: "outcomeUnknown" }
        : { status: "failed", errorCode: "accessDenied" },
      FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
    )
    throw error
  }
}
