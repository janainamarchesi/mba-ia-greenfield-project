---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 4
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-05T21:40:22-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-05T21:20:23-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-05T18:15:38-03:00"
issues:
  - id: IC-1
    status: open
    summary: "TD-01 is Cross-layer/browser→storage while the browser client is out of scope (DD-01)"
  - id: AMB-1
    status: open
    summary: "10GB 'sem impacto na performance' has no acceptance criterion for a backend-only slice"
  - id: AMB-2
    status: open
    summary: "Streaming/download observable contract undefined without a BFF or player"
  - id: MD-1
    status: open
    summary: "No TD decides which processing results persist (duration/metadata/thumbnail ref)"
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `## Scope → Out of scope` and `**Deferred subprojects:**` declare `next-frontend/` video UI out of scope ("this phase delivers the API, the worker, the infrastructure and the process artifacts only"), while `videos/TD-01` carries `Scope: Cross-layer` and its decision reads "Presigned S3 multipart, **browser → storage direct**", with the Recommendation reasoning "bytes never traverse the API, and per-part retry delivers the resume behavior". The browser half of that decision is exactly what `videos/DD-01` defers. The backend half (session creation, part signing, completion, `HeadObject` verification) is deliverable and is what the 10GB capability maps to, so this does not orphan the TD structurally — but the TD's stated decision over-promises a behavior this phase cannot exercise. Explicit choice: (a) narrow `videos/TD-01`'s Scope to `Backend` and append a Revision recording that the browser client is deferred to `videos/DD-01` while the API contract stays intact; (b) keep `Scope: Cross-layer` and append a Revision clarifying that the Cross-layer status is the FE↔BE contract only, with the FE consumer deferred; (c) leave as-is and accept that the phase plan must state the deferral explicitly in its own prose.

### Ambiguities

- **AMB-1** — The capability "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance" cannot be decomposed into a Step Implementation with a checkable acceptance criterion, because "sem impacto na performance" has no numeric or structural definition and the element that would demonstrate it (a browser uploading 10 GB) is deferred with `videos/DD-01`. An implementer must ask "what proves this?": an API-contract test that drives multipart create→sign→complete→verify against real storage with a declared 10 GiB manifest? A resource-observation test (API memory/disk stays flat while parts are written)? Both? Explicit choice: fix the acceptance form in the phase plan (or in a TD Revision), then rerun `/plan-context videos`.
- **AMB-2** — "Reprodução via streaming (sem necessidade de download completo)" and "Download do vídeo pelo usuário" have no observable contract for this slice. `videos/TD-08` says the signed URL is issued by "the BFF (or API)", but with `next-frontend/` out of scope there is no BFF — and a `<video src>` needs a URL an anonymous viewer can request directly. Undefined: does the API expose a JSON endpoint returning the signed URL, a redirect endpoint (`302`) that `<video>` can point at, or both? Does download differ only by `response-content-disposition`? Explicit choice: state the exposed endpoint shape (and whether the signed URL itself is the deliverable) in the phase plan, or record it as a TD Revision, then rerun `/plan-context videos`.

### Missing Decisions

- **MD-1** — Two capabilities depend on a data shape no TD decides: "Processamento automático do vídeo após upload (extração de duração e metadados)" and "Geração automática de thumbnail a partir de um frame do vídeo". `videos/TD-05` decides *how* to extract (distro `ffprobe`/`ffmpeg` via `spawn`) but not *what persists* — which metadata fields (duration, width, height, codec, bitrate) are stored on `videos`, whether the thumbnail's storage key is a column or a derivable convention, and whether a processing failure records a reason. These columns are read by Phase 04's management dashboard (thumbnail, duration) and Phase 05's player, so the shape is a cross-phase contract, not a local detail. Explicit choice: run `/research videos` to add a TD with `Scope: Backend` covering the processing-result persistence model (which fields, thumbnail reference form, failure state), or defer the fields to Phase 04 with the deferral recorded in `## Non-UI / Deferred Capabilities`.

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ (UI scope not active for this phase — `## UI Inventory` is absent by design; `next-frontend/` is deferred.)

### Capability Consistency (slicing, phase mode only)

_None._ (Single slice for phase 3 — Check 8 suppressed.)

## Cross-slice Advisories

_Omitted — phase 3 has a single slice._

## Resolved Issues

_No issues resolved yet._
