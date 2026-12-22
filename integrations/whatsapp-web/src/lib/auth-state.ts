import { encryptUtils } from "@chatbotx.io/encryption"
import {
  BufferJSON,
  initAuthCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore,
} from "@whiskeysockets/baileys"
import {
  type WhatsappWebStoredState,
  whatsappWebStoredStateSchema,
} from "../schema"

const authAad = (accountKey: string): string => `whatsappWeb:${accountKey}`

type PersistedState = {
  creds: string
  keys: Map<string, Map<string, string>>
}

export type WhatsappWebAuthStateStore = {
  state: AuthenticationState
  /** Persists the latest credentials and Signal keys. */
  flush: () => Promise<void>
}

/**
 * Database-backed Baileys auth state. The caller supplies a durable encrypted
 * blob writer (normally a workspace-scoped integration row update). Every
 * Signal key mutation is persisted before `keys.set` resolves; local disk is
 * deliberately not used because Vercel worker storage is ephemeral.
 */
export const createWhatsappWebAuthState = async (input: {
  /** Stable integration-row id; available before the QR reveals the phone JID. */
  accountKey: string
  encryptedState?: Awaited<ReturnType<typeof encryptUtils.encryptObject>> | null
  saveEncryptedState: (
    encrypted: Awaited<ReturnType<typeof encryptUtils.encryptObject>>,
  ) => Promise<void>
}): Promise<WhatsappWebAuthStateStore> => {
  const loaded = input.encryptedState
    ? await encryptUtils.decryptObject(
        input.encryptedState,
        whatsappWebStoredStateSchema,
        authAad(input.accountKey),
      )
    : null
  const keys = new Map<string, Map<string, string>>()
  for (const [type, values] of Object.entries(loaded?.keys ?? {})) {
    keys.set(type, new Map(Object.entries(values)))
  }

  const persisted: PersistedState = {
    creds: loaded?.creds ?? JSON.stringify(initAuthCreds(), BufferJSON.replacer),
    keys,
  }
  let writes = Promise.resolve()
  let writeFailed = false
  let writeFailure: unknown
  let state: AuthenticationState
  const persist = (): Promise<void> => {
    const next = writes.then(async () => {
      if (writeFailed) throw writeFailure
      persisted.creds = JSON.stringify(state.creds, BufferJSON.replacer)
      const snapshot: WhatsappWebStoredState = {
        creds: persisted.creds,
        keys: Object.fromEntries(
          [...persisted.keys.entries()].map(([type, values]) => [
            type,
            Object.fromEntries(values),
          ]),
        ),
      }
      const encrypted = await encryptUtils.encryptObject(
        whatsappWebStoredStateSchema.parse(snapshot),
        authAad(input.accountKey),
      )
      await input.saveEncryptedState(encrypted)
    })
    writes = next.catch((error: unknown) => {
      if (!writeFailed) writeFailure = error
      writeFailed = true
    })
    return next
  }

  const keyStore: SignalKeyStore = {
    get: async <T extends keyof SignalDataTypeMap>(
      type: T,
      ids: string[],
    ): Promise<{ [id: string]: SignalDataTypeMap[T] }> => {
      const values = persisted.keys.get(type) ?? new Map<string, string>()
      const result: Record<string, SignalDataTypeMap[T]> = {}
      for (const id of ids) {
        const raw = values.get(id)
        if (raw !== undefined) {
          result[id] = JSON.parse(raw, BufferJSON.reviver) as SignalDataTypeMap[T]
        }
      }
      return result
    },
    set: async (data: SignalDataSet): Promise<void> => {
      for (const [type, values] of Object.entries(data)) {
        if (!values) continue
        const bucket = persisted.keys.get(type) ?? new Map<string, string>()
        for (const [id, value] of Object.entries(values)) {
          if (value === null) bucket.delete(id)
          else bucket.set(id, JSON.stringify(value, BufferJSON.replacer))
        }
        if (bucket.size === 0) persisted.keys.delete(type)
        else persisted.keys.set(type, bucket)
      }
      await persist()
    },
    clear: async () => {
      persisted.keys.clear()
      await persist()
    },
  }

  const creds = JSON.parse(persisted.creds, BufferJSON.reviver)
  state = { creds, keys: keyStore }
  return {
    state,
    flush: persist,
  }
}

