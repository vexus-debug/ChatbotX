# MIT Foundation Audit

Date: 2026-12-22
Repository: `vexus-debug/ChatbotX`
Working branch: `feat/whatsapp-qr-pairing`

## Purpose

This document records the licensing boundary and the first-pass dependency inventory for the WhatsApp CRM rebuild. The implementation target is the MIT-licensed ChatbotX code only. Commercial/Enterprise code is not part of the implementation baseline.

This is an engineering inventory, not legal advice. Third-party dependencies remain subject to their own licences and notices.

## Licensing boundary confirmed in the repository

- The root `LICENSE` grants MIT rights to content outside the restrictions it identifies.
- `apps/builder/src/enterprise/LICENSE` contains a separate ChatbotX Commercial License. Do not copy, modify, distribute, or build from the contents of `apps/builder/src/enterprise/`.
- `packages/database/src/schema/enterprise/LICENSE` also contains a separate ChatbotX Commercial License. Treat the contents of `packages/database/src/schema/enterprise/` as restricted and do not reuse or adapt them.
- Third-party components must retain and comply with their respective upstream licences.

The fork and feature branch are retained as the working location. The presence of a file in the repository, or an import from an MIT-licensed file, does not grant rights to reuse code covered by a nested Commercial License.

## Restricted areas to replace, not port

1. **Builder UI:** all code under `apps/builder/src/enterprise/`. Any needed platform administration, tenant management, billing, quota, branding, SMTP, audit or support screens must be independently implemented outside this directory using MIT-licensed primitives and newly authored code.
2. **Database enterprise schema:** all code under `packages/database/src/schema/enterprise/`, including tenant, platform-admin, license, user-quota, deployment-quota, instance-setting, audit-log, custom-domain, tenant-help and workspace-usage models. Do not copy or mechanically rename these models.
3. **Enterprise-specific business services:** the `packages/business/src/enterprise/` area and services that depend on restricted schema/models require a dependency-by-dependency review. Required behaviour must be specified from product requirements and implemented independently, not translated line-by-line.
4. **Repositories and exports:** enterprise-backed repositories and public package exports must be removed from the runtime dependency graph or replaced with independently designed implementations before the corresponding feature is enabled.

## Important dependency findings

- `packages/database/src/schema/index.ts` currently re-exports `./enterprise`. That means the general schema barrel exposes restricted schema modules. New code must not rely on this barrel as proof that every export is MIT-usable. During the replacement work, split the public MIT schema surface from any restricted exports and update imports deliberately.
- `packages/database/src/schema/enterprise/index.ts` re-exports 13 enterprise schema modules: audit-log, custom-domain, deployment-quota, deployment-usage-period, instance-setting, license-model, platform-admin, tenant, tenant-default-template, tenant-default-template-event, tenant-help-item, user-quota and workspace-usage.
- `packages/business/package.json` exposes enterprise-related entry points, including license, tenant, quota, platform settings and platform-admin paths. Export-map entries are not themselves proof that the target implementation is MIT-licensed; each target and its imports must be checked.
- Search results show restricted model references crossing into otherwise non-enterprise files, including `packages/database/src/types.ts`, relations, workspace/template/auth schemas, tenant repositories, user-quota services, platform settings, WhatsApp integration repository code and tests. These references are part of the replacement/removal map; they must not be ignored just because the caller is outside a restricted directory.
- The current general schema barrel is therefore not yet a clean MIT-only public boundary. This is a known blocker to calling the application a fully MIT-only build.

## Implementation rules for subsequent phases

- Do not import from either restricted directory, including through barrel exports.
- Do not copy, rename, translate, or mechanically refactor commercial source code into a new path.
- Define required product behaviour independently, then implement it with newly authored code and MIT-compatible dependencies.
- Keep unrelated MIT features intact; do not remove functionality simply because a neighbouring feature is commercial.
- Maintain third-party licence notices and produce a dependency/licence inventory when dependencies are selected.
- Do not deploy, run migrations against a live database, or change production services as part of this work.

## Phase 1 outcome

The licence boundary and primary restricted dependency surfaces are identified. The repository is **not yet certified as a clean MIT-only application** because restricted exports and cross-package references remain in the source tree. Those are implementation tasks, not assumptions.

The next work item is to isolate the MIT schema/package surface and map every runtime import that reaches restricted enterprise code before any enterprise-derived behaviour is replaced. This must be completed before the Supabase database refactor or QR transport is layered on top.


## Phase 1B — transitive dependency review (2026-12-22)

A first attempt to expose a non-enterprise schema barrel was deliberately reverted after inspecting its transitive imports. Removing only the direct `./enterprise` re-export is not sufficient to make the remaining schema graph MIT-only.

Confirmed direct restricted dependencies in otherwise general schema files:

- `packages/database/src/schema/template.ts` imports `tenantModel` from `./enterprise/tenant`.
- `packages/database/src/schema/workspace.ts` imports `tenantModel` from `./enterprise/tenant`.
- `packages/database/src/schema/auth-user.ts` imports `tenantModel` from `./enterprise/tenant`.

Confirmed business-layer dependencies that must be independently replaced or cleanly excluded from the MIT runtime:

- `packages/business/src/user/entitlements.ts` imports enterprise license types and service logic.
- `packages/business/src/user-quota/sub-accounts.ts` and `packages/business/src/user/resolve-admin-tenant.ts` import the enterprise tenant service.
- `packages/business/src/platform/settings.ts` imports enterprise tenant, custom-domain and tenant-help services and their model types.
- `packages/business/src/quota-enforcement/service.ts` imports enterprise deployment-quota and tenant services.
- `packages/database/src/types.ts` exports inferred types for enterprise models.
- `packages/database/src/relations/user.ts` defines relations to tenant, platform-admin and audit-log models.

### Safe implementation decision

No replacement schema barrel is being published yet. A barrel that omits the direct enterprise re-export can still transitively import Commercial-Licensed schema files; labelling it MIT-only would be misleading. The temporary `schema/mit.ts` and its package export were removed in the same work session after this dependency was discovered.

### Remaining Phase 1B work

1. Identify all non-enterprise schema modules that import restricted models and determine which relationships are genuinely required by the MIT product.
2. Define fresh, minimal MIT-compatible tenant/workspace ownership and user entitlement models from product requirements; do not copy or translate the restricted schema.
3. Rewire the affected schema, relation, type and business-service imports to the new independently authored model.
4. Remove restricted package export paths from the default application build and isolate any product features that are not part of the intended MIT edition.
5. Add automated checks that fail if MIT runtime entry points import from either Commercial-Licensed directory, directly or transitively.
6. Run database package type checks, schema drift checks and relevant unit tests after the dependency graph is clean.

Phase 1B is **in progress**. The audit found concrete transitive commercial dependencies, but the actual replacement has not been implemented yet. No database migrations, live data changes, deployment or merge were performed.


### Core-schema coupling discovered in Phase 1B continuation

The direct imports were inspected in full. The dependency is deeper than a few optional admin relations:

- `User.tenantId` is non-null, defaults to `ROOT_TENANT_ID`, references the restricted `Tenant` model, and participates in the unique email key `(email, tenantId)`.
- `Workspace.tenantId` is non-null, defaults to the root tenant, references `Tenant`, and is indexed. The source comments describe it as an owner-derived tenant stamp used for tenant-wide workspace lookup.
- `Template.tenantId` is non-null and references `Tenant`; the template's workspace reference is also required. Template creation/install logic therefore needs to be included in the eventual isolation review.
- `packages/database/src/relations/user.ts` imports the complete schema barrel and defines tenant, owned-tenant, platform-admin and audit-log relations. Removing only the tenant relation will not make this file safe while the barrel still exports restricted models.
- `packages/database/src/types.ts` exports inferred types for the restricted tenant, quota, license, platform-admin and tenant-help/template models.
- The restricted tenant model itself also refers back to the user model for reseller ownership, so the current schema contains a circular User↔Tenant relationship.

This means tenant isolation is embedded in core identity, workspace and template data, not confined to a removable super-admin screen. Simply deleting `tenantId`, changing defaults, or replacing the import with a differently named copy would risk breaking user uniqueness, workspace scoping, template publication/installation and data isolation. None of those changes should be made without a complete migration and query-authorization inventory.

### Replacement boundary (fresh design required)

The MIT baseline needs an independently designed, minimal ownership boundary that supports the product's required account/workspace model without importing or translating the restricted Tenant implementation. Before writing it, the implementation must map:

1. User sign-up, login, email uniqueness, account linking and account deletion.
2. Workspace creation, ownership transfer, workspace membership and all workspace-scoped queries.
3. Template creation, publication, sharing, installation and cross-workspace access.
4. Every service/API/job/webhook that resolves a tenant, reseller, sub-account, platform admin, license or quota.
5. Database migrations and existing-data mapping for the root tenant and any non-root tenant records.

The independent design must state its isolation invariant explicitly (for example, every workspace belongs to one owner/account boundary and every read/write is authorized through workspace membership), then prove that invariant across API, worker and realtime entry points. A new generic organization/account model may be appropriate, but its shape must be decided from the above use cases rather than copied from the restricted schema.

### Phase 1B continuation outcome

The three schema imports and their actual columns/constraints are now confirmed. The MIT-only boundary remains blocked by core-schema coupling. No schema or runtime code was changed in this continuation because a speculative replacement would risk data isolation and existing product behaviour. The next safe implementation unit is a full import/consumer map for User, Workspace and Template tenant fields, followed by a newly authored model and migration plan. No live database, deployment or merge was touched.
