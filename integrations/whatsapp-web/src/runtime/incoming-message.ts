export type WhatsappWebIncomingMessage = {
  messageId: string
  contactJid: string
  fromSelf: boolean
  senderName: string | null
  timestampMs: number | null
  messageType: "text" | "image" | "video" | "audio" | "document" | "sticker" | "unsupported"
  text: string
  media: { mimetype?: string; fileName?: string; caption?: string } | null
}

type MessageNode = Record<string, unknown>
type BaileysMessage = {
  key?: { id?: string | null; remoteJid?: string | null; participant?: string | null; fromMe?: boolean | null }
  message?: MessageNode | null
  messageTimestamp?: number | bigint | null
  pushName?: string | null
}

const record = (value: unknown): MessageNode | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as MessageNode)
    : null

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined

const unwrap = (input: MessageNode): MessageNode => {
  let current = input
  for (let i = 0; i < 4; i += 1) {
    const next = record(current.ephemeralMessage) ??
      record(current.viewOnceMessage) ??
      record(current.viewOnceMessageV2) ??
      record(current.documentWithCaptionMessage)
    const nested = next ? record(next.message) : null
    if (!nested) break
    current = nested
  }
  return current
}

/** Converts only direct-chat Baileys messages into a JSON-safe inbox payload. */
export const toWhatsappWebIncomingMessage = (
  input: BaileysMessage,
): WhatsappWebIncomingMessage | null => {
  const messageId = nonEmpty(input.key?.id)
  const remoteJid = nonEmpty(input.key?.remoteJid)
  if (!messageId || !remoteJid || !input.message) return null
  // Groups, broadcasts, status updates and newsletter channels are not 1:1 CRM conversations.
  if (remoteJid.endsWith("@g.us") || remoteJid === "status@broadcast" || remoteJid.endsWith("@newsletter") || remoteJid.endsWith("@broadcast")) return null
  const fromSelf = input.key?.fromMe === true
  const contactJid = fromSelf ? remoteJid : (nonEmpty(input.key?.participant) ?? remoteJid)
  const body = unwrap(input.message)
  const conversation = record(body.conversation)
  const extended = record(body.extendedTextMessage)
  const image = record(body.imageMessage)
  const video = record(body.videoMessage)
  const audio = record(body.audioMessage)
  const document = record(body.documentMessage)
  const sticker = record(body.stickerMessage)
  let messageType: WhatsappWebIncomingMessage["messageType"] = "unsupported"
  let media: WhatsappWebIncomingMessage["media"] = null
  let text = ""
  if (conversation || extended) {
    messageType = "text"
    text = nonEmpty(conversation?.text) ?? nonEmpty(extended?.text) ?? ""
  } else if (image) {
    messageType = "image"
    text = nonEmpty(image.caption) ?? ""
    media = { mimetype: nonEmptxy(image.mimetype), caption: text || undefined }
  } else if (video) {
    messageType = "video"
    text = nonEmpty(video.caption) ?? ""
    media = { mimetype: nonEmpty(video.mimetype), caption: text || undefined }
  } else if (audio) {
    messageType = "audio"
    media = { mimetype: nonEmpty(audio.mimetype) }
  } else if (document) {
    messageType = "document"
    text = nonEmpty(document.caption) ?? nonEmpty(document.fileName) ?? ""
    media = { mimetype: nonEmpty(document.mimetype), fileName: nonEmpty(document.fileName), caption: text || undefined }
  } else if (sticker) {
    messageType = "sticker"
    text = "[sticker]"
    media = { mimetype: nonEmpty(sticker.mimetype) }
  }
  const rawTimestamp = input.messageTimestamp
  const timestamp = typeof rawTimestamp === "bigint" ? Number(rawTimestamp) : rawTimestamp
  const timestampMs = typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0
    ? Math.trunc(timestamp * 1000)
    : null
  return {
    messageId,
    contactJid,
    fromSelf,
    senderName: fromSelf ? null : (nonEmpty(input.pushName) ?? null),
    timestampMs,
    messageType,
    text,
    media,
  }
}
