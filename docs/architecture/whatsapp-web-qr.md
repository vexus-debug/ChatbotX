# WhatsApp Web QR integration architecture

## Decision

Add WhatsApp Web as a distinct integration provider (`whatsappWeb`) that maps to the existing `whatsapp` inbox channel. Do not replace or overload the existing Meta Cloud API `whatsapp` integration row or its OAuth credentials. This preserves current Meta Cloud API behavior while allowing the QR-based transport to be implemented and selected explicitly.

The implementation uses the MIT-licensed `@whiskeysockets/baileys` package, pinned to a reviewed stable release. It is an unofficial WhatsApp Web client, not a Meta-supported API. Product messaging must not claim it is ban-proof or officially endorsed. The worker applies a configurable per-account send interval and refuses sends to contacts marked blocked, but this is not a substitute for WhatsApp-specific consent capture, provider policy compliance or broader abuse controls.

## Existing architecture to reuse

`integrations/zalo-personal` already provides a production-style QR connection pattern inside this repository:

- QR login runs in the worker, never in a Builder request handler.
- The Builder starts a short-lived login session, polls its status and can cancel it.
- The worker publishes QR/scanned/connected/failed states through the existing Redis-backed session store.
- A successful scan creates a workspace-scoped integration and a `Connection` row.
- A listener supervisor claims distributed leases so only one worker owns an account socket at a time.
- Incoming messages are converted to the common integration payload and enqueued through the existing worker pipeline.

Use these patterns rather than creating a second queue, session protocol or connection authorization model.

## WhatsApp Web-specific requirements

1. Keep provider identity distinct: `IntegrationType = whatsappWeb`, channel type = `whatsapp`.
2. Store the Baileys auth state on a dedicated workspace-scoped integration row. Bind AES-GCM additional authenticated data to the stable integration-row ID so encrypted state cannot be copied to another integration.
3. Persist **both** `AuthenticationCreds` and every Signal key mutation. The custom `SignalKeyStore.set()` must durably write before resolving. `creds.update` must also be persisted promptly. Do not use `useMultiFileAuthState` in production: Vercel Daemon local storage is ephemeral and the library's docs recommend a custom database-backed store for production.
4. Store no QR payload or raw session material in browser local storage, logs, analytics or plaintext database columns. QR state is short-lived and workspace/user scoped.
5. The worker owns one socket per account through a distributed lease. Handle reconnectable disconnects, explicit logout, replaced sessions, duplicate workers and graceful shutdown separately.
6. Convert inbound/outbound text and media into the existing ChatbotX message abstractions. Unsupported WhatsApp Web features must fail clearly rather than pretending to support Meta templates, flows, calling, coexistence or Cloud API webhooks.
7. Keep opt-out/consent, contact identity, workspace isolation, rate limiting, idempotency and message deduplication in the shared CRM/worker pipeline.

## Delivery sequence

- 4A: integration/provider identity, encrypted Baileys auth-state store, QR login lifecycle and tests.
- 4B: dedicated database model, business service, connection/session APIs and workspace-authorized QR UI.
- 4C: worker socket supervisor, durable inbound message ingestion, outbound send adapter and reconnect handling.
- 4D: delivery/read/failure status mapping, cross-worker account pacing, inbound media download/storage, and workspace-scoped operating controls are implemented. WhatsApp-specific consent capture and real-account end-to-end tests remain release gates; outbound is text-only.
- 4E: workspace-scoped operating-hours and manual pause/resume controls are implemented for WhatsApp Web sockets. Graceful Vercel Daemon scale-to-zero remains a separate deployment-operations task.

No live database migration or deployment is part of this implementation branch. Migrations are authored and reviewed but only applied after explicit authorization.


### Media and runtime controls

- Direct-chat inbound media is downloaded through Baileys and stored in the existing channel-media object-storage prefix (`public/whatsappWeb/<workspace>/<integration>/<date>`). The queue receives only attachment metadata and the stored object path, never the media bytes. Inbound media is capped at 25 MiB; oversized files are rejected instead of being silently truncated.
- Workspace Super Admins can pause/resume WhatsApp Web session processing and configure a daily start/end window plus an IANA timezone from the WhatsApp Web settings page. Paused/out-of-window sessions are closed by the supervisor and restored automatically when the window opens. Outbound sends are also gated, so an already-open socket cannot bypass the pause/window.
- These controls pause the WhatsApp Web sockets, not the entire Vercel Daemon process. Other worker queues continue running. Queue-wide daemon scale-to-zero remains a separate Vercel operational action.
- WhatsApp Web consent is stored separately from SMS and Meta WhatsApp preferences. Existing contacts default to opted out; workspace API clients can explicitly grant or revoke consent, and the worker rechecks it immediately before dispatch.


## WhatsApp Web contact consent

WhatsApp Web messaging consent is stored independently from SMS and Meta WhatsApp preferences. Existing contacts and newly created contacts default to opted out. The worker re-reads this value immediately before dispatch and fails closed when consent is absent, so queued messages cannot bypass a later revocation.

Workspace-token clients can grant or revoke consent through `PATCH /v1/contacts/{identifier}` using `whatsappWebOptIn: "true"` or `whatsappWebOptIn: "false"`. The consent writer records the timestamp, source and an audit log entry; generic contact updates cannot write these fields. Do not infer WhatsApp Web permission from an SMS opt-in, a Meta WhatsApp opt-in, an imported phone number, or an existing conversation.
