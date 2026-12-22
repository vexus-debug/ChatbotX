import { createId } from "@chatbotx.io/utils"
import type { TemporaryFilePurpose } from "@chatbotx.io/database/partials"
import { notFoundException, validationException } from "../errors"
import type {
  TemporaryFileDestination,
  TemporaryFileIntake,
  TemporaryFileScope,
} from "../temporary-file/destination"

export const FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_PURPOSE =
  "facebookMarketingMessageAudienceImport" satisfies TemporaryFilePurpose

export type FacebookMarketingMessageAudienceImportTarget = {
  workspaceId: string
}

export const FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY = {
  uploadAllowanceMs: 15 * 60_000,
  leaseMs: 15 * 60_000,
  recoveryDelayMs: 5 * 60_000,
  latePutGuardMs: 10 * 60_000,
  failureRetentionMs: 24 * 60 * 60_000,
  removedRetentionMs: 0,
} as const

const MAX_BYTES = 20 * 1024 * 1024
const MIME_BY_EXTENSION: Record<string, readonly string[]> = {
  ".csv": ["", "text/csv", "application/vnd.ms-excel", "application/csv", "text/x-csv"],
  ".txt": ["", "text/plain", "text/csv", "text/x-csv"],
  ".xlsx": ["", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
}
const CANONICAL_MIME_BY_EXTENSION: Record<string, string> = {
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

const scopeTarget = (scope: TemporaryFileScope): FacebookMarketingMessageAudienceImportTarget => ({
  workspaceId: scope.workspaceId,
})

export const createFacebookMarketingMessageAudienceImportIntake =
  (): TemporaryFileIntake<FacebookMarketingMessageAudienceImportTarget> => ({
    purpose: FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_PURPOSE,
    ownerScope: "workspace",
    maxBytes: MAX_BYTES,
    limits: { perInbox: 5, perWorkspace: 5 },
    policy: FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
    errors: {
      notFound: () => notFoundException("Audience upload not found"),
      tooManyFiles: () =>
        validationException("file", "Too many unfinished audience uploads"),
      fileTooLarge: (maxBytes) =>
        validationException("file", "Audience upload exceeds " + maxBytes + " bytes"),
      busy: () => validationException("file", "Audience upload is busy; try again"),
    },
    validate: (input) => {
      const dot = input.fileName.lastIndexOf(".")
      const extension = dot > 0 ? input.fileName.slice(dot).toLowerCase() : ""
      const allowedTypes = MIME_BY_EXTENSION[extension]
      if (!allowedTypes || !allowedTypes.includes((input.mimeType ?? "").toLowerCase())) {
        throw validationException(
          "file",
          "Only CSV, TXT and XLSX audience files are supported",
        )
      }
      return {
        destinationName: createId() + extension,
        mimeType: CANONICAL_MIME_BY_EXTENSION[extension]!,
      }
    },
    scopeKey: (target) => target.workspaceId,
    requireTarget: async (scope) => scopeTarget(scope),
    findTarget: async (scope) => scopeTarget(scope),
    findDeliveredIds: async () => [],
  })

/**
 * Audience imports are finalized synchronously by the authenticated builder
 * action because create/append outcomes cannot be replayed safely. This worker
 * destination is a fail-closed guard: no queue path may send customer rows a
 * second time.
 */
export const createFacebookMarketingMessageAudienceImportDestination =
  (): TemporaryFileDestination<FacebookMarketingMessageAudienceImportTarget> => ({
    ...createFacebookMarketingMessageAudienceImportIntake(),
    deliver: async () => {
      throw new Error("Audience imports must use the guarded finalize operation")
    },
    classifyFailure: () => "maybeApplied",
    refusalErrorCode: () => "notReady",
  })
