import makeWASocket, {
  DisconnectReason,
  type WASocket,
} from "@whiskeysockets/baileys"
import type { WhatsappWebAuthStateStore } from "../lib/auth-state"

export const WHATSAPP_WEB_QR_TIMEOUT_MS = 3 * 60 * 1000

export type WhatsappWebQrEvent =
  | { type: "qr"; value: string; expiresAt: number }
  | { type: "connected"; accountJid: string }

export type WhatsappWebQrFailure = "expired" | "cancelled" | "logged_out" | "failed"

export class WhatsappWebQrLoginError extends Error {
  constructor(
    readonly reason: WhatsappWebQrFailure,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = "WhatsappWebQrLoginError"
  }
}

export type WhatsappWebQrLoginResult = {
  socket: WASocket
  accountJid: string
  stop: () => Promise<void>
}

/**
 * Opens one Baileys socket and reports the QR string for rendering by the UI.
 * The supplied auth store persists Signal keys and credentials to encrypted
 * durable storage. The socket is owned by the worker, never a server action.
 */
export const runWhatsappWebQrLogin = async (input: {
  auth: WhatsappWebAuthStateStore
  onEvent: (event: WhatsappWebQrEvent) => void | Promise<void>
  signal?: AbortSignal
  /** Called if the paired socket can no longer safely persist or continue. */
  onError?: (error: Error) => void | Promise<void>
}): Promise<WhatsappWebQrLoginResult> => {
  if (input.signal?.aborted) {
    throw new WhatsappWebQrLoginError("cancelled", "QR login cancelled")
  }

  const socket = makeWASocket({
    auth: input.auth.state,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  })

  let loginSettled = false
  let closed = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  let rejectStopped: (error: Error) => void = () => undefined
  const stopped = new Promise<never>((_, reject) => {
    rejectStopped = reject
  })
  stopped.catch(() => undefined)

  const onCredsUpdate = async (update: Partial<typeof input.auth.state.creds>) => {
    try {
      Object.assign(input.auth.state.creds, update)
      await input.auth.flush()
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error("WhatsApp credentials could not be persisted", { cause })
      if (!loginSettled) rejectStopped(error)
      await stop()
      try {
        await input.onError?.(error)
      } catch {
        // The socket is already stopped; the supervisor owns reporting callback failures.
      }
    }
  }
  const onConnectionUpdate = async (update: { qr?: string; connection?: "open" | "close"; lastDisconnect?: { error?: unknown } }) => {
    try {
      if (closed) return
      if (update.qr) {
        await input.onEvent({
          type: "qr",
          value: update.qr,
          expiresAt: Date.now() + WHATSAPP_WEB_QR_TIMEOUT_MS,
        })
      }
      if (update.connection === "open") {
        const jid = socket.user?.id
        if (!jid) throw new Error("WhatsApp connected without an account JID")
        await input.auth.flush()
        loginSettled = true
        if (timeout) clearTimeout(timeout)
        // Keep the abort listener until the caller has durably finalized the
        // integration row and explicitly stops this temporary QR socket.
        await input.onEvent({ type: "connected", accountJid: jid })
        resolveLogin?.(jid)
      }
      if (update.connection === "close" && !loginSettled) {
        const status = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
        if (status === DisconnectReason.loggedOut) {
          rejectLogin?.(new WhatsappWebQrLoginError("logged_out", "WhatsApp session was logged out"))
        } else {
          rejectLogin?.(new Error("WhatsApp connection closed before pairing completed"))
        }
      }
    } catch (error) {
      rejectLogin?.(error)
    }
  }
  const stop = async (): Promise<void> => {
    if (closed) return
    closed = true
    if (timeout) clearTimeout(timeout)
    input.signal?.removeEventListener("abort", onAbort)
    socket.ev.off("creds.update", onCredsUpdate)
    socket.ev.off("connection.update", onConnectionUpdate)
    socket.end(new Error("WhatsApp Web socket stopped"))
  }
  const onAbort = () => {
    if (!loginSettled) {
      rejectStopped(new WhatsappWebQrLoginError("cancelled", "QR login cancelled"))
    }
    void stop()
  }
  input.signal?.addEventListener("abort", onAbort, { once: true })
  timeout = setTimeout(() => {
    if (!loginSettled) {
      rejectStopped(new WhatsappWebQrLoginError("expired", "WhatsApp QR expired"))
    }
    void stop()
  }, WHATSAPP_WEB_QR_TIMEOUT_MS)

  let resolveLogin: ((jid: string) => void) | undefined
  let rejectLogin: ((error: unknown) => void) | undefined
  const login = new Promise<string>((resolve, reject) => {
    resolveLogin = resolve
    rejectLogin = reject
  })
  socket.ev.on("creds.update", onCredsUpdate)
  socket.ev.on("connection.update", onConnectionUpdate)

  try {
    const accountJid = await Promise.race([login, stopped])
    return { socket, accountJid, stop }
  } catch (error) {
    await stop()
    if (error instanceof WhatsappWebQrLoginError) throw error
    throw new WhatsappWebQrLoginError("failed", "WhatsApp QR login failed", { cause: error })
  }
}
