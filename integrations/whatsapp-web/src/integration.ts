import {
  Integration,
  type IntegrationDefinition,
  type IncomingMessage,
  contentTypes,
  messageTypes,
  ChannelError,
  ChannelErrorCategory,
  SdkException,
} from "@chatbotx.io/sdk"
import { z } from "zod"
import { enqueueWhatsappWebText, getQueueEvents, queueNames } from "@chatbotx.io/worker-config"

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
  media: z.object({ mimetype: z.string().optional(), fileName: z.string().optional(), caption: z.string().optional(), fileLength: z.number().int().nonnegative().optional(), originPath: z.string().optional(), size: z.number().int().nonnegative().optional(), fileType: z.enum(["image", "video", "audio", "file"]).optional() }).nullable(),
})

const whatsappWebStatusPayloadSchema = z.object({
  messageId: z.string().min(1),
  recipientJid: z.string().min(1),
  status: z.enum(["delivered", "read", "failed"]),
  timestamp: z.number().int().nonnegative(),
  error: z.unknown().optional(),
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
    attachments: payload.media?.originPath && payload.media.fileType ? [{
      sourceId: payload.messageId,
      fileType: payload.media.fileType,
      mimeType: payload.media.mimetype ?? "application/octet-stream",
      originPath: payload.media.originPath,
      size: payload.media.size ?? 0,
      ...(payload.media.fileName ? { name: payload.media.fileName } : {}),
      ...(payload.messageType === "image" ? { isPhotoMessage: true } : {}),
    }] : [],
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

const sendText = async (input: {
  ctx: { auth: WhatsappWebChannelAuth }
  workspaceId: string
  contact: { id: string; sourceId: string }
  text: string
  requestId: string
}) => {
  if (!input.text.trim()) {
    throw new ChannelError("WhatsApp Web text message cannot be empty", ChannelErrorCategory.PAYLOAD_INVALID)
  }
  try {
    const job = await enqueueWhatsappWebText({
      requestId: input.requestId,
      workspaceId: input.workspaceId,
      contactId: input.contact.id,
      accountJid: input.ctx.auth.accountJid,
      recipientJid: input.contact.sourceId,
      text: input.text,
      expiresAt: Date.now() + 20_000,
    })
    return await job.waitUntilFinished(
      getQueueEvents(queueNames.enum.whatsappWebSend),
      30_000,
    )
  } catch (error) {
    // A timed-out request may already have reached WhatsApp. Treat it as a
    // terminal/unknown outcome; the Redis request claim prevents blind replay.
    throw new ChannelError(
      error instanceof Error ? error.message : "WhatsApp Web send failed or its outcome is unknown",
      ChannelErrorCategory.UNKNOWN,
      { type: "whatsappWebSendOutcomeUnknown" },
    )
  }
}

const config: IntegrationDefinition<WhatsappWebConfig, WhatsappWebChannelAuth> = {
  name: "whatsappWeb",
  channels: { channel: { message: {
    receiveMessage,
    handleMessageStatus: async ({ data }) => {
      const parsed = whatsappWebStatusPayloadSchema.safeParse(data.payload)
      if (!parsed.success) return null
      const payload = parsed.data
      const message: IncomingMessage = {
        sourceId: payload.messageId,
        messageType: messageTypes.enum.outgoing,
        contentType: contentTypes.enum.text,
      }
      return {
        message,
        contact: { sourceId: payload.recipientJid },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      }
    },
    sendMessage: async ({ ctx, data }) => {
      if (data.message.contentType !== contentTypes.enum.text || data.message.attachments?.length) {
        throw new ChannelError("WhatsApp Web currently supports text messages only", ChannelErrorCategory.PAYLOAD_INVALID)
      }
      if (data.quickReplies?.length) {
        throw new ChannelError("WhatsApp Web quick replies are not supported yet", ChannelErrorCategory.PAYLOAD_INVALID)
      }
      const result = await sendText({
        ctx,
        workspaceId: data.message.workspaceId,
        contact: data.contact,
        text: data.message.text ?? "",
        requestId: data.message.id,
      })
      return { messageIds: [result.messageId], sentCount: 1 }
    },
    sendFlowStep: async ({ ctx, data }) => {
      if (data.step.stepType !== "sendText") {
        throw new ChannelError("WhatsApp Web currently supports text flow steps only", ChannelErrorCategory.PAYLOAD_INVALID)
      }
      if (data.step.buttons?.length || data.quickReplies?.length) {
        throw new ChannelError("WhatsApp Web quick replies and buttons are not supported yet", ChannelErrorCategory.PAYLOAD_INVALID)
      }
      const workspaceId = String(ctx.integrationDetail?.workspaceId ?? "")
      if (!workspaceId) throw new ChannelError("WhatsApp Web workspace context is missing", ChannelErrorCategory.PERMISSION_DENIED)
      // Sequence dispatches have a stable, per-dispatch identifier. Include it
      // so a later legitimate execution of the same flow step is not blocked
      // by an earlier execution's short-lived Redis idempotency claim.
      const sequenceDispatchId =
        data.metadata?.type === "sequenceSchedule" ? data.metadata.dispatchId : null
      const requestId = sequenceDispatchId
        ? `flow-${data.flowId}-${data.flowVersionId ?? "current"}-${data.contact.id}-${data.step.id}-${sequenceDispatchId}`
        : `flow-${data.flowId}-${data.flowVersionId ?? "current"}-${data.contact.id}-${data.step.id}`
      const result = await sendText({
        ctx,
        workspaceId,
        contact: data.contact,
        text: data.step.text,
        requestId,
      })
      return { messageIds: [result.messageId], sentCount: 1 }
    },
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
