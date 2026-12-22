import {
  Integration,
  type IntegrationDefinition,
  type IncomingMessage,
  contentTypes,
  messageTypes,
  SdkException,
} from "@chatbotx.io/sdk"
import { z } from "zod"

export type WhatsappWebChannelAuth = { authType: "custom"; accountJid: string }
export type WhatsappWebConfig = { accountJid: string }

export const whatsappWebIncomingPayloadSchema = z.object({
  messageId: z.string().min(1),
  contactJid: z.string().min(1),
  fromSelf: z.boolean(),
  senderName: z.string().nullable(),
  timestampMs: z.number().int().nonnegative().nullable(),
  messageType: z.enum(["text", "image", "video", "audio", "document", "sticker", "unsupported"]),
  text: z.string(),
  media: z.object({ mimetype: z.string().optional(), fileName: z.string().optional(), caption: z.string().optional() }).nullable(),
})

const receiveMessage = async ({ data }: { data: { payload: unknown } }) => {
  const parsed = whatsappWebIncomingPayloadSchema.safeParse(data.payload)
  if (!parsed.success) return null
  const payload = parsed.data
  const text = payload.text.trim() || (payload.messageType === "sticker" ? "[sticker]" : `[${payload.messageType} message]`)
  const message: IncomingMessage = {
    sourceId: payload.messageId,
    messageType: payload.fromSelf ? messageTypes.enum.outgoing : messageTypes.enum.incoming,
    contentType: contentTypes.enum.text,
    text,
    attachments: [],
  }
  return {
    message,
    contact: { sourceId: payload.contactJid, ...(!payload.fromSelf && payload.senderName ? { firstName: payload.senderName } : {}) },
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    occurredAt: payload.timestampMs ? new Date(payload.timestampMs) : null,
  }
}

const config: IntegrationDefinition<WhatsappWebConfig, WhatsappWebChannelAuth> = {
  name: "whatsappWeb",
  channels: { channel: { message: {
    receiveMessage,
    sendMessage: async () => { throw new SdkException("WhatsApp Web outbound messaging is not implemented yet") },
    sendFlowStep: async () => { throw new SdkException("WhatsApp Web flow sending is not implemented yet") },
  } } },
  actions: {},
  connection: {
    kind: "channel",
    strategy: "self_serve",
    multiAccount: false,
    configFields: [],
    describe: (auth) => ({ sourceId: auth.accountJid, displayName: "WhatsApp Web" }),
    verify: async () => { throw new SdkException("WhatsApp Web sessions are verified by the worker socket supervisor") },
  },
  handleRequest: () => { throw new SdkException("WhatsApp Web accounts do not use webhooks") },
  disconnect: async () => {},
}

export const integration = new Integration<IntegrationDefinition<WhatsappWebConfig, WhatsappWebChannelAuth>>(config)
