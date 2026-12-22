import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { cancelWhatsappWebQrLogin, getWhatsappWebQrLogin, getWhatsappWebRuntimeSettings, listWhatsappWebAccounts, startWhatsappWebQrLogin, updateWhatsappWebRuntimeSettings } from "../lib/manage-whatsapp-web"
import { whatsappWebQrLoginIdRequest, whatsappWebStartQrLoginRequest } from "../schema/request"
import { whatsappWebAccountResource, whatsappWebQrLoginResource } from "../schema/resource"

const workspaceRequest = z.object({ workspaceId: zodBigintAsString() })
const runtimeSettings = z.object({ paused: z.boolean(), startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), endTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), timezone: z.string().min(1).max(100) })

export const whatsappWebAPI = {
  runtimeSettings: authorizedAPI.route({ method: "GET", path: "/workspaces/{workspaceId}/whatsapp-web/runtime-settings", summary: "Get WhatsApp Web operating controls", tags: ["WhatsApp Web"] })
    .input(workspaceRequest).use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(runtimeSettings)
    .handler(async ({ input }) => { await assertWorkspaceSuperAdmin(input.workspaceId); return await getWhatsappWebRuntimeSettings({ workspaceId: input.workspaceId }) }),
  updateRuntimeSettings: authorizedAPI.route({ method: "PUT", path: "/workspaces/{workspaceId}/whatsapp-web/runtime-settings", summary: "Pause or configure WhatsApp Web operating hours", tags: ["WhatsApp Web"] })
    .input(workspaceRequest.merge(runtimeSettings))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(runtimeSettings)
    .handler(async ({ input }) => { await assertWorkspaceSuperAdmin(input.workspaceId); const { workspaceId, ...settings } = input; return await updateWhatsappWebRuntimeSettings({ workspaceId, settings }) }),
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
