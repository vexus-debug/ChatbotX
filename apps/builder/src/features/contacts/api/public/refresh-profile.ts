import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { possibleErrorsOnMutatingResource } from "@/lib/orpc/orpc-error-helper"
import { publicContactIdentifier } from "@/lib/public-api/contact-identifier"
import {
  callerCanViewEmailAndPhone,
  contactIdFor,
} from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { refreshContactProfile } from "../../lib/refresh-contact-profile"
import { refreshContactProfilePublicResponse } from "../../schema/public/refresh-profile"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("contacts")

export const contactsRefreshProfilePublicRouter = {
  refreshProfile: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts/{identifier}/refresh-profile",
      summary: "Refresh contact profile from channel",
      description:
        'Re-reads the contact\'s profile from its channel, for a channel that supports it, and returns the contact. The avatar is updated (one uploaded by hand is kept). The name is filled when empty, or corrected to the channel\'s full name while nobody has changed it; a different name is kept, so to change it update the contact with `fullName`. Gender, language and timezone are filled only when empty. By default the contact\'s most recently active channel is used; pass `contactInboxId` to choose one. Returns `{status:"updated",contact}` when the lookup succeeded: the contact as it is stored now, which does not mean a value changed. Returns `{status:"skipped",reason}` rather than an error when this channel cannot look a profile up (`channelNotCapable`), a lookup was made a moment ago (`coolingDown`: repeated calls wait a few minutes), or the contact was deleted or is no longer accessible (`profileComplete`).',
      tags: ["Contacts"],
    })
    .input(
      z.object({
        identifier: publicContactIdentifier,
        contactInboxId: zodBigintAsString()
          .optional()
          .describe(
            "Id (numeric string) of the contact's channel inbox connection to refresh from, as listed on the contact. Omit to use the contact's most recently active channel that supports it.",
          ),
      }),
    )
    .output(refreshContactProfilePublicResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const contactId = await contactIdFor(context, input.identifier)
      return await refreshContactProfile({
        workspaceId,
        contactId,
        contactInboxId: input.contactInboxId,
        mode: "explicit",
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
      })
    }),
}
