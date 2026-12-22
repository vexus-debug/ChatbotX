import { and, db, eq, inArray, isUniqueViolationError } from "@chatbotx.io/database/client"
import { distributedStore } from "@chatbotx.io/redis"
import { ACTIVE_CONNECTION_STATUSES, integrationTypes } from "@chatbotx.io/database/partials"
import { connectionModel, inboxModel, integrationWhatsappWebModel } from "@chatbotx.io/database/schema"
import type { IntegrationWhatsappWebModel } from "@chatbotx.io/database/types"
import type { EncryptedData } from "@chatbotx.io/encryption"
import { z } from "zod"
import { BaseService } from "../base.service"
import { withQuotaCompensation, type ConnectionQuotaConsumption } from "../connection"
import { connectionStateService } from "../connection/state-service"
import { channelDuplicatedException, notFoundException } from "../errors"
import { inboxService } from "../inbox/service"

const RUNTIME_SETTINGS_TTL_SECONDS = 60 * 60 * 24 * 365 * 10
const runtimeSettingsKey = (workspaceId: string) => `whatsapp-web:runtime:${workspaceId}`
export type WhatsappWebRuntimeSettings = { paused: boolean; startTime: string; endTime: string; timezone: string }
const DEFAULT_RUNTIME_SETTINGS: WhatsappWebRuntimeSettings = { paused: false, startTime: "00:00", endTime: "23:59", timezone: "UTC" }
const runtimeSettingsSchema = z.object({ paused: z.boolean(), startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), endTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), timezone: z.string().min(1).max(100) })
const ACCOUNT_JID_UNIQUE_CONSTRAINT = "IntegrationWhatsappWeb_accountJid_key"
const byIdInWorkspace = (input: { id: string; workspaceId: string }) =>
  and(eq(integrationWhatsappWebModel.id, input.id), eq(integrationWhatsappWebModel.workspaceId, input.workspaceId))

export type WhatsappWebProfile = { displayName: string; profilePictureUrl?: string | null }
export type WhatsappWebAccount = Pick<IntegrationWhatsappWebModel,
  "id" | "workspaceId" | "inboxId" | "accountJid" | "name" | "profilePictureUrl" | "lastError" | "lastConnectedAt" | "createdAt"
> & { status: string }

/** Workspace-scoped business boundary for QR-connected WhatsApp Web accounts. The auth store owns encryption and uses `whatsappWeb:${integrationId}` as AAD. */
class IntegrationWhatsappWebService extends BaseService {
  async getRuntimeSettings(input: { workspaceId: string }): Promise<WhatsappWebRuntimeSettings> {
    const stored = await distributedStore.get<unknown>(runtimeSettingsKey(input.workspaceId))
    const parsed = runtimeSettingsSchema.safeParse(stored)
    return parsed.success ? parsed.data : DEFAULT_RUNTIME_SETTINGS
  }

  async updateRuntimeSettings(input: { workspaceId: string; settings: WhatsappWebRuntimeSettings }): Promise<WhatsappWebRuntimeSettings> {
    const settings = runtimeSettingsSchema.parse(input.settings)
    try { new Intl.DateTimeFormat("en", { timeZone: settings.timezone }) } catch { throw new Error("Invalid WhatsApp Web operating-hours timezone") }
    await distributedStore.put(runtimeSettingsKey(input.workspaceId), settings, RUNTIME_SETTINGS_TTL_SECONDS)
    return settings
  }

  async listByWorkspace(input: { workspaceId: string }): Promise<WhatsappWebAccount[]> {
    const rows = await db.select({
      id: integrationWhatsappWebModel.id,
      workspaceId: integrationWhatsappWebModel.workspaceId,
      inboxId: integrationWhatsappWebModel.inboxId,
      accountJid: integrationWhatsappWebModel.accountJid,
      name: integrationWhatsappWebModel.name,
      profilePictureUrl: integrationWhatsappWebModel.profilePictureUrl,
      lastError: integrationWhatsappWebModel.lastError,
      lastConnectedAt: integrationWhatsappWebModel.lastConnectedAt,
      createdAt: integrationWhatsappWebModel.createdAt,
      status: connectionModel.status,
    }).from(integrationWhatsappWebModel).leftJoin(connectionModel, and(
      eq(connectionModel.workspaceId, integrationWhatsappWebModel.workspaceId),
      eq(connectionModel.provider, integrationTypes.enum.whatsappWeb),
      eq(connectionModel.sourceId, integrationWhatsappWebModel.accountJid),
    )).where(eq(integrationWhatsappWebModel.workspaceId, input.workspaceId))
      .orderBy(integrationWhatsappWebModel.createdAt)
    return rows.map((row) => ({ ...row, status: row.status ?? "disconnected" }))
  }

  async get(input: { id: string; workspaceId: string }): Promise<WhatsappWebAccount> {
    const row = (await this.listByWorkspace({ workspaceId: input.workspaceId })).find((item) => item.id === input.id)
    if (!row) throw notFoundException("WhatsApp Web account not found")
    return row
  }

  /** Active accounts for the worker's lease-based socket supervisor. */
  async listListenTargets(input: { limit: number }): Promise<Array<Pick<IntegrationWhatsappWebModel, "id" | "workspaceId" | "inboxId" | "accountJid">>> {
    return await db.select({
      id: integrationWhatsappWebModel.id,
      workspaceId: integrationWhatsappWebModel.workspaceId,
      inboxId: integrationWhatsappWebModel.inboxId,
      accountJid: integrationWhatsappWebModel.accountJid,
    }).from(integrationWhatsappWebModel).innerJoin(connectionModel, and(
      eq(connectionModel.workspaceId, integrationWhatsappWebModel.workspaceId),
      eq(connectionModel.provider, integrationTypes.enum.whatsappWeb),
      eq(connectionModel.sourceId, integrationWhatsappWebModel.accountJid),
      inArray(connectionModel.status, [...ACTIVE_CONNECTION_STATUSES]),
    )).orderBy(integrationWhatsappWebModel.id).limit(input.limit)
  }

  /** Resolve a WhatsApp Web inbox without exposing its encrypted session blob to channel routing. */
  async findByInboxId(input: { inboxId: string }): Promise<Pick<IntegrationWhatsappWebModel, "id" | "workspaceId" | "inboxId" | "accountJid"> | null> {
    const [row] = await db.select({
      id: integrationWhatsappWebModel.id,
      workspaceId: integrationWhatsappWebModel.workspaceId,
      inboxId: integrationWhatsappWebModel.inboxId,
      accountJid: integrationWhatsappWebModel.accountJid,
    }).from(integrationWhatsappWebModel).where(eq(integrationWhatsappWebModel.inboxId, input.inboxId)).limit(1)
    return row ?? null
  }

  /** A logged-out Baileys session must leave the active set until the user scans a new QR code. */
  async markLoggedOut(input: { id: string; workspaceId: string; ownerId: string }): Promise<void> {
    const [row] = await db.select({ connectionId: connectionModel.id })
      .from(integrationWhatsappWebModel).innerJoin(connectionModel, and(
        eq(connectionModel.workspaceId, integrationWhatsappWebModel.workspaceId),
        eq(connectionModel.provider, integrationTypes.enum.whatsappWeb),
        eq(connectionModel.sourceId, integrationWhatsappWebModel.accountJid),
      )).where(byIdInWorkspace(input)).limit(1)
    await db.update(integrationWhatsappWebModel).set({ lastError: "WhatsApp session logged out; scan a new QR code" })
      .where(byIdInWorkspace(input))
    if (row) await connectionStateService.transition({
      connectionId: row.connectionId, event: "auth.revoked", reason: "token_revoked", ownerId: input.ownerId,
    })
  }

  async markSocketError(input: { id: string; workspaceId: string; error: string }): Promise<void> {
    await db.update(integrationWhatsappWebModel).set({ lastError: input.error.slice(0, 500) })
      .where(byIdInWorkspace(input))
  }

  /** Worker-only lookup. The returned auth blob remains encrypted. */
  async findForWorker(input: { id: string; workspaceId: string }): Promise<IntegrationWhatsappWebModel> {
    const [row] = await db.select().from(integrationWhatsappWebModel).where(byIdInWorkspace(input)).limit(1)
    if (!row) throw notFoundException("WhatsApp Web account not found")
    return row
  }

  /** Returns encrypted protocol state; the Baileys auth store decrypts it with its versioned AAD. */
  async loadEncryptedSession(input: { id: string; workspaceId: string }): Promise<EncryptedData> {
    return (await this.findForWorker(input)).auth
  }

  /** Finalizes a successful QR login and creates Inbox, encrypted auth and Connection atomically. */
  async createFromQr(input: {
    workspaceId: string; ownerId: string; actorUserId: string; integrationId: string
    existingIntegrationId?: string
    accountJid: string; auth: EncryptedData; profile: WhatsappWebProfile
  }): Promise<{ integrationId: string; inboxId: string }> {
    const integrationId = input.integrationId
    const encryptedAuth = input.auth
    if (input.existingIntegrationId) {
      const existing = await this.findForWorker({ id: input.existingIntegrationId, workspaceId: input.workspaceId })
      if (existing.accountJid !== input.accountJid) {
        throw notFoundException("WhatsApp Web account identity changed during reconnect")
      }
      await this.reconnectFromQr({
        id: input.existingIntegrationId, workspaceId: input.workspaceId,
        ownerId: input.ownerId, auth: encryptedAuth, profile: input.profile,
      })
      return { integrationId: existing.id, inboxId: existing.inboxId }
    }
    const quotaConsumption: ConnectionQuotaConsumption = { consumed: false, workspaceUsageIncremented: false }
    try {
      return await withQuotaCompensation(
        { ownerId: input.ownerId, quotaConsumption, context: { provider: "whatsappWeb", workspaceId: input.workspaceId } },
        () => db.transaction(async (tx) => {
        const { inbox } = await inboxService.create({
          tx, ownerId: input.ownerId, skipQuota: true,
          data: { workspaceId: input.workspaceId, name: input.profile.displayName, channel: "whatsapp", sourceId: input.accountJid },
        })
        await tx.insert(integrationWhatsappWebModel).values({
          id: integrationId, workspaceId: input.workspaceId, inboxId: inbox.id,
          accountJid: input.accountJid, name: input.profile.displayName,
          profilePictureUrl: input.profile.profilePictureUrl ?? null,
          auth: encryptedAuth, lastError: null, lastConnectedAt: new Date(),
        })
        const [existingConnection] = await tx.select({ id: connectionModel.id })
          .from(connectionModel)
          .where(and(
            eq(connectionModel.workspaceId, input.workspaceId),
            eq(connectionModel.provider, integrationTypes.enum.whatsappWeb),
            eq(connectionModel.sourceId, input.accountJid),
          )).limit(1)
        const [connection] = existingConnection
          ? await tx.update(connectionModel).set({
              kind: "channel", channel: "whatsapp", inboxId: inbox.id,
              displayName: input.profile.displayName, createdBy: input.actorUserId,
              lastError: null,
            }).where(and(eq(connectionModel.id, existingConnection.id), eq(connectionModel.workspaceId, input.workspaceId)))
              .returning({ id: connectionModel.id })
          : await tx.insert(connectionModel).values({
              workspaceId: input.workspaceId, provider: integrationTypes.enum.whatsappWeb,
              kind: "channel", channel: "whatsapp", inboxId: inbox.id,
              sourceId: input.accountJid, displayName: input.profile.displayName,
              createdBy: input.actorUserId,
              status: "needs_reauth", statusReason: "token_revoked",
            }).returning({ id: connectionModel.id })
        if (!connection) throw new Error("WhatsApp Web connection row could not be created")
        await connectionStateService.transition({
          connectionId: connection.id, event: "connect.completed", ownerId: input.ownerId, tx, quotaConsumption,
        })
        return { integrationId, inboxId: inbox.id }
      }),
      )
    } catch (error) {
      if (isUniqueViolationError(error, ACCOUNT_JID_UNIQUE_CONSTRAINT)) {
        // A new QR session has a different AAD identity. Never attach its
        // ciphertext to an existing account row; explicit re-pairing carries
        // existingIntegrationId and is handled above.
        throw channelDuplicatedException()
      }
      throw error
    }
  }

  /** Replaces a prior session in the same tenant without creating another Inbox. */
  async reconnectFromQr(input: {
    id: string; workspaceId: string; ownerId: string; auth: EncryptedData; profile: WhatsappWebProfile
  }): Promise<void> {
    const encryptedAuth = input.auth
    const quotaConsumption: ConnectionQuotaConsumption = { consumed: false, workspaceUsageIncremented: false }
    await withQuotaCompensation(
      { ownerId: input.ownerId, quotaConsumption, context: { provider: "whatsappWeb", workspaceId: input.workspaceId, integrationId: input.id } },
      () => db.transaction(async (tx) => {
        const [row] = await tx.update(integrationWhatsappWebModel).set({
          auth: encryptedAuth, name: input.profile.displayName,
          profilePictureUrl: input.profile.profilePictureUrl ?? null,
          lastError: null, lastConnectedAt: new Date(),
        }).where(byIdInWorkspace(input)).returning({ inboxId: integrationWhatsappWebModel.inboxId })
        if (!row) throw notFoundException("WhatsApp Web account not found")
        await tx.update(inboxModel).set({ name: input.profile.displayName })
          .where(and(eq(inboxModel.id, row.inboxId), eq(inboxModel.workspaceId, input.workspaceId)))
        await tx.update(connectionModel).set({ displayName: input.profile.displayName })
          .where(and(eq(connectionModel.workspaceId, input.workspaceId), eq(connectionModel.provider, integrationTypes.enum.whatsappWeb), eq(connectionModel.inboxId, row.inboxId)))
        await connectionStateService.reconnectInbox({
          inboxId: row.inboxId, workspaceId: input.workspaceId, ownerId: input.ownerId, tx, quotaConsumption,
        })
      }),
    )
  }

  /** Persists a Signal-key or credential mutation without changing connection metadata. */
  async saveEncryptedSession(input: { id: string; workspaceId: string; auth: EncryptedData }): Promise<void> {
    const [row] = await db.update(integrationWhatsappWebModel).set({ auth: input.auth })
      .where(byIdInWorkspace(input)).returning({ id: integrationWhatsappWebModel.id })
    if (!row) throw notFoundException("WhatsApp Web account not found")
  }

  /** Persists an already encrypted Baileys auth-state snapshot from the auth store. */
  async updateSession(input: { id: string; workspaceId: string; auth: EncryptedData; profile?: WhatsappWebProfile }): Promise<void> {
    const encryptedAuth = input.auth
    await db.transaction(async (tx) => {
      const [row] = await tx.update(integrationWhatsappWebModel).set({
        auth: encryptedAuth,
        ...(input.profile?.displayName ? { name: input.profile.displayName } : {}),
        ...(input.profile ? { profilePictureUrl: input.profile.profilePictureUrl ?? null } : {}),
        lastError: null, lastConnectedAt: new Date(),
      }).where(byIdInWorkspace(input)).returning({ inboxId: integrationWhatsappWebModel.inboxId, accountJid: integrationWhatsappWebModel.accountJid })
      if (!row) throw notFoundException("WhatsApp Web account not found")
      if (input.profile?.displayName) {
        await tx.update(inboxModel).set({ name: input.profile.displayName })
          .where(and(eq(inboxModel.id, row.inboxId), eq(inboxModel.workspaceId, input.workspaceId)))
        await tx.update(connectionModel).set({ displayName: input.profile.displayName })
          .where(and(eq(connectionModel.workspaceId, input.workspaceId), eq(connectionModel.provider, integrationTypes.enum.whatsappWeb), eq(connectionModel.sourceId, row.accountJid)))
      }
    })
  }

  async markError(input: { id: string; workspaceId: string; error: string }): Promise<void> {
    const [row] = await db.update(integrationWhatsappWebModel).set({ lastError: input.error })
      .where(byIdInWorkspace(input)).returning({ id: integrationWhatsappWebModel.id })
    if (!row) throw notFoundException("WhatsApp Web account not found")
  }

  /** Deletes encrypted credentials and disconnects the inbox; connection history remains. */
  async disconnect(input: { id: string; workspaceId: string; ownerId: string }): Promise<void> {
    await db.transaction(async (tx) => {
      const [row] = await tx.delete(integrationWhatsappWebModel).where(byIdInWorkspace(input))
        .returning({ inboxId: integrationWhatsappWebModel.inboxId })
      if (!row) throw notFoundException("WhatsApp Web account not found")
      await connectionStateService.disconnectInbox({ inboxId: row.inboxId, workspaceId: input.workspaceId, ownerId: input.ownerId, tx })
    })
  }
}

export const integrationWhatsappWebService = new IntegrationWhatsappWebService()
