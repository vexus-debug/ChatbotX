import {
  contactService,
  integrationWhatsappWebService,
  workspaceMemberService,
} from "@chatbotx.io/business"
import { distributedStore } from "@chatbotx.io/redis"
import { getChannelMediaPrefix, uploader } from "@chatbotx.io/filesystem"
import { createId } from "@chatbotx.io/utils"
import { createWhatsappWebAuthState, startWhatsappWebSession } from "@chatbotx.io/integration-whatsapp-web/runtime"
import { normalizeError } from "universal-error-normalizer"
import { enqueueIntegrationJob, IntegrationJobAction } from "@chatbotx.io/worker-config"
import { logger } from "../lib/logger"
import { env } from "../env"

export const WHATSAPP_WEB_LEASE_TTL_SECONDS = 60
export const WHATSAPP_WEB_SUPERVISOR_INTERVAL_MS = 20_000
export const WHATSAPP_WEB_RESTART_BACKOFF_MS = [5_000, 30_000, 120_000, 300_000] as const
const SOCKET_LEASE_KEY = (id: string) => `whatsapp-web:socket:${id}`
const SEND_RESULT_KEY = (requestId: string) => `whatsapp-web:send-result:${requestId}`
const SEND_CLAIM_KEY = (requestId: string) => `whatsapp-web:send-claim:${requestId}`
const SEND_IDEMPOTENCY_TTL_SECONDS = 10 * 60
const incomingMessageJobId = (accountJid: string, messageId: string) => `whatsapp-web-${accountJid}-${messageId}`.replaceAll(":", "-")
export const WHATSAPP_WEB_MAX_SESSIONS_PER_WORKER = 10

type Target = Awaited<ReturnType<typeof integrationWhatsappWebService.listListenTargets>>[number]
type Held = {
  target: Target
  handle: Awaited<ReturnType<typeof startWhatsappWebSession>> | null
  starting: boolean
  generation: number
  failures: number
  retryTimer: ReturnType<typeof setTimeout> | null
}

type RuntimeSettings = Awaited<ReturnType<typeof integrationWhatsappWebService.getRuntimeSettings>>
const isWhatsappWebRuntimeActive = (settings: RuntimeSettings, now = new Date()): boolean => {
  if (settings.paused) return false
  let parts: Record<string, string>
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]))
  } catch { return false }
  const current = Number(parts.hour) * 60 + Number(parts.minute)
  const start = Number(settings.startTime.slice(0, 2)) * 60 + Number(settings.startTime.slice(3))
  const end = Number(settings.endTime.slice(0, 2)) * 60 + Number(settings.endTime.slice(3))
  return start <= end ? current >= start && current < end : current >= start || current < end
}

/** One Redis lease per account prevents multiple worker replicas opening the same WhatsApp Web session. */
export class WhatsappWebSessionSupervisor {
  private readonly owner = `whatsapp-web-${createId()}`
  private readonly held = new Map<string, Held>()
  private sweeping: Promise<void> | null = null
  private stopped = false
  private generation = 0

  async sendText(input: {
    requestId: string
    workspaceId: string
    contactId: string
    accountJid: string
    recipientJid: string
    text: string
    expiresAt: number
  }): Promise<{ messageId: string }> {
    const cached = await distributedStore.get<{ messageId: string }>(SEND_RESULT_KEY(input.requestId))
    if (cached) return cached
    if (Date.now() >= input.expiresAt) throw new Error("WhatsApp Web send request expired before dispatch")

    const runtimeSettings = await integrationWhatsappWebService.getRuntimeSettings({ workspaceId: input.workspaceId })
    if (!isWhatsappWebRuntimeActive(runtimeSettings)) throw new Error("WhatsApp Web sending is paused or outside configured operating hours")
    const contact = await contactService.findById({ workspaceId: input.workspaceId, id: input.contactId })
    if (!contact) throw new Error("WhatsApp Web recipient contact no longer exists in this workspace")
    if (contact.blockedAt) throw new Error("WhatsApp Web send blocked because this contact is blocked")
    if (!(await contactService.findWhatsappWebOptIn({ workspaceId: input.workspaceId, id: input.contactId }))) {
      throw new Error("WhatsApp Web send blocked because this contact has not granted WhatsApp-specific consent")
    }

    const held = [...this.held.values()].find((item) =>
      item.target.workspaceId === input.workspaceId &&
      item.target.accountJid === input.accountJid,
    )
    if (!held?.handle || !held.handle.socket.user) {
      throw new Error("WhatsApp Web account is not currently connected")
    }
    if (!/^[^@\s]+@(s\.whatsapp\.net|lid)$/.test(input.recipientJid) || input.recipientJid.endsWith("@g.us")) {
      throw new Error("WhatsApp Web recipient is not a supported direct-chat JID")
    }
    if (!input.text.trim()) throw new Error("WhatsApp Web text message cannot be empty")

    // Claim before the provider call. Baileys/WhatsApp has no idempotency key;
    // if the process dies after acceptance but before recording the provider ID,
    // a retry must fail closed rather than send the same CRM message twice.
    const claimed = await distributedStore.claimKey(
      SEND_CLAIM_KEY(input.requestId),
      this.owner,
      SEND_IDEMPOTENCY_TTL_SECONDS,
    )
    if (!claimed) {
      const previous = await distributedStore.get<{ messageId: string }>(SEND_RESULT_KEY(input.requestId))
      if (previous) return previous
      throw new Error("WhatsApp Web send outcome is unknown; duplicate dispatch was blocked")
    }

    // Reserve a cross-worker send slot for this account. The shared Redis
    // timeline keeps concurrent workers from bursting messages simultaneously.
    const sendAt = await distributedStore.reserveTimeWindow(
      `whatsapp-web:send-rate:${held.target.id}`,
      env.WHATSAPP_WEB_MIN_SEND_INTERVAL_MS,
    )
    const waitMs = sendAt - Date.now()
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs))
    if (Date.now() >= input.expiresAt) throw new Error("WhatsApp Web send request expired while waiting for the account rate limit")
    const latestRuntimeSettings = await integrationWhatsappWebService.getRuntimeSettings({ workspaceId: input.workspaceId })
    if (!isWhatsappWebRuntimeActive(latestRuntimeSettings)) throw new Error("WhatsApp Web sending was paused before provider dispatch")

    const result = await held.handle.socket.sendMessage(input.recipientJid, { text: input.text })
    const messageId = result?.key?.id
    if (!messageId) throw new Error("WhatsApp Web did not return a provider message ID")
    const response = { messageId }
    await distributedStore.put(SEND_RESULT_KEY(input.requestId), response, SEND_IDEMPOTENCY_TTL_SECONDS)
    return response
  }

  sweep(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    this.sweeping ??= this.runSweep().finally(() => { this.sweeping = null })
    return this.sweeping
  }

  private async runSweep(): Promise<void> {
    // Renew before querying Postgres: a temporary DB outage must not let the
    // lease expire while this process still owns a live socket.
    for (const [id] of this.held) {
      const renewed = await distributedStore.renewKeyIfOwner(SOCKET_LEASE_KEY(id), this.owner, WHATSAPP_WEB_LEASE_TTL_SECONDS).catch(() => false)
      if (!renewed) await this.drop(id, "socket lease lost", false)
    }
    let targets: Target[]
    try {
      targets = await integrationWhatsappWebService.listListenTargets({ limit: 50_000 })
    } catch (error) {
      logger.warn({ err: normalizeError(error) }, "WhatsApp Web account listing failed; current socket leases were renewed")
      return
    }
    const settingsByWorkspace = new Map<string, Awaited<ReturnType<typeof integrationWhatsappWebService.getRuntimeSettings>>>()
    for (const target of targets) {
      if (!settingsByWorkspace.has(target.workspaceId)) {
        settingsByWorkspace.set(target.workspaceId, await integrationWhatsappWebService.getRuntimeSettings({ workspaceId: target.workspaceId }))
      }
    }
    const activeTargets = targets.filter((target) => isWhatsappWebRuntimeActive(settingsByWorkspace.get(target.workspaceId)!))
    const byId = new Map(activeTargets.map((target) => [target.id, target]))
    for (const [id] of this.held) {
      if (!byId.has(id)) await this.drop(id, "account is no longer active")
    }
    for (const target of activeTargets) {
      if (this.stopped || this.held.size >= WHATSAPP_WEB_MAX_SESSIONS_PER_WORKER) break
      if (this.held.has(target.id)) continue
      const claimed = await distributedStore.claimKey(SOCKET_LEASE_KEY(target.id), this.owner, WHATSAPP_WEB_LEASE_TTL_SECONDS).catch(() => false)
      if (!claimed) continue
      const held: Held = { target, handle: null, starting: false, generation: ++this.generation, failures: 0, retryTimer: null }
      this.held.set(target.id, held)
      void this.start(held)
    }
  }

  private async start(held: Held): Promise<void> {
    if (this.stopped || this.held.get(held.target.id) !== held || held.starting) return
    held.starting = true
    const generation = held.generation
    let connectionClosed = false
    try {
      if (held.handle) {
        await held.handle.stop()
        held.handle = null
      }
      const encryptedState = await integrationWhatsappWebService.loadEncryptedSession({ id: held.target.id, workspaceId: held.target.workspaceId })
      const auth = await createWhatsappWebAuthState({
        accountKey: held.target.id,
        encryptedState,
        saveEncryptedState: (value) => integrationWhatsappWebService.saveEncryptedSession({ id: held.target.id, workspaceId: held.target.workspaceId, auth: value }),
      })
      const handle = await startWhatsappWebSession({
        auth,
        onConnection: async (event) => {
          if (this.held.get(held.target.id) !== held || held.generation !== generation || this.stopped) return
          if (event.type === "open") {
            held.failures = 0
            logger.info({ integrationId: held.target.id, workspaceId: held.target.workspaceId }, "WhatsApp Web session restored")
            return
          }
          connectionClosed = true
          const current = held.handle
          held.handle = null
          await current?.stop()
          if (event.loggedOut) {
            const ownerId = await workspaceMemberService.findOwnerUserIdByWorkspaceId({ workspaceId: held.target.workspaceId })
            if (ownerId) await integrationWhatsappWebService.markLoggedOut({ id: held.target.id, workspaceId: held.target.workspaceId, ownerId })
            await this.drop(held.target.id, "WhatsApp session logged out")
            return
          }
          await integrationWhatsappWebService.markSocketError({ id: held.target.id, workspaceId: held.target.workspaceId, error: `WhatsApp socket disconnected (${event.statusCode ?? "unknown"})` }).catch(() => undefined)
          this.scheduleRetry(held)
        },
        onMessage: async (payload) => {
          if (this.held.get(held.target.id) !== held || held.generation !== generation || this.stopped) return
          const { mediaBytes, ...messagePayload } = payload
          if (mediaBytes?.length) {
            if (mediaBytes.length > 25 * 1024 * 1024) throw new Error("WhatsApp Web media exceeded the inbound size limit after download")
            const mimeType = messagePayload.media?.mimetype || "application/octet-stream"
            const prefix = getChannelMediaPrefix({ channel: "whatsappWeb", workspaceId: held.target.workspaceId, integrationId: held.target.id })
            const originPath = `${prefix}/${createId()}`
            await uploader.putObject(originPath, mediaBytes, {
              ACL: "public-read", ContentLength: mediaBytes.length, ContentType: mimeType,
            })
            const mediaType = messagePayload.messageType
            const fileType = mediaType === "image" || mediaType === "sticker" ? "image"
              : mediaType === "video" ? "video" : mediaType === "audio" ? "audio" : "file"
            messagePayload.media = { ...messagePayload.media, originPath, size: mediaBytes.length, fileType }
          }
          const data = { integrationType: "whatsappWeb", integrationIdentifier: held.target.accountJid, payload: messagePayload }
          await enqueueIntegrationJob(
            payload.fromSelf
              ? { type: IntegrationJobAction.incomingMessageEcho, data }
              : { type: IntegrationJobAction.incomingMessage, data },
            { jobId: incomingMessageJobId(held.target.accountJid, payload.messageId) },
          )
        },
        onMessageStatus: async (status) => {
          if (this.held.get(held.target.id) !== held || held.generation !== generation || this.stopped) return
          await enqueueIntegrationJob({
            type: IntegrationJobAction.messageStatus,
            data: {
              integrationType: "whatsappWeb",
              integrationIdentifier: held.target.accountJid,
              payload: { ...status, timestamp: Date.now() },
            },
          }, { jobId: `whatsapp-web-status-${held.target.accountJid}-${status.messageId}-${status.status}`.replaceAll(":", "-") })
        },
        onError: async (error) => {
          logger.error({ err: normalizeError(error), integrationId: held.target.id }, "WhatsApp Web auth persistence failed")
          await integrationWhatsappWebService.markSocketError({ id: held.target.id, workspaceId: held.target.workspaceId, error: error.message }).catch(() => undefined)
          connectionClosed = true
          if (held.handle) await held.handle.stop()
          held.handle = null
          this.scheduleRetry(held)
        },
      })
      if (this.held.get(held.target.id) === held && held.generation === generation && !this.stopped && !connectionClosed) {
        held.handle = handle
        logger.info({ integrationId: held.target.id, workspaceId: held.target.workspaceId }, "WhatsApp Web session supervisor started")
      } else {
        await handle.stop()
        if (connectionClosed && this.held.get(held.target.id) === held) this.scheduleRetry(held)
      }
    } catch (error) {
      logger.warn({ err: normalizeError(error), integrationId: held.target.id }, "WhatsApp Web session could not start; retry scheduled")
      await integrationWhatsappWebService.markSocketError({ id: held.target.id, workspaceId: held.target.workspaceId, error: error instanceof Error ? error.message : "session_start_failed" }).catch(() => undefined)
      this.scheduleRetry(held)
    } finally {
      held.starting = false
    }
  }

  private scheduleRetry(held: Held): void {
    if (this.stopped || this.held.get(held.target.id) !== held || held.retryTimer) return
    const delay = WHATSAPP_WEB_RESTART_BACKOFF_MS[Math.min(held.failures, WHATSAPP_WEB_RESTART_BACKOFF_MS.length - 1)]
    held.failures += 1
    held.retryTimer = setTimeout(() => {
      held.retryTimer = null
      void this.start(held)
    }, delay)
  }

  private async drop(id: string, reason: string, releaseLease = true): Promise<void> {
    const held = this.held.get(id)
    if (!held) return
    this.held.delete(id)
    if (held.retryTimer) clearTimeout(held.retryTimer)
    held.generation += 1
    await held.handle?.stop().catch(() => undefined)
    if (releaseLease) await distributedStore.releaseKeyIfOwner(SOCKET_LEASE_KEY(id), this.owner).catch(() => false)
    logger.info({ integrationId: id, reason }, "WhatsApp Web session supervisor released account")
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    await Promise.all([...this.held.keys()].map((id) => this.drop(id, "worker shutting down")))
  }
}

let activeSupervisor: WhatsappWebSessionSupervisor | null = null
let supervisorTimer: ReturnType<typeof setInterval> | null = null

export const startWhatsappWebSessionSupervisor = (): void => {
  if (activeSupervisor) return
  activeSupervisor = new WhatsappWebSessionSupervisor()
  const tick = () => {
    void activeSupervisor?.sweep().catch((error: unknown) => {
      logger.error({ err: normalizeError(error) }, "WhatsApp Web supervisor sweep failed")
    })
  }
  supervisorTimer = setInterval(tick, WHATSAPP_WEB_SUPERVISOR_INTERVAL_MS)
  tick()
}

export const sweepWhatsappWebSessions = (): Promise<void> => activeSupervisor?.sweep() ?? Promise.resolve()

export const sendWhatsappWebText = (input: Parameters<WhatsappWebSessionSupervisor["sendText"]>[0]) => {
  if (!activeSupervisor) throw new Error("WhatsApp Web socket supervisor is not running")
  return activeSupervisor.sendText(input)
}

export const stopWhatsappWebSessionSupervisor = async (): Promise<void> => {
  if (supervisorTimer) clearInterval(supervisorTimer)
  supervisorTimer = null
  const supervisor = activeSupervisor
  activeSupervisor = null
  await supervisor?.stop()
}
