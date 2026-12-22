import { encryptUtils } from "@chatbotx.io/encryption"
import { describe, expect, it } from "vitest"
import { createWhatsappWebAuthState } from "../src/lib/auth-state"

describe("WhatsApp Web durable auth state", () => {
  it("persists Signal key mutations encrypted and restores them", async () => {
    let encrypted: Awaited<ReturnType<typeof encryptUtils.encryptObject>> | null = null
    const saveEncryptedState = async (value: typeof encrypted & {}) => {
      encrypted = value
    }
    const first = await createWhatsappWebAuthState({
      accountKey: "integration-row-1",
      saveEncryptedState,
    })
    await first.state.keys.set({ session: { "contact.1": new Uint8Array([1, 2, 3]) } })
    await first.flush()
    expect(encrypted).not.toBeNull()

    const second = await createWhatsappWebAuthState({
      accountKey: "integration-row-1",
      encryptedState: encrypted,
      saveEncryptedState,
    })
    const restored = await second.state.keys.get("session", ["contact.1"])
    expect([...restored["contact.1"]]).toEqual([1, 2, 3])
  })

  it("binds the encrypted session to its WhatsApp account", async () => {
    let encrypted: Awaited<ReturnType<typeof encryptUtils.encryptObject>> | null = null
    const first = await createWhatsappWebAuthState({
      accountKey: "integration-row-1",
      saveEncryptedState: async (value) => { encrypted = value },
    })
    await first.flush()
    await expect(createWhatsappWebAuthState({
      accountKey: "integration-row-2",
      encryptedState: encrypted,
      saveEncryptedState: async () => undefined,
    })).rejects.toThrow()
  })
})


describe("WhatsApp Web auth-state failure handling", () => {
  it("clears Signal keys without resetting account credentials", async () => {
    let encrypted: Awaited<ReturnType<typeof encryptUtils.encryptObject>> | null = null
    const auth = await createWhatsappWebAuthState({
      accountKey: "integration-row-clear",
      saveEncryptedState: async (value) => { encrypted = value },
    })
    const credsBefore = JSON.stringify(auth.state.creds)
    await auth.state.keys.set({ session: { "contact.2": new Uint8Array([4, 5]) } })
    await auth.state.keys.clear?.()
    expect(JSON.stringify(auth.state.creds)).toBe(credsBefore)
    expect(await auth.state.keys.get("session", ["contact.2"])).toEqual({})
    expect(encrypted).not.toBeNull()
  })

  it("fails closed after a durable write fails", async () => {
    const failure = new Error("database unavailable")
    const auth = await createWhatsappWebAuthState({
      accountKey: "integration-row-failure",
      saveEncryptedState: async () => { throw failure },
    })
    await expect(auth.state.keys.set({ session: { "contact.3": new Uint8Array([9]) } })).rejects.toBe(failure)
    await expect(auth.flush()).rejects.toBe(failure)
  })
})
