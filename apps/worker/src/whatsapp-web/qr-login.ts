import {
  integrationWhatsappWebService,
  TERMINAL_WHATSAPP_WEB_QR_STATUSES,
  whatsappWebQrSessionStore,
  workspaceMemberService,
} from "@chatbotx.io/business"
import { createWhatsappWebAuthState, runWhatsappWebQrLogin, WhatsappWebQrLoginError } from "@chatbotx.io/integration-whatsapp-web/runtime"
import { DelayedError, type Job } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../lib/logger"

const CANCEL_POLL_MS = 2_000
const QR_LOGIN_DEFER_MS = 5_000
const MAX_RUNNING_LOGINS = 2
let runningLogins = 0
const activeControllers = new Set<AbortController>()

export const stopWhatsappWebSockets = async (): Promise<void> => {
  for (const controller of activeControllers) controller.abort()
}

export const processWhatsappWebQrLogin = async (sessionId: string): Promise<void> => {
  const session = await whatsappWebQrSessionStore.getById(sessionId)
  if (!session || TERMINAL_WHATSAPP_WEB_QR_STATUSES.has(session.status)) return
  if (await whatsappWebQrSessionStore.isCancelRequested(sessionId)) {
    await whatsappWebQrSessionStore.update(sessionId, { status: "cancelled" })
    return
  }
  const controller = new AbortController()
  activeControllers.add(controller)
  let stopQrSocket: (() => Promise<void>) | null = null
  const cancelPoll = setInterval(() => {
    void whatsappWebQrSessionStore.isCancelRequested(sessionId)
      .then((cancelled) => { if (cancelled) controller.abort() })
      .catch(() => undefined)
  }, CANCEL_POLL_MS)
  try {
    const ownerId = await workspaceMemberService.findOwnerUserIdByWorkspaceId({ workspaceId: session.workspaceId })
    if (!ownerId) throw new Error(`Workspace ${session.workspaceId} has no owner`)
    const encryptedState = session.accountId
      ? await integrationWhatsappWebService.loadEncryptedSession({ id: session.accountId, workspaceId: session.workspaceId })
      : null
    const auth = await createWhatsappWebAuthState({
      accountKey: session.accountId ?? session.id,
      encryptedState,
      saveEncryptedState: (value) => whatsappWebQrSessionStore.saveEncryptedAuth(session.id, value),
    })
    const result = await runWhatsappWebQrLogin({
      auth, signal: controller.signal,
      onEvent: async (event) => {
        if (event.type === "qr") await whatsappWebQrSessionStore.update(sessionId, {
          status: "qr", qr: event.value, qrExpiresAt: new Date(event.expiresAt).toISOString(),
        })
      },
      onError: async (error) => logger.error({ err: normalizeError(error), workspaceId: session.workspaceId }, "WhatsApp Web QR socket persistence failed"),
    })
    stopQrSocket = result.stop
    // Cancellation can race with the final connection event. Do not persist a
    // new connection if the user cancelled while the QR was being scanned.
    if (controller.signal.aborted || await whatsappWebQrSessionStore.isCancelRequested(sessionId)) {
      throw new WhatsappWebQrLoginError("cancelled", "QR login cancelled")
    }
    const encryptedAuth = await whatsappWebQrSessionStore.getEncryptedAuth<NonNullable<typeof encryptedState>>(sessionId)
    if (!encryptedAuth) throw new Error("WhatsApp Web auth state was not persisted before pairing completed")
    const profile = { displayName: result.socket.user?.name?.trim() || result.accountJid, profilePictureUrl: null }
    const connected = await integrationWhatsappWebService.createFromQr({
      workspaceId: session.workspaceId, ownerId, actorUserId: session.userId,
      integrationId: session.accountId ?? session.id,
      ...(session.accountId ? { existingIntegrationId: session.accountId } : {}),
      accountJid: result.accountJid, auth: encryptedAuth, profile,
    })
    await whatsappWebQrSessionStore.deleteEncryptedAuth(sessionId)
    await whatsappWebQrSessionStore.update(sessionId, {
      status: "connected", integrationId: connected.integrationId, inboxId: connected.inboxId,
    })
    // The QR socket only establishes and persists credentials. The lease-based
    // supervisor takes ownership by restoring the durable session, avoiding a
    // second unleased socket and making recovery identical after worker restart.
    await result.stop()
    stopQrSocket = null
    const { sweepWhatsappWebSessions } = await import("./session-supervisor")
    await sweepWhatsappWebSessions()
    logger.info({ workspaceId: session.workspaceId, integrationId: connected.integrationId }, "WhatsApp Web account connected by QR")
  } catch (error) {
    const reason = controller.signal.aborted || (error instanceof WhatsappWebQrLoginError && error.reason === "cancelled")
      ? "cancelled"
      : error instanceof WhatsappWebQrLoginError && error.reason === "expired"
        ? "expired"
        : "failed"
    await whatsappWebQrSessionStore.update(sessionId, {
      status: reason, error: error instanceof Error ? error.message.slice(0, 500) : "unknown_error",
    })
    if (reason === "failed") logger.error({ err: normalizeError(error), workspaceId: session.workspaceId }, "WhatsApp Web QR login failed")
    await whatsappWebQrSessionStore.deleteEncryptedAuth(sessionId).catch(() => undefined)
  } finally {
    // A QR socket must never outlive its job, including DB finalization errors
    // or worker shutdown while the connected account is being persisted.
    await stopQrSocket?.().catch(() => undefined)
    clearInterval(cancelPoll)
    activeControllers.delete(controller)
  }
}

export const runWhatsappWebQrLoginJob = async (
  job: Pick<Job, "moveToDelayed">, token: string | undefined, data: { sessionId: string; workspaceId: string },
): Promise<void> => {
  if (runningLogins >= MAX_RUNNING_LOGINS && token) {
    await job.moveToDelayed(Date.now() + QR_LOGIN_DEFER_MS, token)
    throw new DelayedError()
  }
  runningLogins += 1
  try {
    const session = await whatsappWebQrSessionStore.getById(data.sessionId)
    if (!session || session.workspaceId !== data.workspaceId) return
    await processWhatsappWebQrLogin(data.sessionId)
  } finally { runningLogins -= 1 }
}
