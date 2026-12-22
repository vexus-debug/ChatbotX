import { whatsappWebQrStatuses } from "@chatbotx.io/business"
import { z } from "zod"

export const whatsappWebQrLoginResource = z.object({
  id: z.string(),
  status: whatsappWebQrStatuses,
  qr: z.string().nullable(),
  qrExpiresAt: z.string().nullable(),
  inboxId: z.string().nullable(),
  integrationId: z.string().nullable(),
  error: z.string().nullable(),
})

export const whatsappWebAccountResource = z.object({
  id: z.string(),
  inboxId: z.string(),
  accountJid: z.string(),
  name: z.string(),
  profilePictureUrl: z.string().nullable(),
  lastError: z.string().nullable(),
  lastConnectedAt: z.date().nullable(),
  status: z.string(),
  createdAt: z.date(),
})
