import { Queue, type Job } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

export const WhatsappWebSendJobAction = "sendWhatsappWebText" as const

export type WhatsappWebSendJobData = {
  type: typeof WhatsappWebSendJobAction
  data: {
    requestId: string
    workspaceId: string
    contactId: string
    accountJid: string
    recipientJid: string
    text: string
    expiresAt: number
  }
}

export type WhatsappWebSendJobResult = { messageId: string }

export const whatsappWebSendQueue: Queue<WhatsappWebSendJobData, WhatsappWebSendJobResult> = isNoRedisEnv()
  ? (fakeQueue as unknown as Queue<WhatsappWebSendJobData, WhatsappWebSendJobResult>)
  : new Queue<WhatsappWebSendJobData, WhatsappWebSendJobResult>(queueNames.enum.whatsappWebSend, {
      connection: getQueueConnection(queueNames.enum.whatsappWebSend),
      defaultJobOptions,
    })

export const enqueueWhatsappWebText = (data: WhatsappWebSendJobData["data"]): Promise<Job<WhatsappWebSendJobData, WhatsappWebSendJobResult>> =>
  whatsappWebSendQueue.add(
    WhatsappWebSendJobAction,
    { type: WhatsappWebSendJobAction, data },
    {
      jobId: `wa-web-send-${data.requestId}`.replaceAll(":", "-"),
      attempts: 1,
      removeOnComplete: { age: 60, count: 1000 },
      removeOnFail: { age: 24 * 60 * 60, count: 5000 },
    },
  )
