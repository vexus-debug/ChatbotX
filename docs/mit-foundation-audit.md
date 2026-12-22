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
