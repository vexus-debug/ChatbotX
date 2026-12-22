# MIT Migration Reference Inventory â Phase 1B

Date: 2026-12-22
Repository: vexus-debug/ChatbotX
Branch: feat/whatsapp-qr-pairing
Scope: read-only source reference inventory; no runtime or database changes

## Executive result

The source-level inventory confirms that the commercial tenant model is coupled to identity, workspace ownership, invitations, template distribution, integration credentials, user/workspace tokens and deletion lifecycle jobs.

The proposed MIT baseline must replace the tenant boundary with a newly authored Organization boundary and preserve workspace-level authorization. The new customer entity must not be called `Account`: the existing `Account` table is Better Auth's provider-identity/credential table.

A row-level data inventory has **not** been run. The connected Supabase accounts expose several projects, but none is named ChatbotX. Selecting the similarly named `Openconector` project would be an unsupported assumption. No database project was queried or modified.

## 1. Identity and provider-account references

| Source | Confirmed behaviour | Migration implication |
|---|---|---|
| `packages/database/src/schema/auth-user.ts` | User has non-null tenantId, root-tenant default, FK to restricted Tenant and unique email+tenantId index. | New global identity design changes uniqueness semantics. Existing duplicate normalized emails across tenants need explicit review. |
| `packages/database/src/schema/auth-account.ts` | Better Auth Account stores providerId/accountId and credentials, has tenantId, and indexes providerId+accountId+tenantId. | Keep this provider-identity table distinct from the new Organization entity. Existing provider identity duplicates across tenants cannot be automatically merged. |
| `packages/auth/src/server.ts` | Adapter scopes user-by-email and social account-by-provider identity to current tenant; owner fallback resolves the reseller owner in root tenant; inserts stamp tenantId. | Replacing the adapter is a core auth migration, not a schema-only change. Callback, account-linking, user creation and owner fallback require replacement tests. |
| `packages/auth/src/tenant-context.ts` | AsyncLocalStorage tenant context; request hostname/custom-domain mapping; OAuth callback tenant restoration; root fallback. | Remove host-to-tenant authority in the MIT baseline. Organization selection must derive from verified user memberships, not arbitrary host/header values. |
| `packages/database/src/repositories/user/repository.ts` | Email lookup requires email+tenantId; sub-account deletion sweeps are tenant-keyset paged. | Replace scoped lookup and deletion sweep deliberately; retain safe paging and explicit duplicate handling. |
| `packages/auth/src/provisioning.ts` and `signup-gate.ts` | Reseller provisioning, per-tenant email idempotency, tenant plan gate, sub-account quota reservation and tenant-specific signup disablement. | Reseller provisioning and commercial plan/quota gates are excluded from the first MIT baseline. General signup and invitation flows need independently designed replacements. |

## 2. Workspace ownership and membership

| Source | Confirmed behaviour | Migration implication |
|---|---|---|
| `packages/database/src/schema/workspace.ts` | Workspace has ownerId and non-null tenantId. Comment states tenant stamp is owner-derived and host-independent; tenantId indexed. | Each workspace must map to exactly one Organization. Owner/legacy tenant mismatch must be reported, not silently fixed. |
| `packages/business/src/workspace/service.ts` | Workspace creation resolves tenant using owner plus trusted host tenant; owner can have root/platform workspaces and reseller-tenant workspaces. Purge reconciliation keys owner+tenant. | OwnerId-only replacement is unsafe. Remove reseller/host routing but preserve explicit workspace ownership and deletion safeguards. |
| `packages/database/src/repositories/workspace/repository.ts` | Workspace lookups include owner and optional tenant filters; row locks and purge fences coordinate child writes. | Preserve transaction locking, workspace-level scoping and purge fencing independently of tenant. |
| `packages/database/src/schema/workspace-member.ts` | Membership rows bind workspaceId+userId and store role, permissions and notification settings. | Retain workspace roles/permissions; add OrganizationMembership as a separate parent authorization layer. |
| `packages/business/src/workspace-member/service.ts` | Membership removal invalidates caches and revokes realtime access; account deletion removes all user memberships. | Membership revocation and cache/realtime invalidation must remain immediate in new authorization paths. |

## 3. Invitations

| Source | Confirmed behaviour | Migration implication |
|---|---|---|
| `packages/database/src/schema/auth-invitation.ts` | Invitation stores unique code, permissions, expiry, nullable workspaceId and invitedBy user. No tenantId or invitee email column is present in this schema. | Active invitation scope is currently derived from workspace and inviter; no independent tenant field is persisted here. |
| `packages/business/src/invitation/service.ts` | Invitation without workspace is inactive; lookup loads workspace and checks its serving tenant against request tenant; invitation code is 128-bit random base64url. | Require workspace-bound active invitations. Derive Organization through the workspace; do not trust a caller-supplied Organization ID. Preserve high-entropy code, expiry and cross-boundary rejection. |
| `packages/database/src/repositories/invitation/repository.ts` | Repository lookup is by invitation code. | Add explicit status/revocation/email binding only if required by the new invitation workflow; preserve unique token lookup. |

## 4. API tokens and credential ownership

| Source | Confirmed behaviour | Migration implication |
|---|---|---|
| `packages/database/src/schema/workspace-api-token.ts` | Tokens belong to one workspace, store SHA-256 hash, optional allow-list scopes, permission and encrypted default token bound with workspace AAD. | Preserve workspace-bound token scope, hashing, encryption and revocation. Rebind AAD only through a controlled secret migration if workspace IDs change (prefer preserving IDs). |
| `packages/business/src/workspace-api-token/service.ts` | Resolves workspace from token hash and invalidates cache on revocation. | Keep token->workspace resolution server-side and revalidate workspace status. |
| `packages/database/src/schema/account-api-token.ts` | Separate user-owned token with explicit scopes; comment says use requires x-workspace-id and ownership of that workspace. | Preserve as a user-owned token only if the MIT product needs it; every request must verify the user owns or is authorized for the selected workspace. |
| `packages/database/src/repositories/account-api-token/repository.ts` | Tokens list/count/delete by user; deletion is user-scoped. | User deletion must revoke all associated tokens. Do not silently convert user tokens to organization tokens. |
| `packages/business/src/platform-credential/service.ts` | Supports user-owned credentials and platform-global credentials; user credentials may delegate to platform fallback. | Platform-global super-admin credentials are excluded from the first MIT baseline. Required provider credentials must have explicit Organization/Workspace ownership and no cross-customer fallback. |
| `packages/database/src/repositories/integration-whatsapp/repository.ts` | WhatsApp integration rows are workspace-scoped, but provider-account routing can resolve credentials to reseller tenant owner rather than workspace owner; repository joins restricted Tenant and platform credential data. | Replace reseller credential-owner logic with explicit workspace/organization credential ownership. Remove restricted tenant/platform joins from MIT runtime. |

## 5. Templates and store

| Source | Confirmed behaviour | Migration implication |
|---|---|---|
| `packages/database/src/schema/template.ts` | Template stores workspaceId and tenantId publisher stamp. | Template ownership must map to its source workspace/Organization; preserve workspace ID where possible. |
| `packages/business/src/template/tenant-gate.ts` | Same-tenant templates and root/platform templates are installable; other tenant templates are denied. | Replace with private vs explicitly published sharing. Do not infer public publication from old root-tenant status. |
| `packages/business/src/template/installability.ts` | Checks live share, disallows install into source workspace, compares template tenant with target workspace tenant and validates payload/categories. | Preserve source-workspace, share-expiry and payload validation; replace tenant comparison with Organization/publication authorization. |
| `packages/database/src/schema/template-store.ts` and `packages/business/src/template/store.service.ts` | Store categories/listings are tenant-owned, unique and locked/versioned per tenant; listing status checks template tenant. | Commercial tenant store is excluded. Any future public catalogue needs an independently designed publication/moderation model. |

## 6. Deletion and lifecycle references

| Source | Confirmed behaviour | Migration implication |
|---|---|---|
| `packages/business/src/user/service.ts` | User deletion resolves reseller tenant, suspends tenant, schedules tenant sub-account deletions, removes sessions/tokens/OAuth state and memberships, and blocks purge while tenant dependents remain. | Separate global-user deletion from Organization membership removal. Deleting a user must not automatically delete an Organization with other members. |
| `packages/business/src/workspace/service.ts` | Workspace deletion is scheduled, fenced, batched, tears down integrations/files/analytics, and reconciles quotas by owner+tenant. | Preserve staged deletion, purge fences, idempotent cleanup and workspace-specific teardown; remove quota reconciliation or replace it with MIT-owned counters only if needed. |
| `packages/business/src/workspace-lifecycle/service.ts` | Heavy data purge operates by workspaceId and specialized provider cleanup. | This workspace-level cleanup is reusable in concept, but every child table/job must be checked for tenant-specific assumptions. |

## 7. Cross-cutting runtime references still requiring exhaustive search

The following surfaces are identified but this pass has not claimed a complete file-by-file inventory of every consumer:

- Builder route middleware and server actions that resolve workspace access or tenant context.
- OAuth callback routes, integration credential callbacks and MCP credential routes.
- Worker consumers, scheduled tenant/sub-account/quota reconciliation jobs and deletion jobs.
- Realtime subscription and support-access paths.
- Audit and support-access records.
- Storage object ownership and signed URL issuance.
- Remaining `tenantId`, `ROOT_TENANT_ID`, `tenantModel` and enterprise package imports across all runtime entry points.

GitHub code search became rate-limited during this pass. The inventory therefore relies on targeted file reads and previously recorded search findings; it is not presented as a complete static dependency graph. A local checkout and automated import graph scan will be required before runtime edits.

## 8. Supabase project selection and data inventory status

The connected Supabase accounts were enumerated read-only. They expose projects named:

- Spa1
- Openconector
- VistaDentalcare
- Thig
- composio
- Green
- Clinexus
- Inductance

No project was named ChatbotX. The Openconector project name is not sufficient evidence that it is the target database for this WhatsApp CRM. No project schema or row data was queried, and no database was modified.

A true row-level inventory remains pending identification of the correct project. Once identified, the read-only inventory should count and classify:

- distinct tenant IDs and tenant lifecycle states;
- users per tenant, duplicate normalized emails and provider identity collisions;
- workspaces by tenant and owner-tenant mismatch;
- templates and store listings by tenant/publication state;
- invitations by workspace, expiry and status;
- workspace/user API tokens and credential owner type;
- WhatsApp integrations and credential-owner resolution;
- pending user/workspace deletions and tenant-dependent scheduled jobs.

Do not run the inventory against Clinexus, VistaDentalcare or another similarly named project. Do not run migrations or write queries.

## 9. Phase 1B outcome and next gate

Completed:
- Read-only inspection of the main identity, provider-account, tenant-context, workspace, membership, invitation, token, credential, WhatsApp integration, template and deletion paths.
- Corrected the design naming collision: customer Organization is distinct from Better Auth Account.
- Identified the source-level migration blockers and separated workspace-owned, user-owned and platform-global credentials.

Not completed:
- Exhaustive repository-wide import/call graph.
- Row-level counts and duplicate/ownership mismatch inventory, because the target Supabase project is not identified.
- Disposable-database migration rehearsal and security tests.

Next gate: identify the Supabase project intended for this ChatbotX CRM, then run read-only inventory queries only. No live database writes, schema changes, deployment, merge or pull request were performed.

## 10. Confirmed WhatsApp marketing Supabase project inventory

The user identified the Supabase project named **WhatsApp marketing** as the database intended for this ChatbotX-based WhatsApp CRM. The connected Openconector Supabase account confirmed:

- Project ref: `hmlhxgghcdgqscsxagaf`
- Region: `eu-west-1`
- PostgreSQL engine/version: PostgreSQL 17 (17.12.0.010)
- Project status: `ACTIVE_HEALTHY`
- Project created: 2026-12-22

A read-only database introspection query was then run against this exact project. Results:

- No application tables exist in the `public` schema.
- No public-schema RLS policies or public tables with RLS enabled were found.
- The only public-schema function returned was `rls_auto_enable()`.
- Installed extensions reported: `pg_stat_statements`, `pgcrypto`, `plpgsql`, `supabase_vault`, and `uuid-ossp`.
- The database contains Supabase-managed schemas and tables (including `auth`, `realtime`, `storage`, and `vault`); these are platform-managed and are not evidence of ChatbotX application schema.

This is consistent with a newly created, not-yet-initialized application database. The earlier source-level inventory therefore remains the authoritative description of ChatbotX's intended schema; there is currently no deployed ChatbotX application schema to compare against it. No application rows were queried, and no database objects or data were modified.

The project selection blocker is resolved. The next safe work is a local disposable-database migration rehearsal and exhaustive source import/call-graph scan. Do not apply ChatbotX migrations to the live WhatsApp marketing project until a separately approved deployment/migration step.

## 11. Runtime entry-point and package-barrel boundary findings

A further targeted pass inspected the builder proxy, request-tenant resolver, workspace authorization middleware, API router entry points, worker startup, realtime workspace socket, and package barrels. This narrows the remaining migration work but does not replace the exhaustive import/call-graph scan.

### Request and tenant resolution

- `apps/builder/src/proxy.ts` performs portal rewrites, public-route handling and Better Auth session checks, then attaches `x-url` and `x-domain` derived from the public request host.
- `apps/builder/src/lib/tenant/request-tenant.ts` resolves the host domain server-side to a tenant and explicitly avoids accepting a tenant ID from the client. Workspace visibility is currently host/tenant equality, with a support-session exception on the root host.
- `packages/auth/src/tenant-context.ts` binds tenant context using a process-wide `AsyncLocalStorage`, defaults missing context to `ROOT_TENANT_ID`, resolves active custom domains, and restores OAuth tenant context from callback state.
- `apps/builder/src/middlewares/auth.ts` resolves real workspace membership and workspace access, applies host/tenant visibility, deletion and owner access gates, then attaches workspace/member context.

Migration implications:
- The MIT baseline should remove host-selected customer tenancy, reseller fallback and root-tenant defaults. Organization context must be resolved from authenticated membership and a selected workspace, with server-side authorization on every request.
- The public-host header boundary must be preserved as a trusted reverse-proxy concern only; it must never become an organization authorization credential.
- Workspace membership and permission checks are reusable concepts, but must be checked against an explicit Organization-to-Workspace ownership relationship.

### Builder/API and worker/realtime entry points

- `apps/builder/src/routers/index.ts` uses lazy feature routers. It includes an enterprise inbox-team router and platform-credential APIs among otherwise standard product APIs. The lazy imports mean enterprise dependencies can be pulled into runtime only when those routes are reached, so static scans must inspect lazy imports as well as eager imports.
- `apps/builder/src/routers/public.ts` directly imports an enterprise inbox-team public router. This is a direct commercial-boundary leak into the public API router and must be excluded or independently reimplemented before claiming a clean MIT runtime.
- `apps/builder/src/app/api/[[...rest]]/route.ts` serves a deliberately limited public router; private session-authenticated procedures are routed separately. Preserve this public/private API boundary during migration.
- `apps/worker/src/core.ts` imports queue consumers across product domains. `apps/worker/src/standalone.ts` additionally starts schedule and sequence workers. Worker imports therefore need a full transitive dependency scan, including queue processors and scheduled tenant/quota/deletion jobs.
- `apps/realtime/src/gateway-workspace-socket.ts` verifies a workspace member connect token, checks revocation and activates a workspace stream. The socket path is workspace-scoped, but must be retested against Organization membership revocation and cross-organization isolation after the tenancy replacement.

### Package barrels and database compatibility

- `packages/database/src/schema/index.ts` re-exports `./enterprise`, whose barrel exports audit-log, custom-domain, deployment-quota, deployment-usage-period, instance-setting, license, platform-admin, tenant, tenant-default-template, tenant-help-item, user-quota and workspace-usage schemas. Importing the general schema barrel therefore exposes restricted schema modules to otherwise MIT code.
- `packages/business/src/index.ts` re-exports `./enterprise` and exposes enterprise predicates `isCloud` and `isEnterprise`. The enterprise business barrel itself exports billing, custom-domain, inbox-team, license, tenant and tenant-help-item services.
- `packages/database/package.json` has explicit export paths for tenant, license, deployment-quota and instance-setting repositories. `packages/business/package.json` similarly exposes custom-domain, license and platform settings paths under enterprise source directories. These package export maps are additional commercial-code reachability surfaces beyond ordinary imports.
- `packages/database/src/client.ts` re-exports `liftDecompressionLimit` from `./timescale`. This makes a Timescale-specific helper part of the common database client surface; it must be removed or replaced as part of the PostgreSQL compatibility phase, not left as a hidden transitive dependency.

### Phase 1B disposition

Confirmed additional blockers:
1. Commercial enterprise code is reachable through both public and private builder router graphs and both database/business package barrels.
2. Tenant identity is threaded through proxy-derived host context, auth adapter, workspace authorization, OAuth restoration and worker/realtime lifecycle. Replacing only the tenant schema would leave authorization paths coupled to the commercial model.
3. The general database client exposes a Timescale-specific helper.
4. Worker and realtime paths need explicit organization-aware membership and revocation tests, even where the current code is workspace-scoped.

Still not complete:
- A complete repository-wide static import/call graph, including all lazy imports, dynamic imports, route handlers, worker processors, cron jobs, scripts, tests, migrations and package export consumers.
- Full licensing classification of every dependency and all nested license notices.
- Local disposable-database migration rehearsal and runtime tests.

No runtime source files or database objects were changed in this pass. The work remains Phase 1B; Phase 2 must not begin until the remaining source graph and dependency/licence scan are complete.

## 12. Licensing notices and dependency-audit gate

The current root `LICENSE` explicitly states that content outside the named restricted directories and third-party components is MIT-licensed, subject to each third-party component's original licence. It expressly carves out `apps/builder/src/enterprise`, which has its own ChatbotX Commercial License.

The nested commercial notice was inspected in both:
- `apps/builder/src/enterprise/LICENSE`
- `packages/database/src/schema/enterprise/LICENSE`

Both files contain the same ChatbotX Commercial License. It restricts production use of the covered software to valid commercial subscription terms, and says copying, merging, publishing, distributing, sublicensing or selling the covered software is forbidden except as expressly permitted. The MIT-only implementation must therefore avoid copying or adapting those restricted source files, not merely remove their imports. New replacements must be independently designed and authored from product requirements and public interfaces.

The root `package.json` confirms a pnpm 10 monorepo, Node.js 24 requirement, TypeScript 5, and package workspaces under `apps/*`, `packages/*`, and (through `pnpm-workspace.yaml`) `integrations/*`. The workspace catalog includes a broad third-party dependency set, and root overrides/patches include `zca-js@2.2.0` with a local patch. The root licence requires third-party components to retain their own licence terms.

**Not yet certified:** this pass did not enumerate and classify every resolved direct/transitive dependency, package-specific licence, binary/artifact, font/icon/media asset, copied snippet or patch. The presence of an MIT root licence does not establish that every dependency or bundled asset is MIT. Before a release can be called MIT-only, generate an SBOM from the exact pinned lockfile and review all dependency licences, notices, source patches and assets; replace or remove incompatible or unclear components. In particular, review the patched `zca-js` package's upstream licence and patch provenance before it is included in a distributable build.

No commercial source was copied or moved during this documentation pass. No runtime code was changed.

## 13. Workspace package and patch provenance findings

A further manifest-level pass inspected the builder, worker, realtime, database, business, auth, filesystem, encryption, Redis, scheduler, sequence-scheduler, WhatsApp integration and Zalo Personal integration manifests, plus the root dependency-cruiser configuration and the local Zalo patch.

### Build-surface implications

- The builder manifest directly depends on a very broad set of workspace packages and integrations, including WhatsApp and Zalo Personal. A production MIT distribution cannot simply remove the enterprise routes while continuing to bundle every integration and feature package without first validating each package's source provenance and third-party licence obligations.
- The worker also depends on a broad integration set and starts many independent long-running worker entry points. A narrowed CRM distribution should define a deliberate runtime package allowlist, not rely on tree-shaking to remove unwanted modules.
- Realtime declares `"license": "ISC"` in its package manifest and depends on upstream `uWebSockets.js` through a GitHub tag. ISC is a permissive licence but is not MIT; the exact project requirement should distinguish “MIT-licensed ChatbotX source” from third-party permissive components whose own notices must be preserved. The uWebSockets.js source and licence at the pinned tag still require explicit review.
- The sequence scheduler depends on the database, Redis and scheduler packages, which reinforces that the follow-up workflow cannot be extracted as a UI-only feature; its persistence and queue dependencies must be migrated and tested together.
- The filesystem package depends on AWS S3 SDKs and the database package. Supabase Storage compatibility remains a technical integration task, not an assumption based on S3 API similarity.

### Patched dependency provenance

The root workspace pins `zca-js@2.2.0` and applies `patches/zca-js@2.2.0.patch`. The patch modifies built ESM and CommonJS listener files to emit an additional `raw_frame` event and expose a decode callback for frames not handled by the library. This is a local modification to a third-party package and must be included in the SBOM/provenance review. Its upstream licence, exact source tag/commit, patch compatibility and redistribution notice were not verified in this pass. The package is currently used by `integrations/zalo-personal`; it is not a dependency of the WhatsApp integration manifest. Do not treat this patch as MIT merely because the surrounding ChatbotX code is MIT.

### Existing static-analysis support

The repository includes `.dependency-cruiser.js` and a root `check:circular` script, but these require a local dependency installation and source checkout to produce a real graph. The configuration's existing rules focus on circular imports, orphans, unresolved dependencies and package declaration hygiene; it does not itself certify MIT boundaries or tenant-isolation constraints.

### Evidence and limits

The source was inspected through targeted GitHub directory and file reads. The GitHub connection did not provide a recursive Git tree/archive operation, and the execution environment could not resolve github.com for a local clone. Consequently, no full dependency-cruiser report, lockfile-driven SBOM, licence classifier, or repository-wide static import graph has been generated. Package manifests inspected above are not a substitute for reviewing all workspace manifests, lockfile-resolved packages, nested licences, assets, generated artifacts and patch provenance.

No application runtime source files were changed. No database writes, migrations, deployment or merge were performed.
