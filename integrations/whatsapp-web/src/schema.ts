import type { EncryptedData } from "@chatbotx.io/encryption"
import { z } from "zod"

/** Shape of the encrypted Baileys state; no session material is client-visible. */
export const whatsappWebEncryptedStateSchema = z.object({
  v: z.literal(1),
  kid: z.string().optional(),
  iv: z.string().min(1),
  text: z.string().min(1),
  tag: z.string().min(1),
  aad: z.string().optional(),
}) satisfies z.ZodType<EncryptedData>

export const whatsappWebAuthSchema = z.object({
  authType: z.literal("custom"),
  /** WhatsApp JID of the linked business account, without device suffix. */
  accountJid: z.string().trim().min(1),
  /** AES-GCM encrypted serialized Baileys credentials and Signal keys. */
  state: whatsappWebEncryptedStateSchema,
})
export type WhatsappWebAuthValue = z.infer<typeof whatsappWebAuthSchema>

export const whatsappWebStoredStateSchema = z.object({
  /** BufferJSON-safe JSON strings; buffers are revived by Baileys on load. */
  creds: z.string().min(1),
  keys: z.record(z.string(), z.record(z.string(), z.string())),
})
export type WhatsappWebStoredState = z.infer<typeof whatsappWebStoredStateSchema>

export type WhatsappWebProfile = {
  accountJid: string
  displayName: string
  phoneNumber: string
  avatar: string | null
}
