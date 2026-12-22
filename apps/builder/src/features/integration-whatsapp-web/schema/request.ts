import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const whatsappWebQrLoginIdRequest = z.object({
  id: z.string().trim().min(1).max(64),
})

export const whatsappWebStartQrLoginRequest = z.object({
  accountId: zodBigintAsString().optional(),
})
