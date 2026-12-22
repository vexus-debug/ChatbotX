import makeWASocket, { DisconnectReason, downloadMediaMessage, type WASocket } from "@whiskeysockets/baileys"
import logger from "@chatbotx.io/logger"
import type { WhatsappWebAuthStateStore } from "../lib/auth-state"
import {
  toWhatsappWebIncomingMessage,
  toWhatsappWebMessageStatus,
  type WhatsappWebIncomingMessage,
  type WhatsappWebMessageStatus,
} from "./incoming-message"

export const WHATSAPP_WEB_MAX_INBOUND_MEDIA_BYTES = 25 * 1024 * 1024

export type WhatsappWebSessionHandle = { socket: WASocket; stop: () => Promise<void> }

/** Opens an already-paired session. Auth mutations are durably encrypted before callbacks resolve. */
export const startWhatsappWebSession = async (input: {
  auth: WhatsappWebAuthStateStore
  onConnection: (event: { type: "open" } | { type: "close"; loggedOut: boolean; statusCode: number | null }) => void | Promise<void>
  onError: (error: Error) => void | Promise<void>
  onMessage?: (message: WhatsappWebIncomingMessage & { mediaBytes?: Buffer }) => void | Promise<void>
  onMessageStatus?: (status: WhatsappWebMessageStatus) => void | Promise<void>
}): Promise<WhatsappWebSessionHandle> => {
  const socket = makeWASocket({
    auth: input.auth.state,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  })
  let stopped = false
  const onCredsUpdate = async (update: Partial<typeof input.auth.state.creds>) => {
    try {
      Object.assign(input.auth.state.creds, update)
      await input.auth.flush()
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error("WhatsApp credentials could not be persisted", { cause })
      await reportError(error, true)
    }
  }
  const onMessagesUpsert = (event: { messages?: Array<Parameters<typeof toWhatsappWebIncomingMessage>[0]>; type?: string }) => {
    if (stopped || !input.onMessage || event.type === "append") return
    for (const message of event.messages ?? []) {
      const normalized = toWhatsappWebIncomingMessage(message)
      if (!normalized) continue
      void (async () => {
        if (normalized.media) {
          if ((normalized.media.fileLength ?? 0) > WHATSAPP_WEB_MAX_INBOUND_MEDIA_BYTES) {
            await input.onMessage?.({ ...normalized, text: "[media exceeds the 25 MiB inbound limit]" })
            continue
          }
          const bytes = await downloadMediaMessage(message, "buffer", { maxContentLength: WHATSAPP_WEB_MAX_INBOUND_MEDIA_BYTES, maxBodyLength: WHATSAPP_WEB_MAX_INBOUND_MEDIA_BYTES }, {
            logger,
            reuploadRequest: socket.updateMediaMessage,
          })
          await input.onMessage?.({ ...normalized, mediaBytes: Buffer.from(bytes) })
        } else {
          await input.onMessage?.(normalized)
        }
      })().catch(async (cause: unknown) => {
        const error = cause instanceof Error ? cause : new Error("WhatsApp inbound message callback failed", { cause })
        await reportError(error, false)
      })
    }
  }
  const onMessagesUpdate = (updates: Array<{
    key?: { id?: string | null; remoteJid?: string | null; fromMe?: boolean | null }
    update?: { status?: number | null }
  }>) => {
    if (stopped || !input.onMessageStatus) return
    for (const update of updates) {
      const status = toWhatsappWebMessageStatus(update)
      if (!status) continue
      void Promise.resolve(input.onMessageStatus(status)).catch(async (cause: unknown) => {
        const error = cause instanceof Error ? cause : new Error("WhatsApp message-status callback failed", { cause })
        await reportError(error, false)
      })
    }
  }
  const onConnectionUpdate = (update: { connection?: "open" | "close"; lastDisconnect?: { error?: unknown } }) => {
    if (stopped || !update.connection) return
    if (update.connection === "open") {
      void Promise.resolve(input.auth.flush())
        .then(() => input.onConnection({ type: "open" }))
        .catch(async (error: unknown) => {
          await reportError(error instanceof Error ? error : new Error("WhatsApp auth flush failed", { cause: error }), true)
        })
      return
    }
    const statusCode = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode ?? null
    void Promise.resolve(input.onConnection({
      type: "close",
      loggedOut: statusCode === DisconnectReason.loggedOut,
      statusCode,
    })).catch(async (cause: unknown) => {
      const error = cause instanceof Error ? cause : new Error("WhatsApp connection callback failed", { cause })
      await reportError(error, false)
    })
  }
  const stop = async () => {
    if (stopped) return
    stopped = true
    socket.ev.off("creds.update", onCredsUpdate)
    socket.ev.off("connection.update", onConnectionUpdate)
    socket.ev.off("messages.upsert", onMessagesUpsert)
    socket.ev.off("messages.update", onMessagesUpdate)
    socket.end(new Error("WhatsApp Web session stopped"))
  }
  const reportError = async (error: Error, stopSocket: boolean) => {
    try {
      await input.onError(error)
    } catch {
      // Error reporting must never prevent listener cleanup or socket shutdown.
    } finally {
      if (stopSocket) await stop()
    }
  }
  socket.ev.on("creds.update", onCredsUpdate)
  socket.ev.on("connection.update", onConnectionUpdate)
  socket.ev.on("messages.upsert", onMessagesUpsert)
  socket.ev.on("messages.update", onMessagesUpdate)
  return { socket, stop }
}
