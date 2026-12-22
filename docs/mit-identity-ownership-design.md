# MIT Identity and Ownership Model — Design Proposal

Date: 2026-12-22
Repository: vexus-debug/ChatbotX
Branch: feat/whatsapp-qr-pairing
Status: Phase 1B design proposal; not implemented

## Scope

This is a newly authored design for the MIT baseline. It is based on observed product behaviours and security requirements, not copied, translated or renamed from the Commercial-Licensed Tenant implementation.

The initial MIT CRM baseline excludes reseller white-label hosting, custom-domain tenant routing, platform-admin tenancy, commercial licensing, deployment quotas and tenant-specific platform administration. No schema, runtime code, migration or live data is changed by this document.

## Recommended model

Use an Account → Workspace ownership hierarchy with globally unique user identities.

- **User:** global authentication identity; normalized email is globally unique.
- **Account:** customer/company boundary and top-level data isolation boundary.
- **AccountMembership:** links users to accounts and carries account role/status. A user may belong to multiple accounts.
- **Workspace:** belongs to exactly one Account and remains the operational boundary for CRM features.
- **WorkspaceMembership:** links users to workspaces and carries workspace role/permissions.
- **Workspace owner:** explicit owner reference; ownership does not bypass authorization checks.

This is a proposed replacement architecture, not a claim that these tables already exist.

The current source embeds tenant-scoped User and Account identities, owner-derived Workspace tenant stamps, reseller-owner fallback, host-derived account selection and platform-template exceptions. A plain ownerId-only replacement would lose important distinctions. The proposed Account is a customer boundary, not a reseller or white-label tenant.

Global identities reduce duplicate logins and simplify invitations. The migration trade-off is that duplicate email/provider identities currently isolated by tenant must be reviewed and never merged automatically.

## Security invariants

1. Every workspace belongs to exactly one Account.
2. Every account-scoped record is reachable through a workspace or explicit account foreign key.
3. Requests resolve a User from a verified session/token. Untrusted request fields or headers cannot grant Account or Workspace authority.
4. Every workspace operation checks active AccountMembership and WorkspaceMembership/permission.
5. A user in Account A cannot read, mutate, export, enumerate or infer Account B data without a separate membership in B.
6. IDs are not authorization. Contact, conversation, message, channel, integration, file and job lookups must be scoped through the owning workspace/account.
7. API tokens are hashed, revocable and scoped to one workspace by default.
8. Jobs and realtime events carry trusted workspace/account identifiers established at enqueue/authorization time; consumers revalidate ownership and status.
9. Account/workspace suspension and deletion block new access immediately; cleanup is idempotent and account-scoped.
10. Cross-account template sharing is explicit publication, never the default.

## Identity and authentication

- Normalize email before uniqueness checks and account lookup.
- Preserve User IDs during migration wherever possible.
- Store OAuth identities separately, with global uniqueness per provider identity.
- Account linking requires proof of control of both identities and an explicit user-confirmed flow.
- Password reset, magic link and OAuth callbacks resolve a global identity; hostname does not grant account membership.
- A new user may create an Account or accept an invitation to an existing Account.
- Anonymous identities, if retained, cannot create accounts, invite users or perform privileged actions.
- Sessions identify a global User. Account and Workspace context is selected only from memberships currently held.
- Cached permissions need bounded lifetime and reliable invalidation after membership or role changes.
- Workspace API tokens resolve to one workspace and fixed permissions; callers cannot widen scope by supplying another workspace ID.

## Membership and invitations

Account membership minimum fields: account ID, user ID, role, status, timestamps and inviter metadata. Suggested roles are owner, admin and member, enforced server-side.

- Every active Account has at least one active owner.
- Ownership transfer is an audited transaction; the prior owner cannot be removed until the new owner accepts.
- Removing membership revokes tokens or makes access fail on the next request.
- Workspace roles/permissions remain separate and cannot exceed the actor's Account authority.

Invitation records include account ID, optional workspace ID, normalized invitee email, role/permission payload, hashed random token, expiry, status, inviter and acceptance metadata.

- Tokens are single-use and stored hashed.
- Acceptance requires verified email matching the invitation.
- Acceptance rechecks account/workspace status and inviter authority.
- Expired, revoked, replayed or mismatched invitations fail closed.
- Existing global users accept invitations without creating duplicate User rows.

## Workspace, integrations and credentials

- Workspace has a non-null Account foreign key.
- Workspace ownership, Account membership and Workspace membership are separate checks.
- Contacts, conversations, messages, flows, sequences, templates, uploads and analytics remain workspace-scoped.
- Integration/channel credentials belong to the workspace connection. Sign-in OAuth identities remain attached to the global User.
- Workspace API tokens and integration secrets are visible only to members with credential-administration permission.
- Credential encryption associated data includes stable owner scope and provider/connection identity to prevent moving secrets by changing row IDs.
- Any legacy platform credential-owner fallback is removed or redesigned as an explicit account/workspace credential owner.

## Template sharing

The initial MIT baseline supports two visibility modes:

- **Private:** visible to its owning workspace/account; installable only by authorized members in that Account.
- **Published:** explicitly published by an authorized owner and available through a platform-wide public catalogue. Publication is revocable and exposes no source secrets, contact data or workspace credentials.

Do not preserve tenant-specific store categories/listings, reseller default templates or cross-tenant install rules as implicit behaviour. A future marketplace requires a separate publication and moderation design.

Installation copies approved template content into a new workspace-owned instance; it never transfers source credentials or customer data.

## Workers, webhooks and realtime

- Jobs acting on workspace data carry workspaceId, accountId, actor/system principal and idempotency key where applicable.
- Consumers revalidate that the workspace still belongs to the account and is active.
- Webhooks resolve connection/workspace from a server-side secret or signed provider mapping, not a caller-supplied workspace ID.
- Realtime subscriptions are authorized per workspace and revalidated when membership is revoked.
- Scheduled jobs page by workspace/account scope and never rely on a global tenant sweep.
- Deletion and retry jobs are idempotent and never silently fall back to a root/default account.

## Migration blockers and mapping

Before generating a migration, inventory:

1. Distinct tenant IDs and counts of users, workspaces, templates, store entries, identities and API tokens per tenant.
2. Users sharing a normalized email across tenants.
3. Provider identities linked to multiple User rows.
4. Workspaces whose owner User tenant differs from the Workspace tenant.
5. Templates/listings intentionally shared across tenant boundaries.
6. Integrations/credentials owned by reseller/platform users rather than workspace owners.
7. Invitations, pending deletions, scheduled jobs, audit records and references containing tenant IDs.

Mapping rules:

- Map a legacy tenant to a new Account only after confirming it represents a customer boundary rather than a platform/reseller construct.
- Map every workspace to exactly one Account. Owner/tenant mismatches are review items, not silently corrected.
- Preserve User IDs where possible. Duplicate normalized emails require explicit identity-conflict resolution; never merge by email alone.
- Provider identity collisions require verified ownership before linking.
- Private templates stay private. A cross-tenant template becomes Published only after explicit source-owner approval.
- Exclude legacy reseller owners, root/platform tenant, custom domains and tenant-specific admin records from the first migration unless separately approved.
- Keep an immutable mapping report and rollback plan. Do not drop legacy columns/tables until cutover and reconciliation pass.

Cutover order: inventory/classify; create Account and AccountMembership; backfill reviewed account mappings; add/backfill Workspace.accountId; run dual-read diagnostics; implement new authorization behind a controlled switch; test against a disposable database; cut over; reconcile; only then remove old tenant dependencies in a later migration.

No live database migration is authorized by this plan.

## Required tests

- Global normalized-email uniqueness and collision handling.
- OAuth identity uniqueness and safe account linking.
- Invitation acceptance, expiry, revocation, mismatch and replay prevention.
- Membership grant/revoke and immediate authorization changes.
- Account A cannot access Account B's workspace, contacts, conversations, messages, flows, templates, uploads, API tokens or analytics by guessing IDs.
- Workspace tokens cannot access a second workspace, including within the same Account.
- API, server actions, webhook handlers, workers and realtime subscriptions enforce the same ownership invariant.
- Deletion safely drains jobs and revokes credentials.
- Private templates cannot be listed/installed across Accounts; Published templates expose approved content only.
- Migration detects duplicate identities and ownership mismatches without silent merges/reassignments.

## Next implementation unit

The next step is a read-only data/reference inventory for the migration blockers above, followed by a schema proposal and disposable-database tests. This design does not authorize schema rewrites, deletion of restricted source, live migrations, deployment, merge or pull request.
