import makeWASocket, { DisconnectReason, type WASocket } from "@whiskeysockets/baileys"
import type { WhatsappWebAuthStateStore } from "../lib/auth-state"
import { toWhatsappWebIncomingMessage, type WhatsappWebIncomingMessage } from "./incoming-message"

export type WhatsappWebSessionHandle = { socket: WASocket; stop: () => Promise<void> }

/** Opens an already-paired session. Auth mutations are durably encrypted before callbacks resolve. */
export const startWhatsappWebSession = async (input: {
  auth: WhatsappWebAuthStateStore
  onConnection: (event: { type: "open" } | { type: "close"; loggedOut: boolean; statusCode: number | null }) => void | Promise<void>
  onError: (error: Error) => void | Promise<void>
  onMessage?: (message: WhatsappWebIncomingMessage) => void | Promise<void>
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
      await input.onError(error)
      await stop()
    }
  }
  const onMessagesUpsert = (event: { messages?: Array<Parameters<typeof toWhatsappWebIncomingMessage>[0]>; type?: string }) => {
    if (stopped || !input.onMessage || event.type === "append") return
    for (const message of event.messages ?? []) {
      const normalized = toWhatsappWebIncomingMessage(message)
      if (!normalized) continue
      void Promise.resolve(input.onMessage(normalized)).catch(async (cause: unknown) => {
        const error = cause instanceof Error ? cause : new Error("WhatsApp inbound message callback failed", { cause })
        await input.onError(error)
      })
    }
  }
  const onConnectionUpdate = (update: { connection?: "open" | "close"; lastDisconnect?: { error?: unknown } }) => {
    if (stopped || !update.connection) return
    if (update.connection === "open") {
      void Promise.resolve(input.auth.flush())
        .then(() => input.onConnection({ type: "open" }))
        .catch(async (error: unknown) => {
          await input.onError(error instanceof Error ? error : new Error("WhatsApp auth flush failed", { cause: error }))
          await stop()
        })
      return
    }
    const statusCode = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode ?? null
    void input.onConnection({
      type: "close",
      loggedOut: statusCode === DisconnectReason.loggedOut,
      statusCode,
    })
  }
  const stop = async () => {
    if (stopped) return
    stopped = true
    socket.ev.off("creds.update", onCredsUpdate)
    socket.ev.off("connection.update", onConnectionUpdate)
    socket.ev.off("messages.upsert", onMessagesUpsert)
    socket.end(new Error("WhatsApp Web session stopped"))
  }
  socket.ev.on("creds.update", onCredsUpdate)
  socket.ev.on("connection.update", onConnectionUpdate)
  socket.ev.on("messages.upsert", onMessagesUpsert)
  return { socket, stop }
}
