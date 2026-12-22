import { z } from "zod"

export const queueNames = z.enum([
  "integration",
  "chat",
  "aiAgent",
  "heavy",
  "schedule",
  "trigger",
  "webhook",
  "default",
  "sequenceScheduler",
  "broadcast",
  "quota",
  "notification",
  "callTranscription",
  "profileSnapshot",
  "whatsappVoipSignaling",
  "whatsappWebSend",
  "low",
  "leaderboard",
  "marketingMessage",
  "template",
  "contactInfoCapture",
  "postPublish",
  "channelPostExport",
  "temporaryFileDelivery",
  "postStudio",
  "mediaNormalize",
])

export type QueueName = z.infer<typeof queueNames>
