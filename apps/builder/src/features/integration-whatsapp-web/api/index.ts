import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { cancelWhatsappWebQrLogin, getWhatsappWebQrLogin, listWhatsappWebAccounts, startWhatsappWebQrLogin } from "../lib/manage-whatsapp-web"
import { whatsappWebQrLoginIdRequest, whatsappWebStartQrLoginRequest } from "../schema/request"
import { whatsappWebAccountResource, whatsappWebQrLoginResource } from "../schema/resource"

const workspaceRequest = z.object({ workspaceId: zodBigintAsString() })

export const whatsappWebAPI = {
  list: authorizedAPI.route({ method: "GET", path: "/workspaces/{workspaceId}/whatsapp-web", summary: "List WhatsApp Web accounts", tags: ["WhatsApp Web"] })
    .input(workspaceRequest).use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(whatsappWebAccountResource) }))
    .handler(async ({ input }) => ({ data: await listWhatsappWebAccounts({ workspaceId: input.workspaceId }) })),
  startQrLogin: authorizedAPI.route({ method: "POST", path: "/workspaces/{workspaceId}/whatsapp-web/qr-logins", summary: "Start WhatsApp Web QR login", tags: ["WhatsApp Web"] })
    .input(workspaceRequest.merge(whatsappWebStartQrLoginRequest)).use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(whatsappWebQrLoginResource)
    .handler(async ({ input, context }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await startWhatsappWebQrLogin({ workspaceId: input.workspaceId, user: context.user, accountId: input.accountId })
    }),
  getQrLogin: authorizedAPI.route({ method: "GET", path: "/workspaces/{workspaceId}/whatsapp-web/qr-logins/{id}", summary: "Get WhatsApp Web QR login status", tags: ["WhatsApp Web"] })
    .input(workspaceRequest.merge(whatsappWebQrLoginIdRequest)).use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(whatsappWebQrLoginResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await getWhatsappWebQrLogin({ workspaceId: input.workspaceId, id: input.id })
    }),
  cancelQrLogin: authorizedAPI.route({ method: "POST", path: "/workspaces/{workspaceId}/whatsapp-web/qr-logins/{id}/cancel", summary: "Cancel WhatsApp Web QR login", tags: ["WhatsApp Web"] })
    .input(workspaceRequest.merge(whatsappWebQrLoginIdRequest)).use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(whatsappWebQrLoginResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await cancelWhatsappWebQrLogin({ workspaceId: input.workspaceId, id: input.id })
    }),
}
