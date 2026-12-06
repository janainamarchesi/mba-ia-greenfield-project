---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-06T08:21:23-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-06T08:21:04-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-06T08:20:59-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-05T18:15:38-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar a ingestão de vídeos do StreamTube no `nestjs-project/`: armazenamento de arquivos (vídeos e thumbnails), processamento em segundo plano via fila, upload de até 10GB sem impacto na performance, pré-cadastro automático do vídeo como rascunho, extração automática de duração e metadados, geração automática de thumbnail a partir de um frame, URL única por vídeo, reprodução via streaming e download — produzindo upload de até 10GB funcional, processamento automático, streaming funcionando e URLs únicas geradas.

---

## Step Implementations

### SI-03.1 — Infra: storage, queue e worker no Docker Compose

**Description:** Adicionar os serviços de infraestrutura que o restante da fase depende — armazenamento de objetos, broker de filas e o serviço de worker — e registrar os namespaces de configuração que eles expõem.

**Technical actions:**

1. Adicionar o serviço `minio` ao `nestjs-project/compose.yaml` — porta de API publicada, console e healthcheck HTTP em `/minio/health/live` (per `videos/TD-02`). Imagem: `alpine/minio:latest-release`, porque a imagem oficial `minio/minio` foi removida do Docker Hub e o `quay.io/minio` exige autenticação nesta rede — o engine continua sendo MinIO; só a origem da imagem mudou
2. Adicionar o serviço `redis` ao `compose.yaml` — com healthcheck, adicionado ao `depends_on` de `nestjs-api` (per `videos/TD-03`)
3. Adicionar o serviço `videos-worker` ao `compose.yaml` — mesma imagem, `command: tail -f /dev/null` nesta etapa (o entrypoint `node dist/worker.js` só existe a partir do SI-03.7, que troca o `command`), `depends_on: db, redis, minio` (per `videos/TD-04`)
4. Instalar `ffmpeg` no `Dockerfile.dev` (`apt-get install -y ffmpeg`, junto de `procps curl`) — o pacote traz `ffmpeg` e `ffprobe` do mesmo release, que é a decisão do `videos/TD-05`. A imagem é compartilhada por `nestjs-api` e `videos-worker` (per `videos/TD-04`), então o binário fica disponível nos dois containers
5. Criar `src/config/storage.config.ts` e `src/config/queue.config.ts` — `registerAs('storage', ...)` e `registerAs('queue', ...)` (per `phase-01-configuracao-base/TD-03`); registrar ambos em `AppModule`
6. Estender `src/config/env.validation.ts` (Joi) e `.env.example` com as chaves de storage e queue (per `phase-01-configuracao-base/TD-02`)

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` sobe `minio`, `redis` e `videos-worker` com status `running` — o worker ainda usa `tail -f /dev/null` nesta etapa; o entrypoint real entra no SI-03.7
- O `minio` fica `healthy` (healthcheck HTTP em `/minio/health/live`)
- O bucket configurado é criado pela API no bootstrap (`StorageService.ensureBucket`, SI-03.3) — não há container `minio-init`
- Iniciar a aplicação sem `STORAGE_ACCESS_KEY` ou sem `REDIS_HOST` falha na validação Joi do bootstrap
- `docker compose exec videos-worker ffmpeg -version` e `ffprobe -version` retornam código 0

---

### SI-03.2 — Entidades `Video` e `VideoUpload` e migration

**Description:** Criar as duas entidades da fase e a migration que as materializa, incluindo o gerador do `public_id` curto.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — colunas conforme o Data Model, `status` enum `('draft','processing','ready','failed')`, `metadata` jsonb (per `videos/TD-06`, `videos/TD-09`)
2. Criar `src/videos/entities/video-upload.entity.ts` — colunas conforme o Data Model, com `expires_at` indexado (per `videos/TD-06`)
3. Criar `src/videos/public-id.util.ts` — gera 11 caracteres base62 a partir de `crypto.randomBytes`, reutilizando a codificação base62 de `channels/nickname.util.ts` (per `videos/TD-07`)
4. Gerar e revisar a migration via `npm run migration:generate -- src/database/migrations/CreateVideos`
5. Criar `src/videos/videos.module.ts` — `TypeOrmModule.forFeature([Video, VideoUpload])`, registrar em `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique `public_id`, defaults, enum constraint on `status` | `src/videos/entities/video.entity.integration-spec.ts` |
| `VideoUpload` | Integration: FK, nullable `completed_at`/`aborted_at`, index on `expires_at` | `src/videos/entities/video-upload.entity.integration-spec.ts` |
| `public-id.util.ts` | Unit: charset/length, uniqueness across N draws | `src/videos/public-id.util.spec.ts` |
| `VideosModule` | Unit: compilation with `forFeature` wiring | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` cria `videos` e `video_uploads` com as colunas, constraints e índices do Data Model
- Duas inserções com o mesmo `public_id` falham por violação de unique
- `status` aceita somente os quatro valores do enum; qualquer outro é rejeitado
- Um `Video` recém-criado tem `status = 'draft'` e `duration_seconds`/`width`/`height`/`thumbnail_key` nulos

---

### SI-03.3 — `StorageService` (S3/MinIO)

**Description:** Encapsular o cliente S3 e as operações que a API e o worker usam — multipart, presigned URLs e verificação.

**Technical actions:**

1. Criar `src/storage/storage.service.ts` — cliente `S3Client` com `endpoint`, `forcePathStyle` e credenciais do namespace `storage` (per `videos/TD-02`)
2. Implementar `createMultipartUpload`, `signUploadPart`, `completeMultipartUpload` e `abortMultipartUpload` (per `videos/TD-01`)
3. Implementar `headObject` (verificação de tamanho), `getObjectStream` com `Range`, e `putObjectFromStream` (worker) (per `videos/TD-02`)
4. Implementar `ensureBucket` — `HeadBucket` e `CreateBucket` quando ausente, chamado no `onModuleInit` (não há container `minio-init`; per `videos/TD-02`)
4. Implementar `signGetUrl` com `response-content-disposition` opcional e `signUploadPart` com TTL alinhado ao `expires_at` da sessão (per `videos/TD-08`)
5. Criar `src/storage/storage.module.ts` — provider `StorageService`, exports, `isGlobal` não
6. Prover **dois** clientes S3: `S3_CLIENT` (endpoint interno, usado pela API e pelo worker) e `S3_SIGNER_CLIENT` (endpoint público, usado só para assinar). O SigV4 cobre o host, então uma URL assinada com o endpoint interno não é acessível pelo navegador — é a materialização do split `STORAGE_ENDPOINT` / `STORAGE_PUBLIC_ENDPOINT` do `videos/TD-02`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Unit: presign shape/TTL e `HeadObject` mapping (client mockado) | `src/storage/storage.service.spec.ts` |
| `StorageService` | Integration: multipart create→upload→complete contra MinIO real | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Contra o MinIO do Compose, criar → enviar → completar um multipart produz um objeto cujo `HeadObject.ContentLength` iguala a soma dos bytes enviados
- `signGetUrl` com `response-content-disposition=attachment` produz URL assinada que, quando baixada, responde com esse header
- `getObjectStream` com `Range: bytes=0-99` retorna exatamente 100 bytes
- `signUploadPart` respeita o TTL solicitado

---

### SI-03.4 — `VideosService`: criação de upload e `public_id`

**Description:** Implementar o pré-cadastro do vídeo como rascunho e a abertura da sessão multipart, com a validação de limites de tamanho.

**Technical actions:**

1. Criar `src/videos/videos.service.ts` — `createUploadSession(user, dto)`: cria `Video` (`status: 'draft'`, `storage_key = videos/{public_id}/source`) + `VideoUpload` em transação (per `videos/TD-06`)
2. Gerar `public_id` com retry em violação de unique (máx. 3) (per `videos/TD-07`)
3. Validar limites: `declared_size ≤ 10 GiB` → `FILE_TOO_LARGE`; plano de partes → `INVALID_PART_PLAN` (per `videos/TD-01`)
4. Chamar `StorageService.createMultipartUpload` e assinar cada `UploadPart`, devolvendo `parts` (per `videos/TD-01`)
5. Criar `src/videos/dto/create-upload.dto.ts` — `class-validator` conforme as Validation Rules, com documentação Swagger via plugin

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: branch logic — tamanho/plano inválidos, retry de `public_id`, transação (repos mockados) | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: persiste `Video` + `VideoUpload`, `storage_key` derivado do `public_id` | `src/videos/videos.service.integration-spec.ts` |
| `CreateUploadDto` | Unit: validação de limites (via `validate`) | `src/videos/dto/create-upload.dto.spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `createUploadSession` persiste `Video` com `status = 'draft'` e `VideoUpload` ligado a ele na mesma transação
- Um `public_id` já existente é regenerado (retry) sem falhar a operação
- `declared_size` > 10 GiB levanta `FILE_TOO_LARGE` sem persistir nada
- `part_count` > 10,000 ou plano inconsistente levanta `INVALID_PART_PLAN` sem persistir nada
- O `storage_key` retornado é exatamente `videos/{public_id}/source`

---

### SI-03.5 — Controller de upload (create/complete/abort)

**Description:** Expor os três endpoints de sessão de upload documentados em API Contracts, delegando toda a regra ao `VideosService`.

**Technical actions:**

1. Criar `src/videos/videos.controller.ts` — `@Controller('videos')`, `@ApiTags('videos')`, `@ApiBearerAuth('access-token')` em todos os métodos (per `nestjs-controllers.md`)
2. `POST /videos/uploads` → 201 (per `videos/TD-01`, `videos/TD-06`)
3. `POST /videos/{publicId}/upload/complete` → 202, chamando `completeUpload` (verifica `HeadObject`, enfileira job) (per `videos/TD-03`)
4. `POST /videos/{publicId}/upload/abort` → 204 (per `videos/TD-01`)
5. Documentar cada status previsível com `@ApiResponse` e `ApiErrorEnvelope` (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosController` (upload) | E2E: 201/202/204 + códigos de erro | `test/videos-upload.e2e-spec.ts` |

**Dependencies:** SI-03.4

**Acceptance criteria:**

- `POST /videos/uploads` autenticado com payload válido retorna `201` com `video.public_id`, `upload.upload_id` e `parts[]`
- `POST /videos/uploads` sem token retorna `401` com `errorCode: "INVALID_TOKEN"`
- `POST /videos/uploads` com `declared_size` acima de 10 GiB retorna `413` com `errorCode: "FILE_TOO_LARGE"`
- `POST /videos/{publicId}/upload/complete` com partes válidas retorna `202` e o vídeo passa a `processing`
- `POST /videos/{publicId}/upload/complete` após `expires_at` retorna `409` com `errorCode: "UPLOAD_EXPIRED"`
- `POST /videos/{publicId}/upload/abort` retorna `204` e a sessão não pode mais ser completada

---

### SI-03.6 — Fila de processamento e wiring do produtor

**Description:** Registrar a fila `video-processing` no `@nestjs/bullmq` e publicar o job a partir do `VideosService`.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` — `BullModule.forRootAsync` injetando `queueConfig` (per `videos/TD-03`)
2. `BullModule.registerQueue({ name: 'video-processing' })` e exportar o provider (per `videos/TD-03`)
3. Em `VideosService.completeUpload`, enfileirar `{ videoId, publicId, objectKey }` com `jobId = videoId`, `attempts: 3`, backoff exponencial (per `videos/TD-03`)
4. Importar `QueueModule` em `VideosModule`; registrar em `AppModule`
5. Configurar `ioredis` com `maxRetriesPerRequest: null` para a conexão do worker (per `library-refs.md` § Connection constraint)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueModule` | Unit: compilation with `forRootAsync` + `registerQueue` | `src/queue/queue.module.spec.ts` |
| `VideosService` (enqueue) | Integration: `completeUpload` adiciona exatamente um job com `jobId = videoId` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.4

**Acceptance criteria:**

- Completar um upload adiciona exatamente um job em `video-processing` com `jobId` igual ao id do vídeo
- Um segundo `complete` para o mesmo vídeo não adiciona job duplicado
- O job carrega `videoId`, `publicId` e `objectKey`
- O módulo compila com `forRootAsync` injetando `queueConfig.KEY`

---

### SI-03.7 — Worker: FFmpeg e processamento

**Description:** Implementar o consumidor da fila no serviço dedicado — extração de metadados, thumbnail e persistência do resultado.

**Technical actions:**

1. Criar `src/videos/ffmpeg-runner.service.ts` — executa `spawn` com array de argumentos, `-nostdin`, `-hide_banner -loglevel error`, timeout que mata o processo, concorrência limitada (per `videos/TD-05`)
2. Implementar `probeMetadata(key)` via `ffprobe -v error -print_format json -show_format -show_streams` (per `videos/TD-05`)
3. Implementar `generateThumbnail(key)` via `ffmpeg -ss <t> -i <in> -frames:v 1 -vf "thumbnail,scale=320:-2" -q:v 2` (per `videos/TD-05`)
4. Criar `src/videos/video-processing.processor.ts` — `@Processor('video-processing')` estendendo `WorkerHost`; grava `duration_seconds`/`width`/`height`/`thumbnail_key`/`metadata`, `status = 'ready'`; em falha final grava `processing_error` + `status = 'failed'` (per `videos/TD-09`)
5. Criar `src/worker.ts` — bootstrap Nest sem listener HTTP, com `app.enableShutdownHooks()`; ajustar `nest-cli.json` se necessário
6. Trocar o `command` do serviço `videos-worker` no `compose.yaml` de `tail -f /dev/null` para `node dist/worker.js`, e confirmar que `npm run build` produz `dist/worker.js` (per `videos/TD-04`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `FfmpegRunner` | Unit: monta argv correto, timeout mata o filho, `spawn` stubado | `src/videos/ffmpeg-runner.service.spec.ts` |
| `VideoProcessingProcessor` | Unit: branches ready/failed, idempotência (serviços mockados) | `src/videos/video-processing.processor.spec.ts` |
| `VideoProcessingProcessor` | Integration: job real → vídeo `ready` com metadados e thumbnail persistidos | `src/videos/video-processing.processor.integration-spec.ts` |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- Processar um vídeo de teste deixa `status = 'ready'`, `duration_seconds` > 0, `width`/`height` preenchidos e `thumbnail_key` não nulo
- `metadata` contém o codec e o bitrate reportados pelo `ffprobe`
- Processar o mesmo `jobId` duas vezes produz o mesmo resultado (idempotente)
- Uma falha de FFmpeg após 3 tentativas deixa `status = 'failed'` e `processing_error` preenchido
- `videos-worker` encerra graciosamente com jobs ativos drenando (sem listener HTTP)
- `videos-worker` sobe com `node dist/worker.js` e permanece `running` sem expor porta

---

### SI-03.8 — `GET /videos/{publicId}` (detalhe do dono)

**Description:** Expor a leitura de um vídeo para o dono, devolvendo o estado de processamento e os metadados extraídos.

**Technical actions:**

1. Implementar `findOwnedByPublicId(user, publicId)` no `VideosService` — 404 `VIDEO_NOT_FOUND` quando não existe ou não pertence ao chamador (per `videos/TD-07`)
2. Adicionar `GET /videos/{publicId}` ao controller, retornando os campos do Data Model conforme API Contracts (per `videos/TD-09`)
3. Documentar com `@ApiOperation`/`@ApiResponse` incluindo `VIDEO_NOT_FOUND`
4. Criar `src/videos/dto/video-response.dto.ts` — response DTO com `@ApiProperty` (per `nestjs-dtos.md`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` (find) | Unit: 404 quando não é dono; retorno do shape | `src/videos/videos.service.spec.ts` |
| `GET /videos/{publicId}` | E2E: 200 shape completo, 404, 401 | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.7

**Acceptance criteria:**

- `GET /videos/{publicId}` do dono retorna `200` com todos os campos do Data Model, inclusive `duration_seconds`/`thumbnail_key`
- `GET /videos/{publicId}` de um vídeo de outro usuário retorna `404` com `errorCode: "VIDEO_NOT_FOUND"`
- `GET /videos/{publicId}` sem token retorna `401`
- Um vídeo `failed` retorna `200` com `processing_error` preenchido

---

### SI-03.9 — `GET /videos/{publicId}/stream` e `/download`

**Description:** Emitir as URLs assinadas de reprodução e download, restritas ao dono nesta fase.

**Technical actions:**

1. Implementar `getStreamUrl(user, publicId)` — 409 `VIDEO_NOT_READY` se `status != 'ready'`; retorna `{ url, expires_at }` com TTL 3600 (per `videos/TD-08`)
2. Implementar `getDownloadUrl(user, publicId)` — `signGetUrl` com `response-content-disposition=attachment` (per `videos/TD-08`)
3. Adicionar os dois `GET` ao controller com `@ApiResponse` para 200/404/409 (per `openapi-docs-nestjs/TD-01`)
4. Reutilizar `findOwnedByPublicId` para a checagem de dono (per `videos/TD-07`)
5. Rodar `npm run openapi:export` e commitar `nestjs-project/openapi.json` atualizado — o artefato é versionado e é o contrato consumido pelo frontend (per `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` (delivery) | Unit: 409 para não-`ready`; URL e TTL via `StorageService` mockado | `src/videos/videos.service.spec.ts` |
| Delivery endpoints | E2E: 200 `{ url, expires_at }`, 409, 404, 401 | `test/videos-delivery.e2e-spec.ts` |

**Dependencies:** SI-03.8

**Acceptance criteria:**

- `GET /videos/{publicId}/stream` de um vídeo `ready` retorna `200` com `url` e `expires_at`
- A URL de `/stream` busca com `Range` e responde `206` contra o MinIO
- `GET /videos/{publicId}/download` retorna URL cujo download responde `Content-Disposition: attachment`
- `stream`/`download` de um vídeo que não está `ready` retornam `409` com `errorCode: "VIDEO_NOT_READY"`
- `stream`/`download` de vídeo de outro usuário retornam `404`

---

### SI-03.10 — Atualizar `CLAUDE.md` com o estado real do código

**Description:** Refletir no `CLAUDE.md` da raiz e no `nestjs-project/CLAUDE.md` o que passou a existir nesta fase, sem citar arquivo ou comportamento inexistente.

**Technical actions:**

1. Atualizar o `CLAUDE.md` da raiz: substituir `Message Queue (TBD)` pela tecnologia decidida em `videos/TD-03`; mover `Video Worker` e `Object Storage` de "planejado" para componentes ativos; citar `videos/`, `storage/` e `queue/` na estrutura do repositório
2. Atualizar o `nestjs-project/CLAUDE.md`: adicionar a lista de serviços do Compose (`minio`, `redis`, `videos-worker`), as variáveis de ambiente dos namespaces `storage` e `queue`, e os comandos de operação do worker
3. Documentar apenas o que existe: nenhum endpoint, arquivo ou comportamento previsto pode ser citado como se já estivesse implementado

**Tests:** _(empty — documentation)_

**Dependencies:** SI-03.9

**Acceptance criteria:**

- Nenhum caminho, endpoint ou serviço citado no `CLAUDE.md` está ausente do código
- Todos os serviços do `compose.yaml` estão listados no `nestjs-project/CLAUDE.md`
- O `CLAUDE.md` da raiz não contém mais "TBD" para a fila nem "planejado" para storage e worker
- Variáveis de ambiente dos namespaces `storage` e `queue` aparecem documentadas

---

## Technical Specifications

### Data Model

#### Video

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| public_id | varchar(16) | unique, not null — short base62 identifier generated with `crypto.randomBytes`; max 3 retries on unique violation |
| channel_id | uuid | FK → channels.id, not null |
| title | varchar(100) | nullable — filled by the owner in Phase 04; the row is created as a draft before a title exists |
| description | text | nullable |
| status | enum(`draft`, `processing`, `ready`, `failed`) | not null, default `draft` |
| storage_key | varchar | not null — object key of the source video in storage (`videos/{public_id}/source`) |
| duration_seconds | integer | nullable — populated by the worker |
| width | integer | nullable — populated by the worker |
| height | integer | nullable — populated by the worker |
| thumbnail_key | varchar | nullable — object key of the generated thumbnail; a column (not a convention) so Phase 04 can replace it with a custom upload |
| processing_error | varchar | nullable — reason of the last failed processing run |
| metadata | jsonb | nullable — remainder of `ffprobe` output not promoted to typed columns (codec, bitrate, frame rate, audio streams) |
| created_at | timestamptz | not null, auto-generated |
| updated_at | timestamptz | not null, auto-generated |

**Relations:** `Video` belongs to one `Channel` (`channel_id`); `Video` has many `VideoUpload` (one-to-many)
**Indexes:** unique on `public_id`; index on `channel_id`; index on `status`

#### VideoUpload

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| video_id | uuid | FK → videos.id, not null |
| upload_id | varchar | not null — the storage multipart `UploadId` |
| object_key | varchar | not null — the object key the parts are written to |
| declared_size | bigint | not null — the size declared at session creation; must be ≤ 10 GiB |
| part_size | integer | not null — part size in bytes (≥ 5 MiB, ≤ 5 GiB) |
| part_count | integer | not null — number of parts (≤ 10,000) |
| expires_at | timestamptz | not null |
| completed_at | timestamptz | nullable |
| aborted_at | timestamptz | nullable |
| created_at | timestamptz | not null, auto-generated |

**Relations:** `VideoUpload` belongs to one `Video` (`video_id`)
**Indexes:** index on `video_id`; index on `upload_id`; index on `expires_at` (abandoned-session sweep)


### API Contracts

#### POST /videos/uploads (SI-03.5)

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer `<access_token>` — the owner's access token (per `phase-02-auth/TD-02`)

**Request body:**
- filename: string, required — original filename, used only for logging and content-type inference
- content_type: string, required — MIME type of the file to be uploaded
- declared_size: number, required — declared size in bytes; must be ≤ 10 GiB (`10737418240`)
- part_size: number, optional — client-chosen part size in bytes; default 64 MiB; must be ≥ 5 MiB (`5242880`) and ≤ 5 GiB (`5368709120`)
- part_count: number, required — number of parts; must be ≥ 1 and ≤ 10,000

**Response 201:**
- video: `{ id, public_id, status: 'draft', storage_key }`
- upload: `{ upload_id, object_key, part_size, part_count, expires_at }`
- parts: array of `{ part_number, url }` — presigned `UploadPart` URLs (TTL 86400 s, aligned to the session `expires_at`; S3 SigV4 allows up to 7 days, so a 15-minute TTL would expire mid-upload on any realistic 10 GB connection)

**Error responses:**
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 400 VALIDATION_ERROR: when the body fails schema validation
- 413 FILE_TOO_LARGE: when `declared_size` exceeds 10 GiB
- 422 INVALID_PART_PLAN: when `part_count` exceeds 10,000, or `part_size` is outside 5 MiB–5 GiB, or `part_size × part_count` does not cover `declared_size`

---

#### POST /videos/{publicId}/upload/complete (SI-03.5)

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer `<access_token>`

**Request body:**
- upload_id: string, required — the multipart `UploadId`
- parts: array, required — `{ part_number: number, etag: string }` for every uploaded part, ascending and consecutive from 1

**Response 202:**
- video: `{ id, public_id, status: 'processing' }`

**Error responses:**
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when `publicId` does not match a video owned by the caller
- 409 UPLOAD_ALREADY_COMPLETED: when the session was already completed or aborted
- 409 UPLOAD_EXPIRED: when the session's `expires_at` has passed
- 422 UPLOAD_INCOMPLETE: when the storage `HeadObject` size does not match `declared_size`, or a part is missing
- 400 VALIDATION_ERROR: when the body fails schema validation

---

#### POST /videos/{publicId}/upload/abort (SI-03.5)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Request body:**
- upload_id: string, required

**Response 204:** No content.

**Error responses:**
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when `publicId` does not match a video owned by the caller
- 409 UPLOAD_ALREADY_COMPLETED: when the session can no longer be aborted

---

#### GET /videos/{publicId} (SI-03.8)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 200:**
- id: string (uuid)
- public_id: string
- channel_id: string (uuid)
- title: string | null
- description: string | null
- status: `'draft' | 'processing' | 'ready' | 'failed'`
- duration_seconds: number | null
- width: number | null
- height: number | null
- processing_error: string | null
- created_at: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when `publicId` does not match a video owned by the caller

---

#### GET /videos/{publicId}/stream (SI-03.9)

**Request headers:**
- Authorization: Bearer `<access_token>` — owner-only in this phase; anonymous playback arrives with the public/unlisted visibility model in Phase 04/05.

**Response 200:**
- url: string — presigned `GetObject` URL, TTL 3600 s
- expires_at: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when `publicId` does not match a video owned by the caller
- 409 VIDEO_NOT_READY: when the video's status is not `ready`

---

#### GET /videos/{publicId}/download (SI-03.9)

**Request headers:**
- Authorization: Bearer `<access_token>` — owner-only in this phase (same rule as `/stream`).

**Response 200:**
- url: string — presigned `GetObject` URL with `response-content-disposition=attachment; filename="{title-or-public_id}"`, TTL 3600 s
- expires_at: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when `publicId` does not match a video owned by the caller
- 409 VIDEO_NOT_READY: when the video's status is not `ready`

#### Validation Rules — upload session

- `declared_size`: required, integer, `> 0`, `≤ 10737418240` (10 GiB)
- `part_size`: optional, integer, default `67108864` (64 MiB), `≥ 5242880` (5 MiB), `≤ 5368709120` (5 GiB)
- `part_count`: required, integer, `≥ 1`, `≤ 10000`, and `part_size × (part_count − 1) < declared_size ≤ part_size × part_count`
- `content_type`: required, string, must start with `video/`
- `parts`: required, non-empty array; `part_number` strictly ascending starting at 1; `etag` non-empty string

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos/uploads | ✗ | ✓ | n/a — creates a new video; the caller's channel becomes the owner |
| POST /videos/{publicId}/upload/complete | ✗ | ✗ | ✓ |
| POST /videos/{publicId}/upload/abort | ✗ | ✗ | ✓ |
| GET /videos/{publicId} | ✗ | ✗ | ✓ |
| GET /videos/{publicId}/stream | ✗ | ✗ | ✓ |
| GET /videos/{publicId}/download | ✗ | ✗ | ✓ |

_Owner_ = the authenticated user whose channel owns the video. Every endpoint except session creation is owner-only in this phase: videos are drafts until Phase 04 introduces publication, so anonymous access would expose unpublished content. Anonymous playback and the public/unlisted model arrive with Phase 04/05.

### Error Catalog

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| FILE_TOO_LARGE | 413 | `POST /videos/uploads` with `declared_size` > 10 GiB |
| INVALID_PART_PLAN | 422 | `part_count` > 10,000, or `part_size` outside 5 MiB–5 GiB, or the part plan does not cover `declared_size` |
| VIDEO_NOT_FOUND | 404 | Any video endpoint whose `publicId` does not resolve to a video (owned by the caller, for owner-only endpoints) |
| UPLOAD_ALREADY_COMPLETED | 409 | `complete` / `abort` on a session already completed or aborted |
| UPLOAD_EXPIRED | 409 | `complete` when the session's `expires_at` has passed |
| UPLOAD_INCOMPLETE | 422 | `complete` when the storage object size does not match `declared_size`, or a declared part is missing |
| VIDEO_NOT_READY | 409 | `stream` / `download` when the video status is not `ready` |
| INVALID_TOKEN | 401 | Missing or invalid access token (inherited from `phase-02-auth/TD-07`) |
| VALIDATION_ERROR | 400 | Request body/query fails schema validation (inherited) |

Error response format: `{ statusCode, error, message }` (inherited from `phase-02-auth/TD-07`).

### Events/Messages

#### video-processing

**Payload:**

```json
{ "videoId": "uuid", "publicId": "string", "objectKey": "string" }
```

**Producer:** `VideosService` — enqueues on `POST /videos/{publicId}/upload/complete` after `HeadObject` verification (per `videos/TD-06`)
**Consumer:** `VideoProcessingProcessor` in the dedicated `videos-worker` service (per `videos/TD-03`, `videos/TD-04`)
**Trigger:** A multipart upload completes successfully and the stored object size matches the declared size
**Delivery semantics:** at-least-once (per `videos/TD-03` — `jobId = videoId` dedicated; the processor must be idempotent, writing the same metadata/thumbnail repeatedly without harm)
**Retry policy:** `attempts: 3`, exponential backoff from 1 s (per `videos/TD-03`)
**On final failure:** when the last attempt is exhausted, the worker sets `videos.status = 'failed'` and writes `processing_error` from the last error (per `videos/TD-09`). The job remains in the queue's failed set for inspection; no automatic redrive in this phase.

---

## Dependency Map

SI-03.1 (root) — infra: MinIO, Redis, worker service, config namespaces
├── SI-03.2 — entidades Video/VideoUpload + migration + public_id util
├── SI-03.3 — StorageService (S3/MinIO)
│   └── SI-03.4 — VideosService: criação de upload (depende de SI-03.2 + SI-03.3)
│       ├── SI-03.5 — controller de upload (create/complete/abort)
│       │   └── SI-03.6 — fila video-processing + wiring do produtor
│       │       └── SI-03.7 — worker: FFmpeg e processamento
│       │           └── SI-03.8 — GET /videos/{publicId}
│       │               └── SI-03.9 — GET /videos/{publicId}/stream e /download
│       │                   └── SI-03.10 — CLAUDE.md (estado real do código)

---

## Deliverables

- [ ] SI-03.1 — Infra: storage, queue e worker no Docker Compose
- [ ] SI-03.2 — Entidades `Video` e `VideoUpload` e migration
- [ ] SI-03.3 — `StorageService` (S3/MinIO)
- [ ] SI-03.4 — `VideosService`: criação de upload e `public_id`
- [ ] SI-03.5 — Controller de upload (create/complete/abort)
- [ ] SI-03.6 — Fila de processamento e wiring do produtor
- [ ] SI-03.7 — Worker: FFmpeg e processamento
- [ ] SI-03.8 — `GET /videos/{publicId}` (detalhe do dono)
- [ ] SI-03.9 — `GET /videos/{publicId}/stream` e `/download`
- [ ] SI-03.10 — Atualizar `CLAUDE.md` com o estado real do código

**Full test suites:**

- [ ] Unit + integration tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`docker compose exec nestjs-api npm run build`)

