"use server"

import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import { completeAudienceUpload } from "../lib/audience-operations"
import { completeAudienceUploadSchema } from "../schema/audience"

export const completeAudienceUploadAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(completeAudienceUploadSchema)
  .action(
    async ({
      ctx,
      parsedInput,
    }: {
      ctx: { workspace: WorkspaceModel }
      parsedInput: { uploadId: string }
    }) =>
      await completeAudienceUpload({
        workspace: ctx.workspace,
        uploadId: parsedInput.uploadId,
      }),
  )
