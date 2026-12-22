# Deploying the Builder to Vercel

This guide covers the Next.js web application only. It does not attempt to run ChatbotX's permanent workers or socket servers inside Vercel Functions.

## Repository and project settings

Create a Vercel project connected to this repository with:

- **Framework preset:** Next.js
- **Root Directory:** `apps/builder`
- **Include files outside the Root Directory:** enabled (the Builder imports workspace packages and reads the root lockfile/configuration).
- **Node.js:** 24.x
- **Install command:** use Vercel's detected pnpm workspace install; do not replace it with an isolated npm install.
- **Build command:** `pnpm --filter builder build`
- **Output directory:** leave the Next.js default; do not set a custom output directory.

The repository is a pnpm workspace. The root package supports Node.js 24.x or 26.x; select Node.js 24.x in the Vercel project for the initial rollout. The Builder build script supports both environments: it loads the repository-root `.env` for an existing local checkout, and uses the Vercel-provided environment when that file is absent. Vercel builds require `NEXT_PUBLIC_BUILDER_URL` to be configured.

Do not add GitHub Actions as a deployment dependency. Vercel's Git integration can build Preview deployments from branches and Production deployments from the configured production branch.

## Builder environment

Configure values in Vercel Project Settings Ã¢ÂÂ Environment Variables. Use separate credentials and URLs for Preview and Production.

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_BUILDER_URL` | Canonical public HTTPS URL of the Builder deployment. Required at build time. |
| `BETTER_AUTH_URL` | Canonical public HTTPS URL used by Better Auth callbacks and links; normally the same origin as the Builder. |
| `BETTER_AUTH_SECRET` | Unique high-entropy secret, at least 32 characters. |
| `NEXT_PUBLIC_EDITION` | Set to `community` for this MIT/community deployment. Do not enable commercial editions or commercial-only code. |
| `DATABASE_URL` | Supabase PostgreSQL connection string. Use the Supavisor transaction pooler for Builder/serverless traffic; require TLS. |
| `DATABASE_POOL_MAX` | Set to `1` per warm Vercel function instance initially; validate aggregate connections under expected concurrency. |
| `REDIS_URL` | Reachable managed Redis endpoint for queues/cache access. Vercel does not host Redis. |
| `REALTIME_BROADCAST_SECRET` | Shared secret (at least 32 characters) used to authenticate realtime presence/broadcast operations. Set the matching value on the realtime service. |
| `ENCRYPTION_KEY` | Unique 32-byte hex key for application secrets at rest. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT` | Existing S3-compatible object storage configuration. Keep public and private object ACL semantics intact. |
| `SMTP_SERVER` | Production SMTP URL. The code has a localhost development default; override it in hosted environments. |
| `SMTP_FROM` | Required sender identity/address used for outgoing mail. |
| `NEXT_PUBLIC_STORAGE_URL` | Public storage origin if it differs from the default Builder `/storage` route. |

The exact required variables are also validated by the application schemas in `apps/builder/src/env.ts` and the shared database, mail and realtime key schemas. Use the root `.env.example` as the inventory, not as a source of production values. It contains development placeholders; never copy its sample secrets into Vercel.

### Database connection profile

- Builder: Supabase transaction pooler, TLS required, no session-level state or named prepared statements.
- Worker: direct PostgreSQL connection where available, otherwise the Supabase session pooler.
- Migration runner: direct/session-capable connection, never the transaction pooler.
- Keep the pool sizes across Builder instances and worker replicas within the Supabase connection budget.

The application still uses its existing external S3-compatible storage abstraction. Supabase Storage is not a drop-in replacement for the current single-bucket object ACL model; do not change `S3_ENDPOINT` to Supabase Storage without implementing and testing separate public/private storage semantics.

## Services that must stay outside Vercel Functions

These processes are long-running or depend on persistent sockets/isolated execution. Deploy them as persistent container services (Railway or another container host), using the existing Dockerfiles and their documented startup commands:

| Service | Repository path | Why it is separate |
| --- | --- | --- |
| Worker | `apps/worker/docker/Dockerfile` | BullMQ consumers, Redis Streams, sequence scheduling, webhook processing and scheduled jobs must remain running. |
| Realtime gateway | `apps/realtime/docker/Dockerfile` | The uWebSockets.js gateway is a persistent socket server, not a request-scoped function. |
| JavaScript executor | `apps/javascript-executor/docker/Dockerfile` | Uses `isolated-vm` and a dedicated process boundary; keep it private on an internal network. |

Configure the same Redis topology and compatible database/storage credentials across the services that need them. The Worker also needs the mail sender/transport values and the shared realtime secret where those features are enabled. Set `JAVASCRIPT_EXECUTOR_URL` and a unique `JAVASCRIPT_EXECUTOR_TOKEN` on the Worker; set the matching token on the executor. Never expose the executor publicly. Configure the realtime public URL/proxy and the internal service URL in the appropriate Builder/Worker environment before enabling those features.

Do not attempt to run `worker all`, the realtime gateway, or the JavaScript executor as Vercel Cron Jobs or ordinary Route Handlers. Cron invocations are bounded requests and are not a substitute for queue consumers.

## Vercel-specific limits to validate

- The Builder config allows 21 MB for Next.js proxy/server-action request bodies. This is a Next.js buffering/parser setting; it does not raise Vercel's ingress limit.

The connected Vercel team currently uses the Hobby plan, whose Functions accept request bodies up to 4.5 MB. The app's Facebook Marketing Messages audience import currently sends a File through a Server Action and allows files up to 20 MiB. That path therefore cannot preserve its advertised maximum on this Hobby deployment.

Vercel has a 20 MiB request-body Public Beta for eligible Node.js functions on Pro/Enterprise with Fluid Compute, Performance (4 GB) memory, and `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`. The 20 MiB cap applies to the complete request body, including multipart framing, so it still cannot carry a full 20 MiB file plus overhead.

Do not silently lower the app's existing 20 MiB limit. Before claiming full Vercel compatibility, move this audience import to a direct-to-private-S3 upload flow: authorize the upload server-side, issue a short-lived scoped upload URL, verify the staged object's size/type/ownership on the server, parse and hash it server-side, then delete the staged object on success, failure, and expiry. The current generic presigned-upload endpoint is not automatically suitable: its existing namespace and File lifecycle were designed for other upload types, and the audience file contains personal data. Do not use a public-read object path for it.

Other existing large-file uploads already use the presigned S3 flow and should remain direct-to-storage rather than proxying bytes through Vercel.
- Vercel Functions have a read-only filesystem apart from temporary `/tmp` storage. Do not rely on persistent local files.
- Check function duration, memory, bundle size, response-size and region limits against real routes and payloads. Place functions in a region with low latency to the Supabase project.
- `output: "standalone"` and the existing tracing configuration are retained for the Docker deployment. Verify the actual Vercel build output and traced workspace dependencies before treating the deployment as ready.

## Phase 3 acceptance checklist

- [ ] Vercel Preview build completes from the workspace root with no repository-root `.env` file.
- [ ] Production build completes with the same source and production-scoped environment variables.
- [ ] Authentication callbacks, email links, OAuth redirects and public-origin detection use the deployed HTTPS domain.
- [ ] Builder can connect to Supabase through the transaction pooler without session-state/prepared-statement failures.
- [ ] Builder can reach Redis and S3-compatible storage; public/private media access remains correct.
- [ ] Queue-backed features work while Worker services remain continuously available on the container host.
- [ ] Realtime connections and executor calls reach their private/persistent services.
- [ ] Standard uploads succeed without Vercel 413 responses.
- [ ] Facebook audience import preserves its 20 MiB file limit through an authorized private-storage staging flow; verify object ownership, size/type, parsing, cleanup and expiry. (Known blocker on the current Hobby plan until implemented.)
- [ ] Production and Preview use separate secrets and data resources.
- [ ] No database migration or production deployment is run as part of this phase.

## Current status

Source-level Vercel preparation only. No Vercel project settings, credentials, deployment, Supabase schema or live data have been changed. Runtime/build validation still requires a local checkout or a Vercel Preview environment with the required variables and services configured.
