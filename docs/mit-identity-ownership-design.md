# MIT Identity and Ownership Model — Design Proposal

Date: 2026-12-22
Repository: vexus-debug/ChatbotX
Branch: feat/whatsapp-qr-pairing
Status: Phase 1B design proposal; not implemented

## 1. Scope and naming

This is a newly authored design for the MIT baseline, derived from observed product behaviours and security requirements. It is not copied, translated or renamed from the Commercial-Licensed Tenant implementation.

**Important naming distinction:** ChatbotX already has a database table called `Account`. It is Better Auth's provider-account table (password/OAuth provider credentials) and is linked to `User`; it is not a customer organisation. The new customer boundary must therefore not be named `Account`. This proposal uses **Organization** and **OrganizationMembership**.

The initial MIT CRM baseline excludes reseller white-label hosting, custom-domain tenant routing, platform-admin tenancy, commercial licensing, deployment quotas and tenant-specific platform administration. No schema, runtime code, migration or live data is changed by this document.

## 2. Recommended model

Use an Organization → Workspace hierarchy with globally unique user identities.

- **User:** global authentication identity; normalized email is globally unique.
- **Organization:** customer/company boundary and top-level data-isolation boundary.
- **OrganizationMembership:** links users to organizations and carries organization role/status. A user may belong to multiple organizations.
- **Workspace:** belongs to exactly one Organization and remains the operational boundary for CRM features.
- **WorkspaceMembership:** links users to workspaces and carries workspace role/permissions.
- **Workspace owner:** explicit owner reference; ownership does not bypass authorization checks.

The existing Better Auth `Account` provider-identity table remains a separate concept. Its provider/account identifiers are not customer-organization IDs.

This is a proposed replacement architecture, not a claim that these tables already exist.

The current source embeds tenant-scoped User and provider Account identities, owner-derived Workspace tenant stamps, reseller-owner fallback, host-derived account selection and platform-template exceptions. A plain ownerId-only replacement would lose important distinctions. The proposed Organization is a customer boundary, not a reseller or white-label tenant.

Global identities reduce duplicate logins and simplify invitations. The migration trade-off is that duplicate email/provider identities currently isolated by tenant must be reviewed and never merged automatically.

## 3. Security invariants

1. Every workspace belongs to exactly one Organization.
2. Every organization-scoped record is reachable through a workspace or an explicit organization foreign key.
3. Requests resolve a User from a verified session/token. Untrusted request fields or headers cannot grant Organization or Workspace authority.
4. Every workspace operation checks active OrganizationMembership and WorkspaceMembership/permission.
5. A user in Organization A cannot read, mutate, export, enumerate or infer Organization B data without a separate membership in B.
6. IDs are not authorization. Contact, conversation, message, channel, integration, file and job lookups must be scoped through the owning workspace/organization.
7. API tokens are hashed, revocable and scoped to one workspace by default. Any user-owned token that can select a workspace must validate the user's active membership and token scope on every request.
8. Jobs and realtime events carry trusted workspace/organization identifiers established at enqueue/authorization time; consumers revalidate ownership and status.
9. Organization/workspace suspension and deletion block new access immediately; cleanup is idempotent and organization-scoped.
10. Cross-organization template sharing is explicit publication, never the default.

## 4. Identity and authentication

- Normalize email before uniqueness checks and account lookup.
- Preserve User IDs during migration wherever possible.
- Keep Better Auth provider credentials in the existing conceptual layer, separate from Organization membership.
- Store provider identities with a globally unique provider identity mapping in the new design. If the same provider identity currently links to multiple tenant-specific User rows, do not merge those users automatically.
- Organization linking requires proof of control of the relevant identities and an explicit user-confirmed flow.
- Password reset, magic link and OAuth callbacks resolve a global identity; hostname does not grant organization membership.
- A new user may create an Organization or accept an invitation to an existing Organization.
- Anonymous identities, if retained, cannot create organizations, invite users or perform privileged actions.
- Sessions identify a global User. Organization and Workspace context is selected only from memberships currently held.
- Cached permissions need bounded lifetime and reliable invalidation after membership or role changes.
- Workspace API tokens resolve to one workspace and fixed permissions; callers cannot widen scope by supplying another workspace ID.

## 5. Membership and invitations

Organization membership minimum fields: organization ID, user ID, role, status, timestamps and inviter metadata. Suggested roles are owner, admin and member, enforced server-side.

- Every active Organization has at least one active owner.
- Ownership transfer is an audited transaction; the prior owner cannot be removed until the new owner accepts.
- Removing membership revokes tokens or makes access fail on the next request.
- Workspace roles/permissions remain separate and cannot exceed the actor's Organization authority.

Existing source note: the `Invitation` table stores a unique code, workspaceId (nullable at schema level), permissions, expiry and invitedBy. The business service treats an invitation without a workspace as inactive and validates that the workspace's serving tenant matches the request tenant. The replacement should make workspace binding mandatory for active invitations and derive the Organization through that workspace; do not add a second, independently supplied organization selector.

Invitation records should include organization ID only if there is a demonstrated need to query invitations independently of workspace. Minimum operational fields include workspace ID, normalized invitee email, role/permission payload, hashed random token, expiry, status, inviter and acceptance metadata.

- Tokens are single-use and stored hashed.
- Acceptance requires verified email matching the invitation.
- Acceptance rechecks organization/workspace status and inviter authority.
- Expired, revoked, replayed or mismatched invitations fail closed.
- Existing global users accept invitations without creating duplicate User rows.

## 6. Workspace, integrations and credentials

- Workspace has a non-null Organization foreign key.
- Workspace ownership, Organization membership and Workspace membership are separate checks.
- Contacts, conversations, messages, flows, sequences, templates, uploads and analytics remain workspace-scoped.
- Workspace API tokens belong to a workspace and carry fixed permission/scope constraints.
- Existing Account API tokens are user-owned, not workspace-owned. A request using one must prove the user owns the requested workspace and has the required scope; this owner-only contract must be preserved or intentionally replaced with a separately tested organization/workspace service principal.
- Integration/channel credentials belong to the workspace connection where possible. Sign-in OAuth identities remain attached to the global User.
- Existing platform credentials have both user-owned and platform-global forms, with optional delegation/fallback. The MIT baseline must remove platform-global super-admin credentials or replace each required provider credential with an explicitly owned organization/workspace connection. Never silently fallback to another customer's or platform user's credential.
- WhatsApp credential ownership currently has a special reseller-owner resolution path: for a reseller tenant, a workspace integration can resolve to the reseller tenant owner instead of the workspace owner. This is a commercial behaviour and must be excluded or replaced with an explicit organization/workspace credential owner.
- Workspace API tokens and integration secrets are visible only to members with credential-administration permission.
- Credential encryption associated data includes stable owner scope and provider/connection identity to prevent moving secrets by changing row IDs.

## 7. Template sharing

The initial MIT baseline supports two visibility modes:

- **Private:** visible to its owning workspace/organization; installable only by authorized members in that Organization.
- **Published:** explicitly published by an authorized owner and available through a platform-wide public catalogue. Publication is revocable and exposes no source secrets, contact data or workspace credentials.

Do not preserve tenant-specific store categories/listings, reseller default templates or cross-tenant install rules as implicit behaviour. A future marketplace requires a separate publication and moderation design.

Installation copies approved template content into a new workspace-owned instance; it never transfers source credentials or customer data.

## 8. Workers, webhooks and realtime

- Jobs acting on workspace data carry workspaceId, organizationId, actor/system principal and idempotency key where applicable.
- Consumers revalidate that the workspace still belongs to the organization and is active.
- Webhooks resolve connection/workspace from a server-side secret or signed provider mapping, not a caller-supplied workspace ID.
- Realtime subscriptions are authorized per workspace and revalidated when membership is revoked.
- Scheduled jobs page by workspace/organization scope and never rely on a global tenant sweep.
- Deletion and retry jobs are idempotent and never silently fall back to a root/default organization.

## 9. Migration blockers and mapping

Before generating a migration, inventory:

1. Distinct tenant IDs and counts of users, workspaces, templates, store entries, provider identities and API tokens per tenant.
2. Users sharing a normalized email across tenants.
3. Provider identities linked to multiple User rows.
4. Workspaces whose owner User tenant differs from the Workspace tenant.
5. Templates/listings intentionally shared across tenant boundaries.
6. Integrations/credentials owned by reseller/platform users rather than workspace owners.
7. Invitations, pending deletions, scheduled jobs, audit records and references containing tenant IDs.

Mapping rules:

- Map a legacy tenant to a new Organization only after confirming it represents a customer boundary rather than a platform/reseller construct.
- Map every workspace to exactly one Organization. Owner/tenant mismatches are review items, not silently corrected.
- Preserve User IDs where possible. Duplicate normalized emails require explicit identity-conflict resolution; never merge by email alone.
- Provider identity collisions require verified ownership before linking.
- Private templates stay private. A cross-tenant template becomes Published only after explicit source-owner approval.
- Exclude legacy reseller owners, root/platform tenant, custom domains and tenant-specific admin records from the first migration unless separately approved.
- Keep an immutable mapping report and rollback plan. Do not drop legacy columns/tables until cutover and reconciliation pass.

Cutover order: inventory/classify; create Organization and OrganizationMembership; backfill reviewed organization mappings; add/backfill Workspace.organizationId; run dual-read diagnostics; implement new authorization behind a controlled switch; test against a disposable database; cut over; reconcile; only then remove old tenant dependencies in a later migration.

No live database migration is authorized by this plan.

## 10. Required tests

- Global normalized-email uniqueness and collision handling.
- OAuth identity uniqueness and safe organization linking.
- Invitation acceptance, expiry, revocation, mismatch and replay prevention.
- Membership grant/revoke and immediate authorization changes.
- Organization A cannot access Organization B's workspace, contacts, conversations, messages, flows, templates, uploads, API tokens or analytics by guessing IDs.
- Workspace tokens cannot access a second workspace, including within the same Organization.
- User-owned Account API tokens cannot access a workspace the user does not own or lack scope for.
- API, server actions, webhook handlers, workers and realtime subscriptions enforce the same ownership invariant.
- Deletion safely drains jobs and revokes credentials.
- Private templates cannot be listed/installed across Organizations; Published templates expose approved content only.
- Migration detects duplicate identities and ownership mismatches without silent merges/reassignments.

## 11. Next implementation unit

The next step is to complete the source reference inventory, then perform a read-only row-level inventory only if the appropriate database connection and authorization are available. Follow with a schema proposal and disposable-database tests.

This design does not authorize schema rewrites, deletion of restricted source, live migrations, deployment, merge or pull request.
