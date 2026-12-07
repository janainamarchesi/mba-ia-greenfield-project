---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-06T08:21:23-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-06T08:20:59-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-05T18:15:38-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-01 is Cross-layer/browser→storage while the browser client is out of scope (DD-01)"
    resolved_by: videos/TD-01 (revision)
  - id: AMB-1
    status: resolved
    summary: "10GB 'sem impacto na performance' has no acceptance criterion for a backend-only slice"
    resolved_by: videos/TD-01 (revision)
  - id: AMB-2
    status: resolved
    summary: "Streaming/download observable contract undefined without a BFF or player"
    resolved_by: videos/TD-08 (revision)
  - id: MD-1
    status: resolved
    summary: "No TD decides which processing results persist (duration/metadata/thumbnail ref)"
    resolved_by: videos/TD-09
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._ — TD-01's Revision now states that `Scope: Cross-layer` denotes the FE↔BE contract only, with the browser consumer deferred to `DD-01` and the phase scope's "out of scope" statement. The two no longer conflict.

### Ambiguities

_None._ — All nine capabilities now decompose into checkable SIs: the 10 GB bullet has an explicit acceptance form (TD-01 Revision: API-contract E2E against real MinIO from a declared 10 GiB manifest), and streaming/download have an explicit endpoint shape (TD-08 Revision: JSON `{ url, expires_at }` from `GET /videos/{publicId}/stream` and `.../download`).

### Missing Decisions

_None._ — Every bullet in `## Capability Coverage` maps to ≥1 decided TD. The error-envelope requirement is satisfied by inherited `phase-02-auth/TD-07` (`{ statusCode, error, message }`), which also covers the new endpoints.

### Dependency Gaps

_None._ — Phase 03 depends on Phase 01 (config namespacing, migrations, compose) and Phase 02 (auth guard, domain exceptions, DTO conventions); both are inherited and present.

### Inherited Constraint Conflicts

_None._ — The new modules follow the inherited conventions: one `registerAs()` factory per domain for the new `storage` and `queue` namespaces, `DomainException` subclasses for failures, `class-validator` DTOs, and `@ApiTags`/`@ApiOperation`/`@ApiResponse` documentation on every new controller. TD-02's amendment of the testing guide's "local filesystem in dev/tests" clause is a documented supersession recorded in `## Testing Requirements`, not a conflict with an inherited TD.

### Unresolved Open Questions

_None._ — All TDs in `## Decisions Index` are `decided`; `DD-01` is `deferred` (not `pending`) and is intentionally excluded from the index.

### UI Coverage Gaps

_None._ — UI scope is not active for this phase (`## UI Inventory` is absent by design; `next-frontend/` is deferred).

### Capability Consistency (slicing, phase mode only)

_None._ — Phase 3 has a single slice; Check 8 is suppressed.

## Cross-slice Advisories

_Omitted — phase 3 has a single slice._

## Resolved Issues

- **MD-1** _(resolved_by videos/TD-09)_ — No TD decided which processing results persist (duration/metadata/thumbnail reference). Resolved by `videos/TD-09` (Option A: typed columns `duration_seconds`/`width`/`height`/`thumbnail_key`/`processing_error` plus a `metadata jsonb` remainder).
- **IC-1** _(resolved_by videos/TD-01 (revision))_ — TD-01 carried `Scope: Cross-layer` and "browser → storage direct" while the browser client is deferred. Resolved by a Revision clarifying that Cross-layer denotes the FE↔BE contract only, with the browser consumer deferred to `DD-01`.
- **AMB-1** _(resolved_by videos/TD-01 (revision))_ — "10GB sem impacto na performance" had no checkable acceptance form. Resolved by the same Revision: API-contract E2E against the real MinIO container (multipart create → presign → part upload → complete → `HeadObject` verify from a declared 10 GiB manifest), asserting the declared-size and part-count rejections.
- **AMB-2** _(resolved_by videos/TD-08 (revision))_ — Streaming/download had no observable contract without a BFF. Resolved by a Revision on TD-08: `GET /videos/{publicId}/stream` and `GET /videos/{publicId}/download` return JSON `{ url, expires_at }`; download is expressed via a signed `response-content-disposition=attachment`; both are owner-only in this phase.
