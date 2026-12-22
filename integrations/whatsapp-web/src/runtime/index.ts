/** Worker-only Baileys runtime exports. The builder must never own WhatsApp sockets. */
export { runWhatsappWebQrLogin, WhatsappWebQrLoginError } from "./qr-login"

export { startWhatsappWebSession } from "./session"
export type { WhatsappWebSessionHandle } from "./session"
export { toWhatsappWebIncomingMessage } from "./incoming-message"
export type { WhatsappWebIncomingMessage } from "./incoming-message"
