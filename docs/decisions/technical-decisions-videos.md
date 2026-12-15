---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-05
scope_description: "Phase 03 — video ingestion: object storage, 10GB upload protocol, background queue and worker topology, FFmpeg metadata/thumbnail pipeline, draft pre-registration lifecycle, unique video URLs, and streaming/download delivery."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — owns the new upload/storage/queue/worker surface: `StorageModule` (S3 client), `VideosModule` (draft pre-registration, upload-session endpoints, unique-URL generation, delivery-URL issuance), the worker bootstrap that consumes the processing queue, FFmpeg invocation, and the compose additions (object storage + queue broker + worker service).
- `next-frontend/` — **out of scope for this phase** (backend-only delivery). The browser side of the 10GB upload was researched and parked as DD-01 (Deferred Decisions) so the work is not lost; the delivery contracts shared with the backend are TD-01, TD-07 and TD-08.

> Cross-doc anchors (already decided — do NOT reopen):
> - **Error envelope + domain exceptions:** `phase-02-auth/TD-07` — every new endpoint returns `{ statusCode, error, message }`; services throw `DomainException` subclasses, filters map them.
> - **Validation:** `phase-02-auth/TD-06` — `class-validator` DTOs behind the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`).
> - **Auth:** `phase-02-auth/TD-02` / `TD-09` — global `JwtAuthGuard` with `@Public()` opt-out; Bearer access tokens; upload endpoints are authenticated (no `@Public()`).
> - **Config:** `phase-01-configuracao-base/TD-01..TD-04` — one `registerAs()` factory per domain in `src/config/`, Joi schema in `env.validation.ts`, Docker service names as hosts.
> - **OpenAPI contract chain:** `openapi-docs-nestjs/TD-01..TD-03` (backend emits `openapi.json`) and `next-frontend-openapi-typing/TD-01..TD-05` (FE consumes generated `paths`, aliases in `lib/api/contracts.ts`). Every new endpoint in this phase must ship with Swagger decorators so the contract stays complete — `nestjs-controllers.md` makes an undocumented endpoint an incomplete change.
> - **Strict BFF:** `next-frontend-config-base/TD-03` — browser never calls the NestJS API directly; it calls same-origin `/api/**` Route Handlers. Media bytes are the one deliberate exception — the BFF *issues* storage URLs, and the browser then talks to object storage (see TD-08).
> - **FE session:** `phase-02-auth-frontend/TD-01..TD-07` — iron-session cookie, transparent refresh, Route-Handler mutations. Upload-signing endpoints in the BFF reuse the same `upstream` client.
> - **Test fakes already chosen:** `next-frontend-msw-foundation/TD-01..TD-04` (MSW upstream handlers per domain) and `testing-guide-nestjs-project` § External System Strategies (Postgres real; Mailpit real; **object storage documented as "local filesystem in dev/tests"** — TD-02 below supersedes that clause for the storage path, because presigned direct uploads cannot be exercised against a local filesystem).

---

## TD-01: Upload Protocol for 10 GB Files

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The project plan calls out that a 10 GB upload must not stall the system and must survive connection drops ("permita retomar em caso de falha de conexão"). Three protocol families are realistic, and the choice fixes both the API surface (TD-06's session endpoints) and the browser client (TD-09). Non-negotiable constraint from the C4 diagram: `Frontend -> Object Storage` ("Streams", HTTPS), i.e. media bytes are not expected to flow through the API.

Enforcement fact that shapes every option: **a presigned single `PUT` cannot cap body size**, and `createPresignedPost`'s `content-length-range` only applies to a single-part POST (≤5 GiB). Any "max 10 GB" guarantee must therefore come from the API's own record of the declared size plus a post-upload verification (`HeadObject`/`CompleteMultipartUpload`), not from the signing call alone. S3 hard limits: 5 MiB minimum non-final part, 10,000 parts max — 10 GB needs multipart.

**Options:**

### Option A: Presigned S3 multipart, browser → storage direct
API creates the multipart upload (`CreateMultipartUpload`), signs each `UploadPart` URL (`getSignedUrl`, 15-min default), and `CompleteMultipartUpload`s the ETag list. The browser uploads parts straight to storage; only metadata and part-signing requests touch the API.

- **Pros:** The API never handles a 10 GB body — no proxy bandwidth, no container disk, no memory pressure; horizontal API scaling is unaffected by uploads. Per-part retry gives resume-after-drop; uploaded parts survive a page reload. Native `Range`/206 support for later streaming (TD-08). Matches the C4 "Frontend → Object Storage" edge.
- **Cons:** Bucket CORS must expose `ETag` or `Complete` cannot be assembled. Client complexity lives in the FE (part sizing, concurrency, ETag collection, abort). Size cap is not enforced by the URL — must validate the declared size at session creation and verify with `HeadObject` before completing. Requires abandoned-upload cleanup (`ListMultipartUploads`/`AbortMultipartUpload` + a lifecycle backstop; MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle action).

### Option B: tus resumable protocol (`@tus/server` + `@tus/s3-store`)
A resumable-upload server mounted in the API (Express 5: `all('/*splat')`, not `all('*')`), writing chunks to S3 server-side as 8 MiB parts.

- **Pros:** Protocol-level resumability with mature clients (`tus-js-client`, `@uppy/tus`); hard `maxSize` enforcement (`413 MaxFileExceeded` via `StreamLimiter`); no custom signing endpoints; expired-upload cleanup built into the store.
- **Cons:** **All 10 GB flows through the API container** (CPU, memory, egress), which is exactly what the C4 edge and the "sem impacto na performance" requirement push against; needs reverse-proxy body-limit/buffering tuning; no first-party Nest adapter (mount via `MiddlewareConsumer`); `tus-node-server` is deprecated — the maintained split is `@tus/*` v2, which changed to WHATWG `Request`/`Response`.

### Option C: Proxied multipart through Nest (Multer disk storage / busboy)
`FileInterceptor` with `diskStorage` receives the file, the service re-reads and pushes it to storage.

- **Pros:** Single integration point; API owns the bytes and can enforce `limits.fileSize`; no bucket CORS or signing.
- **Cons:** Doubles I/O (10 GB written to the container, then read again); container ephemeral disk becomes a capacity constraint; `memoryStorage` is disqualified outright (10 GB RSS per concurrent upload). Makes the API the bandwidth bottleneck. Directly contradicts the C4 diagram and the performance requirement.

**Recommendation: Option A (presigned multipart)** — it is the only option that satisfies "10 GB without impacting performance" structurally: bytes never traverse the API, and per-part retry delivers the resume behavior the project plan demands. The size-cap gap is closed at the API layer (declared size ≤ 10 GiB on session creation, part-count/part-size bounds, `HeadObject` verification before `CompleteMultipartUpload`). Option B's hard cap and resumability are real, but paying for them by proxying every byte through the API is the wrong trade in this architecture. Option C is dominated.

**Decision:** A (Presigned S3 multipart, browser → storage direct)

**Libraries:** `@aws-sdk/client-s3@^3.1185.0`, `@aws-sdk/s3-request-presigner@^3.1185.0`

**Revisions:**
- 2026-12-06 — `Scope` remains Cross-layer, but the Cross-layer status refers to the FE↔BE *contract* (session creation, part signing, completion endpoints) only; the browser consumer is deferred to `DD-01` and is out of scope for this phase. The size-cap enforcement is validated in this phase by an API-contract E2E against the real MinIO container: multipart create → presign → part upload → complete → `HeadObject` verify, driven from a declared 10 GiB manifest, asserting the declared-size (>10 GiB) and part-count (>10,000) rejections. Rationale: clarifies the deferred-consumer boundary (IC-1) and gives the "sem impacto na performance" capability a checkable acceptance form now that the browser demonstration is deferred (AMB-1).
- 2026-12-15 — Corrects the verification order. `HeadObject` cannot run before `CompleteMultipartUpload`: a multipart object does not exist until completion, so a pre-complete `HeadObject` always fails with 404/NotFound. The implementation must complete the multipart first, then `HeadObject` to confirm the stored size. This supersedes the "verify with `HeadObject` before completing" clause in Option A's Cons and the corresponding end of the Recommendation sentence; the enforcement-fact paragraph ("post-upload verification") and the 2026-12-06 Revision already describe the correct order (complete → `HeadObject` verify). Because `CompleteMultipartUpload` consumes the `UploadId`, a size mismatch closes the session (`aborted_at`), removes the just-completed object with `DeleteObject`, and returns `422 UPLOAD_INCOMPLETE`; the video stays `draft` and no job is enqueued. Rationale: the pre-complete order produced a 500 against real MinIO and was masked by mocked `headObject`/`completeMultipartUpload` in the test suites.

---

## TD-02: Object Storage Engine and Client SDK

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The C4 diagram says "S3 or MinIO". Nothing storage-related exists today: `compose.yaml` has only `db` and `mailpit`, `package.json` has no S3 dependency, and `env.validation.ts` has no storage keys. TD-01 (presigned multipart) and TD-08 (presigned GET) both require a real S3 API implementation, which makes dev/test fidelity the central question.

Docker constraint: the API signs URLs, the **browser** consumes them, so the endpoint baked into the signature must be browser-reachable (`localhost:9000` in dev) while the API itself may reach storage over the Compose network (`minio:9000`). These are two different hostnames for the same bucket — a config split that must exist (signer endpoint vs internal endpoint), not something to improvise per call.

**Options:**

### Option A: S3-compatible everywhere — MinIO in dev/test Compose, S3 (or compatible) in prod — via AWS SDK v3
One code path: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (v3.1185.x), `forcePathStyle: true` and a custom `endpoint` when pointing at MinIO.

- **Pros:** Dev and tests exercise the real API surface — multipart, `Range`/206, ETag, bucket CORS, presigned expiry. No second implementation to keep in sync, no adapter abstraction to design. Single SDK for API and worker; near-daily releases; `HeadObject`/`GetObject`/`ListMultipartUploads` all present. MinIO is S3-compatible for the full multipart set and runs as one Compose service.
- **Cons:** Adds a container and a set of env keys (`STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, credentials, bucket). URL signing binds the host header, so the public-vs-internal endpoint split must be configured deliberately. MinIO has documented gaps: no `AbortIncompleteMultipartUpload` lifecycle action, `ListMultipartUploads` requires the exact object prefix. **Supersedes the testing guide's "local filesystem in dev/tests" storage clause** — that strategy cannot host a presigned direct upload.

### Option B: Local-filesystem adapter in dev/test, S3 in prod (as the testing guide currently states)
A `StorageService` interface with two adapters; tests and local dev use a temp directory.

- **Pros:** No extra container; fast tests; no credentials or bucket setup locally. Matches the existing `testing-guide-nestjs-project` external-systems doc verbatim.
- **Cons:** The local adapter cannot faithfully implement presigned multipart, `Range`, ETag collection, or bucket CORS — so the single riskiest flow in the phase (10 GB browser upload) is never exercised in dev. Presigned URLs are impossible without building a signing/proxy service over HTTP, which is a re-implementation of S3's upload API. Two adapters drift; tests validate the wrong implementation.

### Option C: MinIO JavaScript SDK (`minio` 8.0.7)
MinIO's first-party client for all environments.

- **Pros:** Purpose-built, bundled types, simple server-side streaming (`putObject(stream, size)`), `presignedPostPolicy` with `setContentLengthRange`.
- **Cons:** **No first-party presigned-multipart-part helper** — direct browser multipart would require hand-building `?uploadId=&partNumber=` presigned URLs, an undocumented/untyped path. Slower maintenance cadence and narrower engine range than the AWS SDK. Locks production to a MinIO-flavoured API instead of portable S3.

**Recommendation: Option A (S3-compatible everywhere via AWS SDK v3)** — it keeps one implementation, exercises the real multipart/Range semantics in dev and tests, and keeps production portable to any S3 provider. The cost is one Compose service and a deliberate two-endpoint config split. Option B is rejected because it cannot run the phase's core flow; the testing guide must be amended as part of this phase rather than followed into a dead end. Option C's missing presigned-part support is decisive against it for a direct-to-storage design.

**Decision:** A (S3-compatible everywhere: MinIO dev/test + S3 prod, AWS SDK v3)

**Libraries:** `@aws-sdk/client-s3@^3.1185.0`, `@aws-sdk/s3-request-presigner@^3.1185.0`

---

## TD-03: Background Job Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** FFmpeg work must run outside the request cycle, with retries, visibility, and recovery from worker crashes. The stack today has PostgreSQL 17 and **no Redis**. Phase 02 deliberately avoided Redis for token storage, so adding a broker is a real cost that must be justified rather than inherited. The worker must pick up one job per uploaded video and be idempotent if redelivered.

**Options:**

### Option A: BullMQ v6 + `@nestjs/bullmq` v12 + Redis 7
Redis-backed queue with first-party Nest integration (`BullModule.forRoot`, `@Processor`, `WorkerHost`).

- **Pros:** First-party Nest module (peer range covers Nest 11). Retries with fixed/exponential backoff, `jobId`-based deduplication, job schedulers (delayed cleanup), stalled-job detection with `maxStalledCount`, concurrency and rate limiting, and explicit graceful shutdown (`worker.close()`). The documented and recommended shape for CPU-heavy jobs is a dedicated worker process, which TD-04 adopts.
- **Cons:** Adds a Redis 7 service and its config/healthcheck. `removeOnComplete` interacts badly with `jobId` dedup (the duplicate is no longer detected). A custom `Worker` connection must set `maxRetriesPerRequest: null`. BullMQ v6 removed legacy repeatable jobs — use `upsertJobScheduler`.

### Option B: BullMQ v6 with its PostgreSQL backend (`createPostgresBackend` / `backendFactory`)
Same BullMQ API and Nest module, backed by the existing PostgreSQL via `LISTEN/NOTIFY`.

- **Pros:** No new infrastructure — reuses `db`. Keeps `@nestjs/bullmq`, retries, dedup, and schedulers; `BullRootModuleOptions.backendFactory` / `RegisterQueueOptions.backendFactory` are exposed in `@nestjs/bullmq` 12.
- **Cons:** A brand-new backend (v6, 2026) — far less operational history than Redis. Tuning depends on `pg.Pool`/`max_connections`; `prefix` unsupported (use `schema`); queue load shares the database that serves requests. Betting the core async pipeline on the newest code path is the main risk.

### Option C: pg-boss v12
Postgres-backed job queue with no Nest wrapper.

- **Pros:** Only PostgreSQL, no broker. v12 has retries (`retryLimit` default 2, exponential `retryBackoff`), delayed jobs (`startAfter`), cron (`schedule`), dead-letter queues and `redrive`, groups, and graceful `stop()`.
- **Cons:** **No official Nest package** — hand-written `OnModuleInit`/`OnApplicationShutdown` wrapper. `createQueue()` is required before `send()` since v10. Retry units are seconds (not ms), and there is no archive table in v12 — both frequently misremembered. Fewer primitives than BullMQ for job-level events and concurrency tuning.

**Recommendation: Option A (BullMQ + Redis)** — this phase couples the queue to a long-running CPU-bound worker, where BullMQ's maturity (stalls, backoff, schedulers, explicit worker lifecycle) is worth one container. Option B is attractive for its zero-new-infra property and should be revisited if Redis becomes undesirable, but a new backend generation is not the place to start the project's first asynchronous pipeline. Option C is viable but loses the Nest integration that the rest of the codebase is built around.

**Decision:** A (BullMQ v6 + @nestjs/bullmq v12 + Redis 7)

**Libraries:** `bullmq@^6.7.12`, `@nestjs/bullmq@^12.0.2`, `ioredis@^5.11.1`

**Note (resolved at install time):** `ioredis@6` cannot be used here — `typeorm@0.3.28` declares `peerOptional ioredis@^5.0.4`, and `bullmq@6` declares `ioredis >=5.0.0`. `ioredis@^5.11.1` is the version that satisfies both, so the project pins 5.x. BullMQ's client APIs used by this phase (`maxRetriesPerRequest: null`, `Worker`/`Queue` connections) are unchanged between 5.x and 6.x.

---

## TD-04: Video Processing Worker Deployment Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** FFmpeg is CPU-bound and can run for minutes on a 10 GB input. Where the consumer runs determines whether an HTTP server stalls, how the worker scales, and how `compose.yaml` grows. The BullMQ docs explicitly warn that synchronous CPU work in the same process blocks lock renewal and causes stalled jobs; they recommend sandboxed processors or a separate process for this workload. Depends on TD-03 (queue technology).

**Options:**

### Option A: Dedicated worker service (same image, worker entrypoint)
A `videos-worker` Compose service runs a Nest bootstrap that imports only the worker modules (`BullModule`, `VideosModule`, `StorageModule`, `ConfigModule`) — no HTTP listener. `nestjs-api` produces jobs; the worker consumes them.

- **Pros:** FFmpeg cannot starve the HTTP event loop. Worker restarts/crashes do not drop the API; worker concurrency can be raised independently of API replicas. Clean shutdown semantics (`enableShutdownHooks`, `worker.close()`). Straightforward to test the processor in isolation (unit + integration) because it is a plain Nest context.
- **Cons:** Second Compose service and a second entrypoint to maintain (`worker.ts` + `nest-cli` config). Shared image must not accidentally boot HTTP. Local dev needs both containers up to see end-to-end processing.

### Option B: In-process processor inside `nestjs-api`
`@Processor('video-processing')` registered in `AppModule`; the API process consumes jobs.

- **Pros:** One container, one entrypoint, simplest wiring; shared DI and code.
- **Cons:** FFmpeg competes with request handling for CPU and the event loop; BullMQ lock renewal can be delayed past `lockDuration` → spurious stalls; scaling the worker means scaling the API; a worker-triggered restart bounces the whole API. Contradicts the "sem impacto na performance" requirement in spirit.

### Option C: BullMQ sandboxed child-process processors launched by the API
`@Processor` with a sandboxed processor file; BullMQ forks a child process per job.

- **Pros:** Event-loop isolation without a second container; simpler ops than A.
- **Cons:** Still shares the API container's CPU/memory limits and cannot be scaled independently; processor file paths must survive `dist/` compilation and `nest build` asset handling; harder to run/test standalone.

**Recommendation: Option A (dedicated worker service)** — the workload is the definition of "separate process" in BullMQ's own guidance, and the C4 diagram already models a distinct "Video Worker" container. The extra Compose service is small and buys isolation, independent scaling, and clean shutdown. Option C is the fallback if a second container is unacceptable; Option B should be avoided for CPU-bound FFmpeg.

**Decision:** A (Dedicated worker service / worker entrypoint)

**Libraries:** `@nestjs/bullmq@^12.0.2`

---

## TD-05: FFmpeg Binary and Invocation Strategy

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker needs two binaries: `ffprobe` (metadata) and `ffmpeg` (thumbnail). `fluent-ffmpeg` is formally deprecated ("no longer works properly with recent ffmpeg versions", repository readonly) — it is listed only to rule it out. The remaining question is how the binaries reach the worker image and how they are invoked. Licensing and architecture support matter: `ffprobe-static@3.1.0` has **no linux-arm64 build** and calls `process.exit(1)` at import on unsupported platforms; `ffmpeg-static@5.3.0` bundles ffmpeg 6.1.1 under GPL-3.0-or-later and downloads the binary during `npm install`.

**Options:**

### Option A: Distro ffmpeg + ffprobe installed in the worker image, invoked via `child_process.spawn`
`apt-get install -y ffmpeg` in the worker Dockerfile (Debian slim), then `spawn(ffmpeg, args)` / `spawn(ffprobe, args)`.

- **Pros:** `ffmpeg` and `ffprobe` come from the same package, so versions always match. Works on x64 and arm64. No install-time network download; the base image digest pins the version. Distro security patches apply. The only dependency is the binary path, so services stay testable (inject a runner; stub `spawn` in unit tests).
- **Cons:** Image grows by roughly a few hundred MB. FFmpeg version is pinned to the Debian release rather than chosen by the project. Requires the worker image to diverge from the plain `node:*-slim` dev image.

### Option B: `ffmpeg-static` (6.1.1) + `@ffprobe-installer/ffprobe`, invoked via `spawn`
Both binaries as npm packages.

- **Pros:** Version is declared in `package.json`; no apt in the image; `ffmpeg-static` ships statically linked Linux builds. Deterministic npm-only install (with `FFMPEG_BINARIES_URL` override for mirrors).
- **Cons:** `ffmpeg-static` downloads its binary at install time (network required; per-platform reinstall). GPL-3.0-or-later. `ffprobe-static` is stale (4.0.2, 2022) and unusable on arm64; substituting `@ffprobe-installer/ffprobe` means two packages with different versions and separate platform matrices — the exact drift Option A avoids.

### Option C: `fluent-ffmpeg` wrapper
Chainable API (`ffmpeg(file).screenshots(...)`, `ffmpeg.ffprobe(...)`).

- **Pros:** Terse call sites; `@types/fluent-ffmpeg` exists.
- **Cons:** **Deprecated and unmaintained**; the publisher states it no longer works properly with recent FFmpeg. Adds `async`/`which` transitively. Hides the process invocation, which is precisely the part that needs timeouts, `-nostdin`, and kill-on-shutdown. Disqualified.

**Recommendation: Option A (distro binaries + `spawn`)** — one package, matching versions, arm64 support, no install-time download, and a thin `FfmpegRunner` service that is trivial to unit-test with a stubbed `spawn`. Invocation must use argument arrays (never a shell string), `-nostdin`, `-hide_banner -loglevel error`, a wall-clock timeout that kills the child, and concurrency bounded to the worker's capacity. Option B is the fallback if apt in the worker image is rejected; Option C is rejected outright.

**Decision:** A (Distro ffmpeg + ffprobe installed in the worker image, invoked via `child_process.spawn`)

**Libraries:** — (distro `ffmpeg`/`ffprobe` package; no npm dependency)

---

## TD-06: Video Draft Pre-Registration and Upload-Session Lifecycle

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Serviço de processamento em segundo plano (filas)"

**Context:** The video row must exist *before* the bytes land (the capability requires it), and every subsequent step — part signing, completion, enqueue, processing, failure — updates that row. The model chosen here is inherited by Phase 04's draft→publication flow, so it should separate the video's editorial lifecycle from the mechanics of a single upload attempt. Depends on TD-01 (session needs an `uploadId`/key) and TD-02 (storage keys).

Two axes are being conflated if a single status enum tries to express both: "has the bytes arrived and are they processed?" and, from Phase 04, "is it a draft, published, unlisted?". The research should fix the *structure*, not the final enum vocabulary.

**Options:**

### Option A: `videos` row as draft + separate `video_uploads` (multipart session) table
When the upload starts, one transaction inserts the `videos` row (owner, generated unique identifier, lifecycle status `draft`) and one `video_uploads` row (`video_id`, storage `upload_id`, object key, declared size, part size, `expires_at`, `completed_at`/`aborted_at`). Completion transitions the video to `processing`; the worker to `ready` or `failed`.

- **Pros:** One video can later be re-uploaded (new session row) without duplicating the video or losing history. Abandoned-upload cleanup scans a table that holds only upload mechanics. Phase 04's draft/publish state lives on `videos` and is untouched by upload plumbing. Partial state is explicit (a `draft` video with an open session is "in progress").
- **Cons:** Two tables and a transaction at session creation. Every upload operation joins or looks up by `upload_id`.

### Option B: `videos` row with upload-session fields inline
No second table: `upload_id`, `object_key`, `declared_size`, `upload_expires_at` columns on `videos`.

- **Pros:** One table; fewer joins; simplest queries for the happy path.
- **Cons:** Upload mechanics pollute the editorial entity that Phase 04 must manage. Re-upload/retry has nowhere clean to live (either overwrite the fields and lose history, or add more columns). Cleanup queries and the video entity's meaning drift over time.

### Option C: Upload session first, `videos` row created on completion
An `uploads` table exists from the start; the `videos` row is inserted only when the upload completes.

- **Pros:** Clean separation, no empty draft rows for abandoned uploads.
- **Cons:** **Contradicts the phase capability** "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload". Also leaves nothing for the client to reference (video ID in progress UI) until the very end. Listed only to rule out.

**Recommendation: Option A (draft row + session table)** — it satisfies pre-registration literally while keeping the upload's mechanics in their own table, which is what lets Phase 04 evolve draft/publish without touching upload code. The extra table is small and its cleanup is exactly the abandoned-upload sweep this phase needs. Option B accumulates debt from the first re-upload; Option C violates the capability.

**Decision:** A (Draft `videos` row + separate `video_uploads` multipart-session table)

**Libraries:** — (TypeORM entities/migration only)

---

## TD-07: Unique Video Identifier / URL Strategy

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** The project plan's "Pontos de Atenção" is explicit: "cada vídeo precisa de uma URL curta e única que nunca conflite com outro vídeo". In Phase 03 the video has no title yet (titles arrive in Phase 04), so a human slug cannot be the primary identifier at creation time. The identifier also appears in the playback URL (TD-08) and in the FE route that Phase 05 builds. The storage object key should derive from the same identifier so a video's media is trivially locatable.

**Options:**

### Option A: Use the UUID primary key in the public URL (`/videos/{uuid}`)
- **Pros:** Zero extra machinery — the PK is already a UUID and unique by definition; no collision handling; unguessable. One canonical identifier everywhere (DB, storage key prefix, API, URL).
- **Cons:** 36-character URLs — arguably not "curta"; ugly to share. Public identity is coupled to the internal PK, so hiding/rotating it later is a migration.

### Option B: Dedicated short public identifier in a unique column (`/videos/{publicId}`, ~11 chars base62/nanoid)
A `public_id` column with a unique index, generated at draft creation; collisions handled by unique-constraint retry (the same pattern `ChannelsService` already uses for nicknames).

- **Pros:** Meets "curta e única" literally; URLs around 11–12 characters. Public identity is decoupled from the PK (rotatable, hideable). Storage key can be `videos/{public_id}/…`, keeping objects addressable without a DB join. Uniqueness is enforced by the database, not convention.
- **Cons:** Extra column, unique index, and a generate-and-retry loop at every draft creation. Every lookup by public URL indexes `public_id` rather than the PK (a second index).

### Option C: Human slug derived from the title (YouTube-style, with a short suffix)
- **Pros:** Readable, SEO-friendly; matches "video sharing platform" expectations.
- **Cons:** **The title does not exist when the video is pre-registered** (Phase 04 owns titles), so the slug could only be assigned later — requiring the URL to change, or to be a slug+suffix that is really Option B in disguise. Renaming a video would either break links or require a redirect table.

**Recommendation: Option B (dedicated short public id)** — it satisfies the plan's explicit "curta e única" requirement and keeps the public URL independent from both the PK and the mutable title, which is what a slug-only scheme cannot offer in Phase 03. Option A is the acceptable lower-complexity fallback if "short" is relaxed; Option C is structurally mismatched with the phase order.

**Decision:** B (Dedicated short public id in a unique column, ~11 chars base62)

**Libraries:** — (implemented with `crypto.randomBytes` + the same base62 encode already used by `channels/nickname.util.ts`; no new dependency)

**Note (version check at decision time):** `nanoid@6` was the obvious candidate but is unusable in this backend: it is ESM-only (`"type": "module"`, no CJS entry) and its `engines` field is `^22 || ^24 || >=26`, while `Dockerfile.dev` pins `node:25.6.0-slim` — and Node 25 is not in that range. `nanoid@5` is also ESM-only. The project already generates short random identifiers with `crypto.randomBytes().toString('hex')`; the same module will expose a base62 encoder for the ~11-char `public_id`, keeping the unique-index + retry-on-collision pattern that `ChannelsService` already uses.

---

## TD-08: Media Delivery for Streaming and Download

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** The C4 diagram has `Frontend -> Object Storage` ("Streams", HTTPS) and the plan requires playback to start without downloading the whole file. The BFF is the *issuer* of the media URL, not the carrier of the bytes. `<video>` elements cannot attach an `Authorization` header, which constrains the delivery mechanism. Download and streaming share one mechanism, differing in `response-content-disposition`.

**Options:**

### Option A: Presigned `GET` URLs issued by the BFF, browser → storage direct
The BFF (or API) returns a short-lived signed URL; the browser sets it as `<video src>` (Range requests handled by storage, `206` responses) or follows it to download (`response-content-disposition=attachment` via signed query parameters). Signed URLs are bearer tokens: authorization happens at issue time.

- **Pros:** No media bytes through the API; storage handles `Range`/206 natively and can later sit behind a CDN. `<video>` works without custom headers. Download uses the same primitive with a different disposition. Matches the C4 edge exactly.
- **Cons:** Signed URL expiry bounds a long playback session (needs a refresh strategy or a generous TTL). The storage endpoint must be browser-reachable, so the same public-vs-internal endpoint split as TD-02 applies. Anyone holding the URL can fetch it until it expires — TTL is the only revocation lever. `response-*` overrides must be part of the signature (AWS SDK signs them).

### Option B: API-proxied streaming (`GET /videos/:id/stream` relays `Range` to storage)
- **Pros:** The API remains the only origin; per-request authorization with the iron-session cookie; storage URLs never reach the browser; no CORS concerns.
- **Cons:** Every video byte flows through the API — bandwidth and CPU become the platform bottleneck, scaling is poor, and the C4 diagram is contradicted. Requires parsing/forwarding `Range` and propagating `206`/`Content-Range` correctly. Slower first byte than direct storage.

### Option C: Public bucket / unsigned object URLs
- **Pros:** Trivial; CDN-friendly.
- **Cons:** No authorization at all — unlisted videos would be publicly enumerable, defeating the visibility model the plan requires. Disqualified.

**Recommendation: Option A (presigned GET)** — it is the only option that keeps 10 GB-scale media off the API while remaining compatible with `<video>` playback and streaming semantics. The strict-BFF rule is explicitly honored: the BFF issues the URL; the browser only receives an opaque, time-limited capability. Option B is the fallback if a hard "API is the only origin" constraint ever appears, at a large bandwidth cost. Option C is rejected.

**Decision:** A (Presigned GET URLs issued by the BFF, browser → storage direct)

**Libraries:** `@aws-sdk/client-s3@^3.1185.0`, `@aws-sdk/s3-request-presigner@^3.1185.0`

**Revisions:**
- 2026-12-06 — With `next-frontend/` out of scope, the API (not a BFF) issues the URL, and the observable contract is a **JSON endpoint returning the signed URL**: `GET /videos/{publicId}/stream` and `GET /videos/{publicId}/download` respond `{ url, expires_at }` (snake_case, matching every other field in this API), typed in OpenAPI. Download is distinguished by a signed `response-content-disposition=attachment` on the returned URL rather than by a separate redirect endpoint. No 302 redirect endpoint is exposed in this phase. Both endpoints are owner-only in Phase 03; anonymous playback and the public/unlisted model arrive with Phase 04/05. Rationale: gives streaming/download a decomposable shape for a backend-only slice (AMB-2) while keeping the bytes off the API.

---

## TD-09: Processing-Result Persistence Model

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** TD-05 decides *how* the worker extracts media data (`ffprobe`/`ffmpeg` via `spawn`) but not *what it writes back*. The worker's output is consumed beyond this phase: Phase 04's management dashboard lists each video's thumbnail and duration, Phase 05's player needs the aspect ratio to lay out the element, and both read the `videos` row rather than the stored file. `ffprobe` returns dozens of fields; persisting all of them naively pushes the selection problem onto every reader. The decision therefore fixes the **shape of the contract** between the worker and all later phases: which fields are first-class columns, how the thumbnail is referenced, and how a failed run is recorded.

**Options:**

### Option A: Typed columns for the contract fields + `jsonb` for the remainder
`videos` gains `duration_seconds` (numeric), `width`/`height` (int), `thumbnail_key` (varchar, nullable) and `processing_error` (text, nullable); a `metadata jsonb` column holds the rest of the `ffprobe` payload.

- **Pros:** The fields Phase 04/05 actually query are typed, indexed and constrained — `duration` can be `NOT NULL` whenever `status = 'ready'`. The dashboard and player read plain columns, no JSON traversal. `thumbnail_key` as a column is the only shape that can also hold a *custom* thumbnail (Phase 04 replaces the generated frame), because a key convention cannot express "this one is user-supplied". The `jsonb` tail keeps codec/bitrate/fps available without a migration per field.
- **Cons:** Two places to look (columns vs `jsonb`) — the line "what graduates to a column" has to be respected. Extra columns on the editorial entity (mitigated: they are all nullable until processing completes).

### Option B: Everything in a single `metadata jsonb`
One column holds the complete `ffprobe` output; status stays a separate column.

- **Pros:** Zero schema churn as `ffprobe` output evolves; nothing is lost.
- **Cons:** No type safety and no way to enforce "duration exists when ready". Every reader parses JSON and must defend against missing keys. Dashboard listing by duration/thumbnail becomes JSON-path queries. The contract between worker and later phases stays implicit — exactly the gap that produced this TD.

### Option C: Derive everything — no persisted results
Only `status` is stored; the thumbnail lives at a convention key (`videos/{public_id}/thumbnail.jpg`) and duration/aspect ratio are read from the file on demand.

- **Pros:** Minimal schema; nothing to keep in sync.
- **Cons:** The Phase 04 dashboard lists hundreds of videos with thumbnail and duration — reading each file on demand is not viable. A convention key cannot represent a custom thumbnail. Aspect ratio read per request would make the player depend on the worker's binary at serve time. Disqualified against the explicit Phase 04/05 reads.

**Recommendation: Option A (typed columns + `jsonb` remainder)** — it makes the cross-phase reads explicit and cheap while keeping the long tail of `ffprobe` output without schema churn. `thumbnail_key` must be a column rather than a convention because Phase 04 replaces generated thumbnails with custom ones, which a derived key cannot express. Failure state is recorded as `processing_error` on the same row so the owner (Phase 04) and any retry path see why a run failed without joining the queue.

**Decision:** A (Typed columns `duration_seconds`/`width`/`height`/`thumbnail_key`/`processing_error` + `metadata jsonb` remainder)

**Libraries:** — (columns on the existing `videos` entity; no new dependency)

---

## Deferred Decisions

Decisions researched for this phase but **not in its scope**. They are recorded so the research is not lost, and are excluded from the Decisions Index / capability coverage because the phase is backend-only.

### DD-01 (was TD-09): Browser Upload Client

**Status:** deferred — `next-frontend/` video UI is out of scope for Phase 03.

**Scope:** Frontend

**Capability (deferred):** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** Given TD-01 Option A, the browser must run a multipart upload: choose a part size (≥5 MiB, ≤10,000 parts), upload parts concurrently, collect `ETag`s, retry failures, surface progress, and resume after a reload. That is a substantial amount of correctness-critical code. Uppy 6's `@uppy/aws-s3` no longer has a separate `aws-s3-multipart` package — it handles single and multipart, defaulting to multipart above 100 MiB, and takes exactly one signing mode (`signRequest`, `getCredentials`, or `companionEndpoint`). The FE already has a strict-BFF upstream client (`lib/api/upstream.ts`) to reach the signing endpoints. Depends on TD-01 (protocol) and TD-02 (storage).

**Options:**

### Option A: Uppy headless — `@uppy/core` + `@uppy/aws-s3` with `signRequest`
Uppy orchestrates the multipart flow and calls our BFF signing endpoint for each part; optional `@uppy/golden-retriever` + service worker for resume of large local files.

- **Pros:** Part concurrency, retry, chunk sizing (`getChunkSize`, auto-corrected to the 5 MiB–10 GiB/10k-part bounds), ETag collection and completion are already implemented and widely used. Headless mode lets the upload page keep the project's own UI/tokens instead of adopting the Dashboard. `signRequest` keeps credentials server-side (the safe default per Uppy's docs). Resume across reload is a documented, tested path (golden-retriever; note its IndexedDB cap is 10 MiB/file without a service worker, so the service-worker option is required for 10 GB).
- **Cons:** A sizeable dependency with its own API surface. The BFF must implement the signing endpoints with shapes Uppy expects (`createMultipartUpload`, `signPart`, `completeMultipartUpload`, `abortMultipartUpload`, `listParts`) — that is TD-01's API contract, typed through `paths`. Uppy 6 renamed/reworked the signing options, so older examples are stale.

### Option B: Hand-rolled multipart client (`fetch`/XHR)
Read the file in slices, `PUT` each part to its signed URL, track ETags, complete.

- **Pros:** No dependency; total control of UI, retry policy, and telemetry; the contract is exactly what the BFF exposes.
- **Cons:** Part concurrency limits, per-part retry/backoff, abort, ETag ordering, progress aggregation, and resume state are all re-implemented — for a 10 GB upload these are exactly the failure modes that matter. Higher bug surface and more test work for a commodity problem.

### Option C: tus client (`@uppy/tus` / `tus-js-client`)
- **Pros:** Mature resumability; small and focused.
- **Cons:** Only valid if TD-01 chose Option B (tus). With TD-01 Option A it does not apply; listed to record the pairing constraint.

**Recommendation: Option A (Uppy headless with `signRequest`)** — the multipart mechanics are the risk, not the UI, and Uppy removes that risk while remaining headless so the project's design system stays in charge. The BFF signing surface is small and fits the existing Route-Handler + `upstream` pattern. Option B remains a reasonable fallback if the dependency is unacceptable; Option C is contingent on TD-01.

**Decision:** _[deferred — reconsider when `next-frontend/` video upload enters scope]_

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Cross-layer | Upload protocol for 10 GB files | A (Presigned S3 multipart, browser → storage direct) | A (Presigned S3 multipart, browser → storage direct) |
| TD-02 | Backend | Object storage engine and client SDK | A (S3-compatible everywhere: MinIO dev/test + S3 prod, AWS SDK v3) | A (S3-compatible everywhere: MinIO dev/test + S3 prod, AWS SDK v3) |
| TD-03 | Backend | Background job queue technology | A (BullMQ v6 + @nestjs/bullmq v12 + Redis 7) | A (BullMQ v6 + @nestjs/bullmq v12 + Redis 7) |
| TD-04 | Backend | Video processing worker deployment topology | A (Dedicated worker service / worker entrypoint) | A (Dedicated worker service / worker entrypoint) |
| TD-05 | Backend | FFmpeg binary and invocation strategy | A (Distro ffmpeg + ffprobe, invoked via spawn) | A (Distro ffmpeg + ffprobe, invoked via spawn) |
| TD-06 | Backend | Video draft pre-registration and upload-session lifecycle | A (Draft `videos` row + separate `video_uploads` table) | A (Draft videos row + separate video_uploads table) |
| TD-07 | Cross-layer | Unique video identifier / URL strategy | B (Dedicated short public id, unique column) | B (Dedicated short public id, unique column) |
| TD-08 | Cross-layer | Media delivery for streaming and download | A (Presigned GET URLs, browser → storage direct) | A (Presigned GET URLs, browser → storage direct) |
| TD-09 | Backend | Processing-result persistence model | A (Typed columns + jsonb remainder) | A (Typed columns `duration_seconds`/`width`/`height`/`thumbnail_key`/`processing_error` + `metadata jsonb`) |

_Deferred (not part of this phase's Decisions Index):_ DD-01 (was TD-09) — Browser upload client — deferred with `next-frontend/` video UI.

---

## Notes for downstream pipeline

- **Dependency chain:** TD-01 drives TD-06 (session endpoints) and TD-08 (delivery); the browser client that consumes them is deferred (DD-01) with the frontend video UI. TD-02 must land before TD-01's signing code and TD-04's worker storage access. TD-04 depends on TD-03. TD-05 depends only on TD-04's existence (it is the worker's toolchain). TD-07 is independent of the upload mechanics but feeds the storage key layout and TD-08's URL shape.
- **TD-02 supersedes one clause of an existing convention:** `testing-guide-nestjs-project/references/external-systems.md` § "Object Storage — Local Filesystem" says dev/tests use a local filesystem. If TD-02 Option A is chosen, that section must be revised (real MinIO container; a `StorageService` abstraction may still exist as a seam for unit tests, but integration tests use the S3 API). This is a documentation change owned by the phase's SI work, not a separate research item.
- **Docker/Compose additions implied by the recommendations:** `minio` (with a published API port and a console), `redis` (healthcheck), and `videos-worker` services; the worker image adds the ffmpeg package. All hosts must use Compose service names (`minio`, `redis`) per CLAUDE.md, except the *public* signing endpoint, which must be the browser-reachable host (`localhost:9000` in dev) — a deliberate, documented split.
- **Env keys implied:** a `storage` namespace (`STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET`, `STORAGE_FORCE_PATH_STYLE`) and a `queue` namespace (`REDIS_HOST`, `REDIS_PORT`) — each as a `registerAs()` factory per `phase-01-configuracao-base/TD-03`, plus Joi entries. The exact key names are an SI detail; the *existence* of these two namespaces is a consequence of TD-02/TD-03.
- **Phase 04 inheritance:** TD-06's lifecycle status on `videos` is the surface Phase 04 extends with draft→published and public/unlisted. TD-07's `public_id` is what Phase 04's edit and Phase 05's player route operate on. Do not collapse these in later phases without superseding the TD.
- **Upload limits policy (not a TD — an implementation parameter):** 10 GiB declared maximum, per-part size between 5 MiB and 5 GiB, part count ≤ 10,000, signing URL TTL ~15 min for parts and the completion call, abandoned-session expiry (e.g., 24 h) enforced by a scheduled sweep plus a bucket lifecycle backstop where the provider supports it. These are parameters to be fixed in the phase plan, not competing designs.
- **Out-of-scope observations (note as separate tasks, do not act here):** `nestjs-project/Dockerfile.dev` is `node:25.6.0-slim` while `nestjs-project/CLAUDE.md` states Node 22 — reconcile the base image before adding SDKs with engine constraints. *(This already constrained TD-07: `nanoid` is ESM-only and excludes Node 25, so the `public_id` is generated with `crypto.randomBytes` instead.)* `next-frontend/` currently has `lib/api/types.gen.ts` but no `openapi.json` at its root despite the documented sync pipeline — verify the committed pair before the phase adds endpoints.
- **`Renders in:` markers** are intentionally omitted: no TD here is FE-runtime architectural-transversal. TD-01/07/08 render through the normal API contracts of the receiving phase. DD-01 (browser client) is deferred with the frontend video UI.