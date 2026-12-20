import type { PlatformAiCatalog } from "@chatbotx.io/business/ai-platform/client"
import type {
  PlatformAiPricing,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import { vi } from "vitest"

const resolvePlatformGrant = vi.hoisted(() => vi.fn())

export { resolvePlatformGrant }

vi.mock("@chatbotx.io/business/ai-platform/runtime", async () => {
  const client = await import("@chatbotx.io/business/ai-platform/client")
  return {
    ...client,
    resolvePlatformGrant,
    aiPlatformCreditService: { assertCanStart: vi.fn(), charge: vi.fn() },
  }
})

export const billing = () => ({
  assertCanStart: vi.fn().mockResolvedValue(undefined),
  charge: vi.fn().mockResolvedValue(undefined),
})

export const grantFor =
  (catalog: PlatformAiCatalog, pricing: PlatformAiPricing) =>
  (provider: PlatformAiProvider, models: string[]) => {
    const value = {
      workspaceId: "ws-1",
      ownerId: "a",
      tenantId: "1",
      provider,
      markupBps: 3000,
      free: false,
      models: models.map((model) => ({ model, pricing })),
      modelEntries: [],
      defaultModels: {},
      catalog,
    }
    Object.defineProperty(value, "apiKey", { value: "sk-test" })
    return value
  }
