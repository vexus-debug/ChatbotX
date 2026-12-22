import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { z } from "zod"

export const whatsappWebQrStatuses = z.enum(["pending", "qr", "connected", "expired", "cancelled", "failed"])
export type WhatsappWebQrStatus = z.infer<typeof whatsappWebQrStatuses>
export const TERMINAL_WHATSAPP_WEB_QR_STATUSES: ReadonlySet<WhatsappWebQrStatus> =
  new Set(["connected", "expired", "cancelled", "failed"])

export const whatsappWebQrSessionSchema = z.object({
  id: z.string(), workspaceId: z.string(), userId: z.string(), accountId: z.string().nullable(),
  status: whatsappWebQrStatuses, qr: z.string().nullable(), qrExpiresAt: z.string().nullable(),
  inboxId: z.string().nullable(), integrationId: z.string().nullable(), error: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
})
export type WhatsappWebQrSession = z.infer<typeof whatsappWebQrSessionSchema>
const TTL_SECONDS = 10 * 60
const PENDING_TIMEOUT_MS = 60 * 1000
const sessionKey = (id: string) => `whatsapp-web:qr:${id}`
const cancelKey = (id: string) => `whatsapp-web:qr-cancel:${id}`
const currentKey = (workspaceId: string) => `whatsapp-web:qr-current:${workspaceId}`
const authKey = (id: string) => `whatsapp-web:qr-auth:${id}`

const read = async (id: string): Promise<WhatsappWebQrSession | null> => {
  const raw = await distributedStore.get<unknown>(sessionKey(id))
  const parsed = whatsappWebQrSessionSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export const whatsappWebQrSessionStore = {
  async create(input: { workspaceId: string; userId: string; accountId?: string | null }): Promise<WhatsappWebQrSession> {
    const now = new Date().toISOString()
    const session: WhatsappWebQrSession = {
      id: createId(), workspaceId: input.workspaceId, userId: input.userId,
      accountId: input.accountId ?? null, status: "pending", qr: null, qrExpiresAt: null,
      inboxId: null, integrationId: null, error: null, createdAt: now, updatedAt: now,
    }
    const previous = await distributedStore.get<string>(currentKey(input.workspaceId))
    if (previous) await this.requestCancel(previous)
    await distributedStore.put(sessionKey(session.id), session, TTL_SECONDS)
    await distributedStore.put(currentKey(input.workspaceId), session.id, TTL_SECONDS)
    return session
  },
  async get(input: { id: string; workspaceId: string }): Promise<WhatsappWebQrSession | null> {
    const session = await read(input.id)
    if (session?.workspaceId !== input.workspaceId) return null
    if (session.status === "pending" && Date.now() - Date.parse(session.createdAt) > PENDING_TIMEOUT_MS) {
      await this.requestCancel(session.id)
      return await this.update(session.id, { status: "failed", error: "qr_not_ready" })
    }
    return session
  },
  getById: read,
  async update(id: string, patch: Partial<Omit<WhatsappWebQrSession, "id" | "workspaceId" | "userId" | "createdAt">>): Promise<WhatsappWebQrSession | null> {
    const current = await read(id)
    if (!current) return null
    if (TERMINAL_WHATSAPP_WEB_QR_STATUSES.has(current.status) && patch.status !== "connected") return current
    const next = { ...current, ...patch, ...(patch.status && TERMINAL_WHATSAPP_WEB_QR_STATUSES.has(patch.status) ? { qr: null } : {}), updatedAt: new Date().toISOString() }
    await distributedStore.put(sessionKey(id), next, TTL_SECONDS)
    return next
  },
  requestCancel: async (id: string): Promise<void> => distributedStore.put(cancelKey(id), true, TTL_SECONDS),
  isCancelRequested: async (id: string): Promise<boolean> => distributedStore.exists(cancelKey(id)),
  saveEncryptedAuth: async (id: string, value: unknown): Promise<void> => distributedStore.put(authKey(id), value, TTL_SECONDS),
  getEncryptedAuth: async <T>(id: string): Promise<T | null> => distributedStore.get<T>(authKey(id)),
  deleteEncryptedAuth: async (id: string): Promise<void> => distributedStore.delete(authKey(id)),
}
