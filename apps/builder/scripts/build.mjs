import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { spawnSync } from "node:child_process"

const rootEnvPath = resolve(import.meta.dirname, "../../../.env")
const hasRootEnv = existsSync(rootEnvPath)

if (!hasRootEnv && !process.env.NEXT_PUBLIC_BUILDER_URL) {
  throw new Error(
    "NEXT_PUBLIC_BUILDER_URL must be configured in the Vercel environment before building.",
  )
}

const args = hasRootEnv
  ? ["exec", "dotenv", "-v", "SKIP_ENV_CHECK=true", "-e", "../../.env", "--", "next", "build"]
  : ["exec", "next", "build"]

const result = spawnSync("pnpm", args, {
  stdio: "inherit",
  env: {
    ...process.env,
    SKIP_ENV_CHECK: "true",
  },
})

if (result.error) throw result.error
process.exitCode = result.status ?? 1
