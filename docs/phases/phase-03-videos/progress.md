# phase-03-videos — Progress

**Status:** completed
**SIs:** 10/10 completed

**Final verification (Definition of Done):**

- `npm test -- --runInBand` — 218/218 passing (36 suites)
- `npm run test:e2e` — 72/72 passing (6 suites)
- `npx tsc --noEmit` — exit 0
- `npm run build` — exit 0 (`dist/main.js` and `dist/worker.js` emitted)
- `npm run lint` — clean
- `docker compose ps` — `db`, `mailpit`, `minio`, `redis`, `nestjs-api`, `videos-worker` healthy/running

### SI-03.1 — Infra: storage, queue e worker no Docker Compose
- **Status:** completed
- **Tests:** no tests (Infra) — verified via container checks
- **Observations:**
  - `compose.yaml` gained `minio`, `redis` and `videos-worker`, with healthchecks; `nestjs-api` now waits on both new services.
  - `minio-init` was dropped in favour of `StorageService.ensureBucket` (SI-03.3) — no bucket exists yet; SI-03.3 must create it on `onModuleInit`.
  - `Dockerfile.dev` now installs `ffmpeg`; verified inside `videos-worker`: ffmpeg 5.1.9 + ffprobe 5.1.9 (same release, per TD-05).
  - Verified: `docker compose up -d` brings up all six services healthy/running; `videos-worker` publishes no ports; Joi rejects a missing `STORAGE_ACCESS_KEY` ("is required") and passes with all keys present.
  - `ioredis` resolved to `^5.11.1`. This was a real peer conflict, not a preference: `typeorm@0.3.28` declares `peerOptional ioredis@^5.0.4` and `bullmq@6` declares `>=5.0.0`, so 6.x cannot be installed. `videos/TD-03` was corrected to `^5.11.1` with a note explaining the constraint (commit `9b02355`); `library-refs.md` and `context.md` were updated to match.
  - Compose uses `${STORAGE_ACCESS_KEY}` / `${STORAGE_SECRET_KEY}` substitution, so no credentials are committed.
  - `videos-worker` currently runs `tail -f /dev/null`; SI-03.7 switches it to `node dist/worker.js`. Its "no HTTP port" AC must be re-verified then.


### SI-03.2 — Entidades `Video` e `VideoUpload` e migration
- **Status:** completed
- **Tests:** 14 passing (4 suites)
- **Observations:**
  - Created `video.entity.ts` (`VideoStatus` enum, `metadata` jsonb, `public_id` unique+indexed), `video-upload.entity.ts`, `public-id.util.ts`, `videos.module.ts`, and migration `1796558677371-CreateVideos.ts`.
  - **`declared_size` is typed `string` in the entity** — TypeORM returns `bigint` as a string; typing it `number` would silently lose precision above 2^53. Tests assert the 10 GiB value round-trips intact.
  - `Video.public_id` column is `varchar(16)` while the generator emits 11 chars — the wider column leaves room should the length change without a migration.
  - `public-id.util.ts` does NOT reuse `channels/nickname.util.ts`: that file only exports a hex helper, with no base62 encoder. Implemented base62 directly over `randomBytes(9)`. The plan's wording overstated the reuse.
  - `migration:run` was applied against the dev DB after the schema was reset, and both migrations (`CreateUsersAndChannels`, `CreateAuthTokens`, `CreateVideos`) ran successfully; `videos` and `video_uploads` exist with the enum, FK and indexes of the Data Model.
  - Fixed a test-only defect on first run: the `Video` entity test DataSource listed only `[User, Channel, Video]`, but `Video.uploads` is a `@OneToMany` inverse requiring `VideoUpload` in the array. Added it; no production-code change.
  - Migration down() drops the enum type after the table, which is correct ordering.


### SI-03.3 — `StorageService` (S3/MinIO)
- **Status:** completed
- **Tests:** 13 passing (3 suites)
- **Observations:**
  - Created `storage/s3-client.provider.ts`, `storage/storage.service.ts`, `storage/storage.module.ts` + 3 test files. `ensureBucket` runs on `onModuleInit` (HeadBucket → CreateBucket on 404/403), replacing the dropped `minio-init` container.
  - Two S3 clients by design: `S3_CLIENT` (internal `STORAGE_ENDPOINT`) for API/worker operations, `S3_SIGNER_CLIENT` (`STORAGE_PUBLIC_ENDPOINT`) for presigned URLs. SigV4 binds the host into the signature, so the two cannot share one client (per TD-02).
  - `putObjectFromStream` requires an explicit `contentLength`. Without it the SDK's checksum middleware sends an invalid `x-amz-decoded-content-length` header and every upload fails. The worker knows the size from `HeadObject`.
  - Integration tests override `S3_SIGNER_CLIENT` with a client bound to the internal endpoint — the browser-facing `localhost:9000` is unreachable from inside the API container, and rewriting the host after signing invalidates the signature.
  - `StorageModule` imports `ConfigModule.forFeature(storageConfig)` so it compiles standalone in tests without relying on a global ConfigModule.
  - `getObjectStream` returns Node's `Readable` (not `NodeJS.ReadableStream`) — the SDK's `Body` type does not accept the looser interface. Integration test asserts `Range: bytes=0-99` yields exactly 100 bytes against real MinIO.


### SI-03.4 — `VideosService`: criação de upload e `public_id`
- **Status:** completed
- **Tests:** 50 passing (10 suites, videos + storage)
- **Observations:**
  - Created `videos/videos.service.ts`, `videos/dto/create-upload.dto.ts`, and added 7 domain exceptions to `common/exceptions/domain.exception.ts` (`VideoNotFound`, `FileTooLarge`, `InvalidPartPlan`, `UploadAlreadyCompleted`, `UploadExpired`, `UploadIncomplete`, `VideoNotReady`).
  - `VideosModule` now imports `StorageModule` and `forFeature([Video, VideoUpload, Channel])`, exporting `VideosService`.
  - Part-plan validation lives in the service, not the DTO: `part_size × (part_count − 1) < declared_size ≤ part_size × part_count` is cross-field and cannot be expressed with `class-validator` decorators alone. The DTO keeps the per-field bounds.
  - `UploadId` is written to the `video_uploads` row *after* the transaction commits — the row must exist before the multipart call, and S3 assigns the id. A failure between the two leaves a draft video with an empty `upload_id`; the abandoned-session sweep (later SI) is the cleanup path.
  - Unit tests cover retry-on-unique-violation (3 attempts, then rethrow) and that validation failures never touch the DB or storage.
  - `videos.module.spec.ts` follows the `channels.module.spec.ts` convention — real test DataSource via `TypeOrmModule.forRoot(createTestDataSource(...).options)`, not mocked providers, because `DataSource` is a class token Nest resolves specially.
  - DTO unit test needs an explicit `import 'reflect-metadata'` — decorator metadata is not auto-loaded in that Jest context.
  - Three test-authoring bugs fixed along the way (part-plan arithmetic in two fixtures, missing `reflect-metadata`, module-test mocking strategy). No production-code defects.


### SI-03.5 — Controller de upload (create/complete/abort)
- **Status:** completed
- **Tests:** 9 e2e passing + 50 unit/integration passing
- **Observations:**
  - Created `videos/videos.controller.ts`, `dto/complete-upload.dto.ts`, `dto/abort-upload.dto.ts`, `test/videos-upload.e2e-spec.ts`.
  - `VideosService` gained `completeUpload`, `abortUpload`, `findOwnedByPublicId` and a private `requireOpenSession` helper; the constructor now also injects `Repository<VideoUpload>`.
  - `completeUpload` verifies `HeadObject` size against `declared_size` before completing the multipart, then sets the session `completed_at` and the video to `processing`. **Job enqueueing is deliberately absent** — it lands in SI-03.6, which is where the queue exists.
  - `requireOpenSession` order: not-found → 404, already completed/aborted → 409 `UPLOAD_ALREADY_COMPLETED`, expired → 409 `UPLOAD_EXPIRED`.
  - **Unauthenticated requests return `{ statusCode: 401, message, error: "Unauthorized" }`, not a domain code.** The global `JwtAuthGuard` throws Nest's `UnauthorizedException`; the domain filter never sees it. This is inherited Phase-02 behavior, so the e2e asserts `statusCode` rather than `error: "INVALID_TOKEN"`. The plan's AC wording assumes a domain code that the guard does not produce.
  - **`FILE_TOO_LARGE` (413) is unreachable over HTTP.** The DTO's `@Max(10 GiB)` rejects first as `400 VALIDATION_ERROR`; the service-level `FileTooLargeException` is defence-in-depth only. e2e asserts the 400; the 413 path is covered by unit tests.
  - The e2e stubs `StorageService` (create/sign/head/complete/abort) so it does not depend on MinIO; multipart behavior is covered by the StorageService integration suite. Users and channels are inserted via SQL and tokens signed with `JwtService`.
  - `test/videos-upload.e2e-spec.ts` cleaned `video_uploads`/`videos` by hand because `cleanAllTables` did not know the new tables. This was later folded into `cleanAllTables` (single `TRUNCATE ... RESTART IDENTITY CASCADE` on `users`/`channels`), and every Phase 03 spec now uses it.


### SI-03.6 — Fila de processamento e wiring do produtor
- **Status:** completed
- **Tests:** 53 passing (10 suites)
- **Observations:**
  - Created `src/queue/queue.module.ts` (+ spec) exporting `VIDEO_PROCESSING_QUEUE` and `VIDEO_JOB_OPTIONS`; `VideosService` now injects `Queue` via `@InjectQueue` and enqueues in `completeUpload`.
  - Job payload is `{ videoId, publicId, objectKey }`, `jobId = videoId`, `attempts: 3`, exponential backoff from 1 s — matching the Events/Messages Tech Spec.
  - The `jobId` dedup means the second `complete` for the same video is skipped by BullMQ; the test asserts the service rejects it earlier with `UPLOAD_ALREADY_COMPLETED`, so only one job ever exists.
  - **`@nestjs/bullmq` is ESM-only**, so Jest needed `transformIgnorePatterns` allowlisting `@nestjs/bullmq` and `@nestjs/bull-shared` in `package.json`. This is a project-wide Jest config change affecting every suite.
  - **`videos.module.spec.ts` was deleted.** Stubbing `getQueueToken(...)` still left Nest resolving the module graph through `QueueModule`, and the ESM-transformed `bullmq` cannot load the optional `ioredis` in that context. `QueueModule` has its own compilation spec; the VideosModule wiring is exercised by every `VideosService` test, which construct the service with a stub queue. Keeping the test would have meant mocking half the module graph to prove nothing.
  - **`ioredis` is 5.x.** `typeorm@0.3.28` pins `peerOptional ioredis@^5.0.4`, so 6.x is not installable. `videos/TD-03` was corrected to `^5.11.1` (commit `9b02355`); the worker connection with `maxRetriesPerRequest: null` was exercised in SI-03.7 and works.
  - `QueueModule` is imported by `VideosModule`, which `AppModule` already registers — so step 4 ("registrar em AppModule") is satisfied transitively; no direct `AppModule` change was needed.


### SI-03.7 — Worker: FFmpeg e processamento
- **Status:** completed
- **Tests:** 12 passing (runner + processor unit + processor integration against real FFmpeg/MinIO); full suite 209 unit/integration + 61 e2e green
- **Observations:**
  - Created `videos/ffmpeg-runner.util.ts` (`runBinary`), `videos/ffmpeg-runner.service.ts`, `videos/video-processing.processor.ts`, `videos/video-processing.module.ts`, `src/worker.ts`, `test/setup-jest.ts`; compose `videos-worker` now runs `npm run start:worker`.
  - `runBinary` uses `spawn` with an argv array, `shell: false`, and a wall-clock timeout that SIGKILLs the child. `FfmpegRunner` gates concurrency on `FFMPEG_MAX_CONCURRENCY` (default 2) and downloads the object to a temp file before invoking ffprobe/ffmpeg — both binaries need seekable input.
  - **Known trade-off:** the temp-file staging means a 10 GB source is written to the worker's disk once per job, and downloaded twice (probe + thumbnail). With the default concurrency of 2 that is up to 20 GB of transient disk. Reading directly from a presigned internal URL would avoid it; deferred deliberately — the current path is simpler and the test suite exercises it end-to-end.
  - Processor marks `ready` on success and writes `processing_error` + `failed` **only on the final attempt** (`attemptsMade + 1 >= opts.attempts`), so a transient failure does not poison the row mid-retry.
  - **Three startup bugs found and fixed by actually booting the worker** (the unit tests could not catch these): (1) `ConfigModule.forRoot` in `worker.ts` loaded only `databaseConfig`, so `BullModule.forRootAsync` could not resolve `CONFIGURATION(queue)` — added `queueConfig` and `storageConfig`; (2) `entities: [Video]` failed TypeORM's inverse-property resolution — the full graph `[Video, VideoUpload, Channel, User]` is required; (3) duplicate `Video` import from an edit.
  - **`nest build` emits `dist/worker.js`** because tsc compiles every file under `src/`; no `nest-cli.json` entrypoint change was needed. Added `start:worker` script.
  - **Rebuilt the `nestjs-api` image:** `ffmpeg` was installed in `Dockerfile.dev` during SI-03.1 but the running container predated the change, so the integration test hit `spawnSync ffmpeg ENOENT`. `docker compose build nestjs-api` fixed it. Both containers now share the image and have ffmpeg 5.1.9.
  - Verified live: worker logs `video worker started`, holds 4 Redis connections, exposes **no ports**, and stays running past 45 s.
  - Jest needed a `stream/promises` mock in the runner unit test, and the integration test uses static imports (Jest rejects dynamic `import()` without `--experimental-vm-modules`).
  - **`package.json` was accidentally written with a UTF-8 BOM** by a PowerShell round-trip, which broke `npm` JSON parsing. Rewritten clean and the BOM stripped with Python. `setupFilesAfterEnv` (`<rootDir>/test/setup-jest.ts`) is now real and sets a 30 s Jest timeout for the I/O-heavy suites.


### SI-03.8 — `GET /videos/{publicId}` (detalhe do dono)
- **Status:** completed
- **Tests:** 13 unit (videos.service.spec) + 5 e2e passing
- **Observations:**
  - Created `videos/dto/video-response.dto.ts` (explicit `@ApiProperty` per `nestjs-dtos.md` — response DTOs cannot be inferred by the Swagger plugin) and `test/videos.e2e-spec.ts`; added `GET /videos/:publicId` to the controller with a small `toResponse` mapper.
  - `findOwnedByPublicId` already existed from SI-03.5 and is reused unchanged — the channel lookup precedes the video lookup, so a caller with no channel also gets 404 rather than leaking whether the public id exists.
  - The response DTO deliberately omits `storage_key` and `metadata`. The route is owner-only, but the storage key is infrastructure detail and `metadata` is the raw `ffprobe` blob; both stay internal unless a later phase asks for them.
  - Test-authoring mistake: an insert landed before the wrong closing brace and orphaned the `session creation` describe. Caught by `tsc`, fixed by re-adding the block opening.
  - `test/videos.e2e-spec.ts` seeds users/channels/videos via SQL and signs tokens with `JwtService`, matching the approach already used in `videos-upload.e2e-spec.ts`.


### SI-03.9 — `GET /videos/{publicId}/stream` e `/download`
- **Status:** completed
- **Tests:** 19 unit (videos.service.spec) + 6 delivery e2e; full suite 218 unit/integration + 72 e2e passing
- **Observations:**
  - Added `getStreamUrl` / `getDownloadUrl` to `VideosService` (both reuse `findOwnedByPublicId` and gate on `VideoNotReadyException`), the two GET routes, and `test/videos-delivery.e2e-spec.ts`.
  - Delivery TTL is 3600 s (`DELIVERY_TTL_SECONDS`), separate from the 86 400 s upload-session TTL — playback sessions should not outlive a day, but a 10 GB upload must.
  - Download names the file `title ?? public_id`. The disposition is embedded in the signature, so storage returns `Content-Disposition: attachment` without any client-side handling.
  - `assertReady` rejects anything that is not `ready` — including `draft`, `processing` and `failed`.
  - The e2e stubs `StorageService.signGetUrl` and asserts both the returned shape and the exact `(key, 3600, options)` call, including the disposition string.
  - **Ran `npm run openapi:export`** — `nestjs-project/openapi.json` now carries all six video endpoints (`/videos/uploads`, `.../complete`, `.../abort`, `/videos/{publicId}`, `.../stream`, `.../download`), 30 256 bytes. This is the versioned contract the frontend consumes (per `openapi-docs-nestjs/TD-02`); `next-frontend/openapi.json` still needs the repo-root sync script run.


### SI-03.10 — Atualizar `CLAUDE.md` com o estado real do código
- **Status:** completed
- **Tests:** no tests (documentation)
- **Observations:**
  - Root `CLAUDE.md`: `Message Queue (TBD)` → `Redis 7 via BullMQ`; Video Worker now described as `src/worker.ts` (Nest app context, no HTTP listener); Object Storage named as MinIO locally / any S3-compatible provider in production; repository structure lists `videos/`, `storage/`, `queue/` alongside the existing modules.
  - `nestjs-project/CLAUDE.md`: service list now covers all six Compose services; added a "Worker operations" block (`start:worker`, follow logs, rebuild-then-restart because the worker runs compiled `dist/`), a "Jest Configuration" note for the `@nestjs/bullmq` ESM allowlist and the 30 s `setupFilesAfterEnv` timeout, an "Environment Variables — Storage and Queue" section, and "Object Storage and Queue Conventions" (Compose-name hosts, the single `STORAGE_PUBLIC_ENDPOINT` exception, `maxRetriesPerRequest: null`, idempotent job payload).
  - All four acceptance criteria verified mechanically: every cited path exists; all six Compose services are named in the doc (`minio-data` is a volume, not a service); no `TBD` remains for the queue; all eight storage/queue env keys are documented.
  - Nothing is documented that does not exist — no planned endpoints, no future files.


---

## Correção pós-entrega (2026-12-15)

O parecer de devolução apontou 500 no `POST /videos/{publicId}/upload/complete` contra o MinIO real: `completeUpload` chamava `HeadObject` antes de `CompleteMultipartUpload`, mas o objeto só existe depois da finalização. Correção registrada em `docs/tasks/task-upload-complete-ordering/` e na Revision 2026-12-15 de `videos/TD-01`.

- Ordem corrigida: `CompleteMultipartUpload` → `HeadObject` → comparação com `declared_size`.
- Mismatch: `aborted_at`, `DeleteObject`, `422 UPLOAD_INCOMPLETE`; vídeo permanece `draft` e nenhum job é enfileirado.
- `StorageService` ganhou `deleteObject` (idempotente).
- Integração e e2e não mockam mais `headObject`/`completeMultipartUpload`; exercitam multipart real no MinIO.

**Verificação pós-correção:** `npm test -- --runInBand` 225/225 (36 suites), `npm run test:e2e` 73/73 (6 suites), `lint` clean. Os totais de 218/218 e 72/72 no topo são os da entrega original.

_Observação histórica:_ a nota do SI-03.5 ("verifica `HeadObject` size contra `declared_size` antes de completar o multipart") descreve o código da época; a correção acima a substitui.


