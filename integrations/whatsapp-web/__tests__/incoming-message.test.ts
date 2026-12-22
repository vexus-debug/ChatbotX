import { describe, expect, it } from "vitest"
import { toWhatsappWebIncomingMessage } from "../src/runtime/incoming-message"

describe("toWhatsappWebIncomingMessage", () => {
  it("normalizes direct text messages and seconds timestamps", () => {
    expect(toWhatsappWebIncomingMessage({
      key: { id: "m1", remoteJid: "2348000000000@s.whatsapp.net", fromMe: false },
      message: { extendedTextMessage: { text: "Hello" } },
      messageTimestamp: 1_700_000_000,
      pushName: "Ada",
    })).toEqual({
      messageId: "m1", contactJid: "2348000000000@s.whatsapp.net", fromSelf: false,
      senderName: "Ada", timestampMs: 1_700_000_000,  messageType: "text", text: "Hello", media: null,
    })
  })

  it("unwraps ephemeral messages and keeps own-send direction", () => {
    const result = toWhatsappWebIncomingMessage({
      key: { id: "m2", remoteJid: "2348000000000@s.whatsapp.net", fromMe: true },
      message: { ephemeralMessage: { message: { conversation: "Reply" } } },
    })
    expect(result?.fromSelf).toBe(true)
    expect(result?.senderName).toBeNull()
    expect(result?.text).toBe("Reply")
  })

  it("preserves media metadata and excludes group/status traffic", () => {
    expect(toWhatsappWebIncomingMessage({
      key: { id: "m3", remoteJid: "2348000000000@s.whatsapp.net" },
      message: { imageMessage: { mimetype: "image/jpeg", caption: "Photo" } },
    })).toMatchObject({ messageType: "image", text: "Photo", media: { mimetype: "image/jpeg" } })
    expect(toWhatsappWebIncomingMessage({
      key: { id: "m4", remoteJid: "123@g.us" }, message: { conversation: "group" },
    })).toBeNull()
    expect(toWhatsappWebIncomingMessage({
      key: { id: "m5", remoteJid: "status@broadcast" }, message: { conversation: "status" },
    })).toBeNull()
  })

  it("drops incomplete provider events", () => {
    expect(toWhatsappWebIncomingMessage({ key: { remoteJid: "234@s.whatsapp.net" }, message: { conversation: "x" } })).toBeNull()
    expect(toWhatsappWebIncomingMessage({ key: { id: "x" }, message: { conversation: "x" } })).toBeNull()
  })
})
