---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-05T18:15:38-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-06T08:20:59-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-05T18:15:38-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-05T18:15:38-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-05T18:15:38-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-05T18:15:38-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-05T18:15:37-03:00"
  .claude/skills/testing-guide-nestjs-project/references/external-systems.md: "2026-12-05T18:15:37-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** `next-frontend/` video UI — this phase delivers the API, the worker, the infrastructure and the process artifacts only. The browser upload client was researched and parked as `videos/DD-01`.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/` — the phase adds the videos/storage/queue modules, the worker, the migration and the compose services (object storage, queue broker, worker).

**Deferred subprojects:** `next-frontend/` — browser upload client (DD-01) and the media player UI belong to a future phase.

**Sequencing notes:** Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 2:** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 4:** Gerenciamento de Vídeos e Canal — depends on Fase 02, Fase 03.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| videos/TD-01 | phase | Cross-layer | Upload Protocol for 10 GB Files | decided | A (Presigned S3 multipart, browser → storage direct) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| videos/TD-02 | phase | Backend | Object Storage Engine and Client SDK | decided | A (S3-compatible everywhere: MinIO dev/test + S3 prod, AWS SDK v3) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| videos/TD-03 | phase | Backend | Background Job Queue Technology | decided | A (BullMQ v6 + @nestjs/bullmq v12 + Redis 7) | bullmq, @nestjs/bullmq, ioredis |
| videos/TD-04 | phase | Backend | Video Processing Worker Deployment Topology | decided | A (Dedicated worker service / worker entrypoint) | @nestjs/bullmq |
| videos/TD-05 | phase | Backend | FFmpeg Binary and Invocation Strategy | decided | A (Distro ffmpeg + ffprobe installed in worker image, invoked via child_process.spawn) | — (distro ffmpeg/ffprobe; no npm dependency) |
| videos/TD-06 | phase | Backend | Video Draft Pre-Registration and Upload-Session Lifecycle | decided | A (Draft videos row + separate video_uploads multipart-session table) | — (TypeORM entities/migration only) |
| videos/TD-07 | phase | Cross-layer | Unique Video Identifier / URL Strategy | decided | B (Dedicated short public id in a unique column, ~11 chars base62) | — (crypto.randomBytes + existing base62 util) |
| videos/TD-08 | phase | Cross-layer | Media Delivery for Streaming and Download | decided | A (Presigned GET URLs issued by the BFF, browser → storage direct) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| videos/TD-09 | phase | Backend | Processing-Result Persistence Model | decided | A (Typed columns duration_seconds/width/height/thumbnail_key/processing_error + metadata jsonb remainder) | — (columns on existing videos entity; no new dependency) |

_Deferred, not a phase decision:_ `videos/DD-01` (Browser Upload Client) lives in the decisions doc's `## Deferred Decisions` section. Its scope is the frontend, which this phase does not deliver, so it is excluded from the index — see `## Non-UI / Deferred Capabilities`.

_Source files:_

- videos — `docs/decisions/technical-decisions-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | videos/TD-02 |
| Serviço de processamento em segundo plano (filas) | videos/TD-03, videos/TD-04, videos/TD-06 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | videos/TD-01 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | videos/TD-06 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | videos/TD-04, videos/TD-05, videos/TD-09 |
| Geração automática de thumbnail a partir de um frame do vídeo | videos/TD-05, videos/TD-09 |
| URL única por vídeo, sem conflito com outros vídeos | videos/TD-07 |
| Reprodução via streaming (sem necessidade de download completo) | videos/TD-08 |
| Download do vídeo pelo usuário | videos/TD-08 |

## Decisions Detail

### videos/TD-01

**Recommendation:** It is the only option that satisfies "10 GB without impacting performance" structurally: bytes never traverse the API, and per-part retry delivers the resume behavior the project plan demands. The size-cap gap is closed at the API layer (declared size ≤ 10 GiB on session creation, part-count/part-size bounds, `HeadObject` verification before `CompleteMultipartUpload`). Option B's hard cap and resumability are real, but paying for them by proxying every byte through the API is the wrong trade in this architecture. Option C is dominated.
**Libraries:** `@aws-sdk/client-s3@^3.1185.0`, `@aws-sdk/s3-request-presigner@^3.1185.0`
**Revisions:**
- 2026-12-06 — `Scope` remains Cross-layer, but the Cross-layer status refers to the FE↔BE *contract* (session creation, part signing, completion endpoints) only; the browser consumer is deferred to `DD-01` and is out of scope for this phase. The size-cap enforcement is validated in this phase by an API-contract E2E against the real MinIO container: multipart create → presign → part upload → complete → `HeadObject` verify, driven from a declared 10 GiB manifest, asserting the declared-size (>10 GiB) and part-count (>10,000) rejections. Rationale: clarifies the deferred-consumer boundary (IC-1) and gives the "sem impacto na performance" capability a checkable acceptance form now that the browser demonstration is deferred (AMB-1).

### videos/TD-02

**Recommendation:** It keeps one implementation, exercises the real multipart/Range semantics in dev and tests, and keeps production portable to any S3 provider. The cost is one Compose service and a deliberate two-endpoint config split. Option B is rejected because it cannot run the phase's core flow; the testing guide must be amended as part of this phase rather than followed into a dead end. Option C's missing presigned-part support is decisive against it for a direct-to-storage design.
**Libraries:** `@aws-sdk/client-s3@^3.1185.0`, `@aws-sdk/s3-request-presigner@^3.1185.0`

### videos/TD-03

**Recommendation:** This phase couples the queue to a long-running CPU-bound worker, where BullMQ's maturity (stalls, backoff, schedulers, explicit worker lifecycle) is worth one container. Option B is attractive for its zero-new-infra property and should be revisited if Redis becomes undesirable, but a new backend generation is not the place to start the project's first asynchronous pipeline. Option C is viable but loses the Nest integration that the rest of the codebase is built around.
**Libraries:** `bullmq@^6.7.12`, `@nestjs/bullmq@^12.0.2`, `ioredis@^5.11.1`

### videos/TD-04

**Recommendation:** The workload is the definition of "separate process" in BullMQ's own guidance, and the C4 diagram already models a distinct "Video Worker" container. The extra Compose service is small and buys isolation, independent scaling, and clean shutdown. Option C is the fallback if a second container is unacceptable; Option B should be avoided for CPU-bound FFmpeg.
**Libraries:** `@nestjs/bullmq@^12.0.2`

### videos/TD-05

**Recommendation:** One package, matching versions, arm64 support, no install-time download, and a thin `FfmpegRunner` service that is trivial to unit-test with a stubbed `spawn`. Invocation must use argument arrays (never a shell string), `-nostdin`, `-hide_banner -loglevel error`, a wall-clock timeout that kills the child, and concurrency bounded to the worker's capacity. Option B is the fallback if apt in the worker image is rejected; Option C is rejected outright.
**Libraries:** — (distro `ffmpeg`/`ffprobe` package; no npm dependency)

### videos/TD-06

**Recommendation:** It satisfies pre-registration literally while keeping the upload's mechanics in their own table, which is what lets Phase 04 evolve draft/publish without touching upload code. The extra table is small and its cleanup is exactly the abandoned-upload sweep this phase needs. Option B accumulates debt from the first re-upload; Option C violates the capability.
**Libraries:** — (TypeORM entities/migration only)

### videos/TD-07

**Recommendation:** It satisfies the plan's explicit "curta e única" requirement and keeps the public URL independent from both the PK and the mutable title, which is what a slug-only scheme cannot offer in Phase 03. Option A is the acceptable lower-complexity fallback if "short" is relaxed; Option C is structurally mismatched with the phase order.
**Libraries:** — (implemented with `crypto.randomBytes` + the same base62 encode already used by `channels/nickname.util.ts`; no new dependency)

### videos/TD-08

**Recommendation:** It is the only option that keeps 10 GB-scale media off the API while remaining compatible with `<video>` playback and streaming semantics. The strict-BFF rule is explicitly honored: the BFF issues the URL; the browser only receives an opaque, time-limited capability. Option B is the fallback if a hard "API is the only origin" constraint ever appears, at a large bandwidth cost. Option C is rejected.
**Libraries:** `@aws-sdk/client-s3@^3.1185.0`, `@aws-sdk/s3-request-presigner@^3.1185.0`
**Revisions:**
- 2026-12-06 — With `next-frontend/` out of scope, the API (not a BFF) issues the URL, and the observable contract is a **JSON endpoint returning the signed URL**: `GET /videos/{publicId}/stream` and `GET /videos/{publicId}/download` respond `{ url, expiresAt }`, typed in OpenAPI. Download is distinguished by a signed `response-content-disposition=attachment` on the returned URL rather than by a separate redirect endpoint. No 302 redirect endpoint is exposed in this phase. Rationale: gives streaming/download a decomposable shape for a backend-only slice (AMB-2) while keeping the bytes off the API.

### videos/TD-09

**Recommendation:** It makes the cross-phase reads explicit and cheap while keeping the long tail of `ffprobe` output without schema churn. `thumbnail_key` must be a column rather than a convention because Phase 04 replaces generated thumbnails with custom ones, which a derived key cannot express. Failure state is recorded as `processing_error` on the same row so the owner (Phase 04) and any retry path see why a run failed without joining the queue.
**Libraries:** — (columns on the existing `videos` entity; no new dependency)

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Adopt `@nestjs/config` because it guarantees NestJS 11 compatibility and its `registerAs` factory doubles as a DI token and a plain function usable by the TypeORM CLI.
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Validate env vars with Joi through `@nestjs/config`'s `validationSchema` for zero custom wiring and native string-to-number coercion.
**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Organize config as namespaced `registerAs` factories, one file per domain in `src/config/`, for clear boundaries, typed injection, and scalability.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Share the `databaseConfig` `registerAs` factory between `AppModule` and `data-source.ts` to avoid duplicated connection configuration.
**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Hash passwords with Argon2id at the OWASP baseline (19MiB memory, 2 iterations) since the greenfield project has no bcrypt legacy constraint.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Use custom NestJS guards with `@nestjs/jwt` only (implemented decision, diverging from the `@nestjs/passport` recommendation) to keep the dependency surface small.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Rotate refresh tokens on every use for automatic theft detection, accepting the DB write cost and mitigating races with a short grace period.
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Use random opaque email-confirmation and password-reset tokens stored in the database for revocability and future reuse.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Send transactional email via `@nestjs-modules/mailer` over SMTP with Handlebars templates, using MailHog/Mailpit locally and any SMTP provider in production.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Validate requests with class-validator plus class-transformer through NestJS's documented decorator-first approach.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Standardize errors with a custom domain exception filter returning `{ statusCode, error, message }` plus machine-readable domain codes for the frontend.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Rate-limit auth with `@nestjs/throttler` scoped to `AuthModule` via module-level `APP_GUARD`, using in-memory storage for this single-instance project.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Keep JWT as the refresh-token format (implemented decision, diverging from the opaque-token recommendation) to reuse `@nestjs/jwt` signing and verification.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Generate channel handles from the email prefix using a strict `[a-z0-9_]` allowlist with a `user_<random>` fallback.
**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Use a custom BFF cookie-based session with Route Handlers as the only NestJS caller instead of Auth.js, reducing blast radius and Next.js 16/React 19 compatibility risk.
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Store the session in one iron-session encrypted `httpOnly` cookie carrying `userId`, `email`, and `channelSlug`, simplifying logout and avoiding a per-render `/auth/me` call.
**Libraries:** `iron-session`

### phase-02-auth-frontend/TD-03

**Recommendation:** Refresh access tokens transparently in the BFF on 401 with single-flight deduplication, tested via MSW.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Build forms with react-hook-form plus a Zod resolver, matching shadcn's canonical form primitive and the project's Zod-first foundation.
**Libraries:** `react-hook-form`, `@hookform/resolvers`

### phase-02-auth-frontend/TD-05

**Recommendation:** Submit mutations through Route Handler POST plus client fetch so every mutation stays visible under `app/api/**`.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Deliver the server-rendered session to Client Components through an RSC Context Provider, avoiding first-render flicker and a new BFF endpoint.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Let the RSC process email-link tokens on first paint, using a Client form only for the reset password input.
**Libraries:** —

### next-frontend-config-base/TD-03

**Recommendation:** Adopt a strict BFF with a single server-only `API_URL` and Route Handlers as the only NestJS caller, eliminating CORS and public backend exposure.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** Use `@nestjs/swagger` with the CLI plugin and `classValidatorShim` to derive the OpenAPI spec from existing class-validator DTOs.
**Libraries:** `@nestjs/swagger`

### openapi-docs-nestjs/TD-02

**Recommendation:** Ship both the interactive Swagger UI and a generated static `openapi.json` to support offline codegen.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** Keep the Swagger UI exposed only in dev/staging, disabled in production via an env flag, with the committed `openapi.json` covering legitimate external consumption of the spec.
**Libraries:** —

### next-frontend-openapi-typing/TD-01

**Recommendation:** Generate contract types with `openapi-typescript` and call upstream through the thin `openapi-fetch` client.
**Libraries:** `openapi-typescript`, `openapi-fetch`

### next-frontend-openapi-typing/TD-03

**Recommendation:** Commit generated OpenAPI artifacts and enforce a CI freshness check so contract drift cannot merge.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, ... })`. _(from phase 01)_
- Config injected via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the factory also works as a plain import for non-DI contexts. _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'`, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_
- Every endpoint is protected by a global `JwtAuthGuard`; public routes opt out explicitly with `@Public()`. _(from phase 02)_
- Services throw `DomainException` subclasses (never NestJS HTTP exceptions); filters map them to `{ statusCode, error, message }`. _(from phase 02)_
- DTOs are `class-validator` classes; the Swagger CLI plugin infers `@ApiProperty` from them, so hand-written `@ApiProperty` is only for responses/unions. _(from phase 02)_
- Every controller carries `@ApiTags` plus `@ApiOperation` and one `@ApiResponse` per predictable status; error responses reference `ApiErrorEnvelope`. _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` was not initialized in that phase; UI surfaces started in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` was not initialized in that phase; UI surfaces started in a later phase. |
| Confirmação de conta via e-mail com link de ativação | deferred | phase-02-auth-frontend | UI landing screen de-scoped 2026-05-14; the FE confirmation flow moves to a future phase, backend unchanged. |
| Logout | deferred | phase-02-auth-frontend | The logout button lives inside the authenticated chrome (typically Phase 04); the BFF route handler ships now. |
| Recuperação de senha (destination screen / set-new-password) | deferred | phase-02-auth-frontend | `/forgot-password` ships this phase; the reset-password destination screen is absent from Figma. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth-frontend | Umbrella bullet requires the deferred confirmação and reset-password destination screens. |

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Browser upload client (multipart, progress, retry/resume) | deferred | `next-frontend/` video UI is out of scope for this phase (backend-only delivery). Researched and parked as DD-01. | `videos/DD-01` |

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache, BullMQ) | Unit: real lib with test config |
| Service with side-effect dep (email, storage, queue) | Integration: real capture service (Mailpit / MinIO) or documented adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — no unit tests |
| DTO | E2E: one validation-wiring test per endpoint |
| Guard | E2E; unit only if complex internal logic |
| Pipe / Interceptor | Unit (and/or E2E) |
| Exception Filter | Unit + E2E |
| Worker / background processor | Integration: enqueue a job and assert the processing outcome (real broker) |

_Note: `references/external-systems.md` § "Object Storage — Local Filesystem" (local FS in dev/tests) is superseded for this phase by `videos/TD-02` — MinIO is required because presigned direct upload cannot be exercised against a local filesystem. `references/external-systems.md` § "Message Queue — Real (Docker)" applies with BullMQ + Redis, which is now decided (`videos/TD-03`)._

### next-frontend

_Deferred subproject for this phase — the browser upload client is recorded as `videos/DD-01`; testing requirements apply when the frontend video UI enters scope._
