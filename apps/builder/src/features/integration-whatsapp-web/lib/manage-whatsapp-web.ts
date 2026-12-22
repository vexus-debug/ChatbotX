import {
  integrationWhatsappWebService,
  whatsappWebQrSessionStore,
  workspaceService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import { enqueueWhatsappWebQrLogin } from "@chatbotx.io/worker-config"
import { resolveConnectOwnerId } from "@/features/channel-connect/lib/resolve-connect-owner"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import type { WhatsappWebAccountResource, WhatsappWebQrLoginResource } from "../schema/resource"

type UserRef = Pick<UserModel, "id" | "email">

const toQrResource = (session: NonNullable<Awaited<ReturnType<typeof whatsappWebQrSessionStore.get>>): WhatsappWebQrLoginResource => ({
  id: session.id,
  status: session.status,
  qr: session.status === "qr" ? session.qr : null,
  qrExpiresAt: session.qrExpiresAt,
  inboxId: session.inboxId,
  integrationId: session.integrationId,
  error: session.error,
})

export async function listWhatsappWebAccounts(input: { workspaceId: string }): Promise<WhatsappWebAccountResource[]> {
  return await integrationWhatsappWebService.listByWorkspace(input)
}

export async function startWhatsappWebQrLogin(input: {
  workspaceId: string
  user: UserRef | null
  accountId?: string
}): Promise<WhatsappWebQrLoginResource> {
  const workspace = await workspaceService.findOrFail({ where: { id: input.workspaceId } })
  const actorUserId = input.user?.id ?? workspace.ownerId
  if (input.user) {
    await resolveConnectOwnerId({ workspaceId: input.workspaceId, user: input.user })
  }
  await assertChannelCreatable(input.workspaceId, "whatsappWeb")
  if (input.accountId) {
    await integrationWhatsappWebService.get({ id: input.accountId, workspaceId: input.workspaceId })
  }
  const session = await whatsappWebQrSessionStore.create({
    workspaceId: input.workspaceId,
    userId: actorUserId,
    accountId: input.accountId ?? null,
  })
  try {
    await enqueueWhatsappWebQrLogin({ sessionId: session.id, workspaceId: input.workspaceId })
  } catch (error) {
    await whatsappWebQrSessionStore.update(session.id, { status: "failed", error: "worker_unavailable" })
    throw error
  }
  return toQrResource(session)
}

export async function getWhatsappWebQrLogin(input: { workspaceId: string; id: string }): Promise<WhatsappWebQrLoginResource> {
  const session = await whatsappWebQrSessionStore.get(input)
  if (!session) throw new ChatbotXException("QR login not found or expired", "notFound", 404)
  return toQrResource(session)
}

export async function cancelWhatsappWebQrLogin(input: { workspaceId: string; id: string }): Promise<WhatsappWebQrLoginResource> {
  const session = await whatsappWebQrSessionStore.get(input)
  if (!session) throw new ChatbotXException("QR login not found or expired", "notFound", 404)
  if (session.status !== "connected" && session.status !== "expired" && session.status !== "failed") {
    await whatsappWebQrSessionStore.requestCancel(session.id)
    const updated = await whatsappWebQrSessionStore.update(session.id, { status: "cancelled", qr: null })
    return toQrResource(updated ?? session)
  }
  return toQrResource(session)
}

export async function getWhatsappWebRuntimeSettings(input: { workspaceId: string }) {
  return await integrationWhatsappWebService.getRuntimeSettings(input)
}

export async function updateWhatsappWebRuntimeSettings(input: { workspaceId: string; settings: { paused: boolean; startTime: string; endTime: string; timezone: string } }) {
  return await integrationWhatsappWebService.updateRuntimeSettings(input)
}
