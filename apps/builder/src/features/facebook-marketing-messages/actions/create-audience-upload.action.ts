"use server"

import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import {
  createAudienceUpload,
  type CreateAudienceUploadInput,
} from "../lib/audience-operations"
import { withAudienceErrors } from "../lib/audience-errors"
import { createAudienceUploadSchema } from "../schema/audience"

export const createAudienceUploadAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(createAudienceUploadSchema)
  .action(
    async ({
      ctx,
      parsedInput,
    }: {
      ctx: { workspace: WorkspaceModel }
      parsedInput: CreateAudienceUploadInput
    }) =>
      await withAudienceErrors(() =>
        createAudienceUpload({ workspace: ctx.workspace, input: parsedInput }),
      ),
  )
