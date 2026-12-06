---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-06T07:50:09-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-06T07:50:09-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-06T07:49:50-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-05T18:15:38-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar a ingestão de vídeos do StreamTube no `nestjs-project/`: armazenamento de arquivos (vídeos e thumbnails), processamento em segundo plano via fila, upload de até 10GB sem impacto na performance, pré-cadastro automático do vídeo como rascunho, extração automática de duração e metadados, geração automática de thumbnail a partir de um frame, URL única por vídeo, reprodução via streaming e download — produzindo upload de até 10GB funcional, processamento automático, streaming funcionando e URLs únicas geradas.

---

## Step Implementations

<!-- SIs will be written in Phase B -->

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

<!-- phase-a-complete -->

## Dependency Map

<!-- Dep Map will be written in Phase B -->

---

## Deliverables

<!-- Deliverables will be written in Phase B -->
