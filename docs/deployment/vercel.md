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

## Persistent worker on Vercel (Daemons)

The repository now includes `apps/builder/vercel.json`, which declares the existing `worker standalone` Docker image as a Vercel Daemon. This is the preferred Vercel-native runtime for BullMQ consumers, scheduled jobs and sequence delivery: it is a continuous process that pulls work, not a request-scoped Function.

Configure the Vercel project as follows:

- Git repository: `vexus-debug/ChatbotX`.
- Root Directory: `apps/builder`.
- Enable **Include files outside the Root Directory**. The daemon's build context is the monorepo root (`../..` relative to `apps/builder/vercel.json`) because the existing worker Dockerfile uses the repository root for `turbo prune` and workspace dependency installation.
- Framework: Next.js; install command: `pnpm install --frozen-lockfile`; build command: `pnpm --filter builder build`; Node.js 24.x.
- Keep the standard Next.js output directory. Do not set the daemon root to the Next.js output directory.
- Set `WORKER_SHUTDOWN_TIMEOUT_MS=240000` in the worker's production environment. The daemon has a 300-second termination grace period so the existing worker shutdown coordinator can drain active jobs before the platform force-stops the process.
- Configure every required worker variable in the Vercel project's Production environment; Daemons inherit the project environment. Keep secrets in Vercel environment variables, never in `vercel.json`.

The daemon is deliberately configured as one 1 GiB instance in `dub1` (Dublin), matching the Supabase project's `eu-west-1` region. It uses the existing `apps/worker/docker/Dockerfile` and its default `worker standalone` command, so it retains the existing BullMQ consumers, scheduler and sequence workers. No worker source or queue semantics are replaced by this configuration.

### Vercel Daemon constraints and cost

Vercel Daemons are in public beta. They run in production (not Preview or Development), use fixed instance counts rather than autoscaling, and have ephemeral local storage. Worker state, WhatsApp credentials and job state must live in durable external services; never rely on the daemon's filesystem for session persistence.

The connected Vercel team is currently on Hobby. The Daemon beta quota is 420 GB-hours of provisioned memory per team per month. A 1 GiB instance running continuously consumes about 720 GB-hours per 30-day month and will be stopped when the quota is exhausted (approximately 17.5 days at 1 GiB). The 1 GiB setting is therefore suitable for limited development/qualification, not guaranteed 24/7 operation on Hobby. Full-month continuous service requires a plan/quota that supports the required provisioned memory; Pro usage is billed. Do not deploy the daemon until the owner has chosen the operating plan and accepted its usage cost.

### Worker operating hours and pause/resume

The worker can be stopped outside the hours it is needed without a new deployment. Vercel supports daemon scaling overrides through its REST API. For this deployment the daemon is named `worker` and runs in `dub1`:

- Pause: `PUT /v1/projects/{projectId}/daemons/worker/instances?teamId={teamId}` with JSON body `{"dub1":0}`.
- Resume: the same endpoint with JSON body `{"dub1":1}`.
- The API operation is asynchronous; confirm the resulting instance count/readiness before reporting the worker as running or stopped.

A future admin control can call this endpoint from a server-only route using a dedicated Vercel access token. Never expose the token to the browser or store it in a workspace record. Restrict the route to workspace/platform administrators, validate the configured project/team/daemon/region against server-side constants, and audit every start/stop. Vercel requires project update permission for scaling overrides.

Operating hours should be configurable in the product, with the schedule timezone explicit (default candidate: `Africa/Lagos`). Do not hardcode the user's hours until they are chosen. Start and stop automation must be idempotent and verify the target state.

Pausing the daemon pauses **all** BullMQ consumers and worker-managed listeners, not only WhatsApp. Jobs remain queued where their queue retention permits, but scheduled follow-ups, inbound WhatsApp socket delivery, retries and background automations will not execute until the worker resumes. The website remains available. Before scaling to zero, the worker must stop accepting new work and drain/close active consumers and WhatsApp sockets; on resume it must restore sessions from encrypted database state and reconnect.

Scaling overrides persist across deployments. Keep the desired deployed baseline at one instance, and use explicit `0`/`1` overrides for pause/resume; do not use a reset operation as a pause because clearing overrides restores the deployed count.

### Services that still need a Vercel-native adaptation

The worker is the first persistent process moved to Vercel. This does **not** mean every existing process can be placed in a Daemon:

- **Realtime gateway:** `apps/realtime` is an inbound uWebSockets.js server. Daemons cannot receive inbound HTTP/TCP traffic. Vercel Functions support WebSockets, but each connection closes at the Function's maximum duration (300 seconds on Hobby); clients must reconnect and all room/presence/pub-sub state must remain external. The existing uWebSockets.js gateway needs an explicit adapter/refactor before it can be replaced with a Vercel WebSocket route. Supabase Realtime is another candidate for browser-facing subscriptions, but the current custom realtime protocol must be mapped before switching.
- **JavaScript executor:** `apps/javascript-executor` is an inbound HTTP service using `isolated-vm`. It cannot run as a Daemon because it must receive requests. Evaluate a private Vercel Service/Container Function or Vercel Sandbox adapter, including native `isolated-vm` compatibility, execution timeouts and isolation, before moving it. Do not expose the executor publicly.
- **Redis:** the existing worker uses BullMQ and Redis Streams. Supabase PostgreSQL is not a Redis-compatible endpoint, so the worker still needs a Redis service (for example, a Vercel Marketplace Redis provider) unless the queue, lock, cache and stream abstractions are deliberately migrated to PostgreSQL/PGMQ. Do not silently replace BullMQ with a different queue implementation.
- **Object storage:** the existing filesystem layer depends on S3-compatible storage and public/private object semantics. Supabase Storage is not a drop-in replacement for the current ACL model. Keep the current S3-compatible provider until a bucket/policy migration is designed and tested.

Vercel Functions can serve WebSockets on all plans, but those connections are bounded by the Function's maximum duration and are not a substitute for an always-running worker. On Hobby the maximum is 300 seconds; build reconnect, resubscription and durable state recovery into any future adapter.

## Vercel-specific limits to validate

- The Builder config allows 21 MB for Next.js proxy/server-action request bodies. This is a Next.js buffering/parser setting; it does not raise Vercel's ingress limit.

The connected Vercel team currently uses the Hobby plan, whose Functions accept request bodies up to 4.5 MB. The original Facebook Marketing Messages audience import sent a File through a Server Action and could not preserve its 20 MiB limit on this plan. The Phase 3C branch now replaces that path with a direct-to-private-S3 upload; file bytes no longer pass through Vercel ingress.

Vercel has a 20 MiB request-body Public Beta for eligible Node.js functions on Pro/Enterprise with Fluid Compute, Performance (4 GB) memory, and `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`. The 20 MiB cap applies to the complete request body, including multipart framing, so it still cannot carry a full 20 MiB file plus overhead.

Do not silently lower the app's existing 20 MiB limit. The Phase 3C source change adds a workspace-scoped TemporaryFile purpose, a short-lived private presigned PUT, server-side size/ETag verification, IfMatch reads, and the existing late-PUT-aware cleanup. Audience create/append remains synchronous and outside the ordinary worker retry path so uncertain Meta outcomes are never replayed. Build, typecheck, and end-to-end validation are still required before claiming full Vercel compatibility.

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
- [ ] The Vercel Daemon builds from the monorepo root and starts `worker standalone` in `dub1`.
- [ ] The selected Vercel plan/quota supports the intended worker uptime and provisioned-memory usage.
- [ ] Queue-backed features work while the Vercel Daemon is running; shutdown drains active jobs and restart recovery is safe.
- [ ] Realtime WebSocket clients reconnect and recover state after Function duration limits; the custom gateway has been replaced or explicitly retained elsewhere.
- [ ] JavaScript executor calls reach a private, request-driven Vercel runtime with the required isolation guarantees.
- [ ] Standard uploads succeed without Vercel 413 responses.
- [ ] Facebook audience import preserves its 20 MiB file limit through the Phase 3C private-storage staging flow; build and verify object ownership, size/type, parsing, cleanup, expiry and uncertain-outcome handling.
- [ ] Production and Preview use separate secrets and data resources.
- [ ] No database migration or production deployment is run as part of this phase.

## Current status

Phase 3A/3B source preparation and Phase 3C audience staging implementation are on the feature branch. Phase 4 has begun with a Vercel Daemon declaration for the existing worker on `phase-4/vercel-native-runtime`. No Vercel project settings, credentials, deployment, live Supabase schema or live data have been changed. Phase 3 runtime/build validation was waived by the owner; the implementation is not represented as runtime-verified.
