---
kind: task
name: task-upload-complete-ordering
sources_mtime:
  docs/decisions/technical-decisions-videos.md: "2026-12-15T20:35:18-03:00"
  docs/phases/phase-03-videos/phase-03-videos.md: "2026-12-07T08:31:36-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-15T20:35:19-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-05T18:15:37-03:00"
  nestjs-project/src/videos/videos.service.ts: "2026-12-15T20:25:01-03:00"
  nestjs-project/src/storage/storage.service.ts: "2026-12-15T20:24:16-03:00"
---

# task-upload-complete-ordering — Context

## Scope

> Corrigir a ordem de verificação no `POST /videos/:publicId/upload/complete`: finalizar o `CompleteMultipartUpload` antes do `HeadObject`, tratar o mismatch de tamanho encerrando a sessão e removendo o objeto, e substituir os mocks de `headObject`/`completeMultipartUpload` por chamadas reais ao MinIO nas suítes de integração e e2e.

Origem: parecer de devolução da Phase 03 (2026-12-15) — o endpoint devolvia 500 contra o MinIO real porque o objeto não existe antes do `CompleteMultipartUpload`.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| videos/TD-01 | phase | Cross-layer | Upload Protocol for 10 GB Files | decided | A (Presigned S3 multipart, browser → storage direct) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |

_Source files:_

- videos — `docs/decisions/technical-decisions-videos.md` (scope_type: phase, related_phases: [3])

## Decisions Detail

### videos/TD-01

**Recommendation:** It is the only option that satisfies "10 GB without impacting performance" structurally: bytes never traverse the API, and per-part retry delivers the resume behavior the project plan demands. The size-cap gap is closed at the API layer (declared size ≤ 10 GiB on session creation, part-count/part-size bounds, `HeadObject` verification after `CompleteMultipartUpload`). Option B's hard cap and resumability are real, but paying for them by proxying every byte through the API is the wrong trade in this architecture. Option C is dominated.
**Libraries:** `@aws-sdk/client-s3@^3.1185.0`, `@aws-sdk/s3-request-presigner@^3.1185.0`

**Revisions:**
- 2026-12-15 — `HeadObject` cannot run before `CompleteMultipartUpload`; the object only exists after completion. Complete first, then verify the stored size. A mismatch closes the session (`aborted_at`), removes the object with `DeleteObject`, and returns `422 UPLOAD_INCOMPLETE`; the video stays `draft` and no job is enqueued.

## Inherited Conventions

- **Config:** `registerAs()` por domínio em `src/config/`, schema Joi em `env.validation.ts`, hosts como nomes de serviço do Compose (`videos/TD-01`, `phase-01-configuracao-base/TD-01..TD-04`).
- **Erros:** serviços lançam `DomainException`; filtros mapeiam para `{ statusCode, error, message }` (`phase-02-auth/TD-07`).
- **Validação:** DTOs `class-validator` atrás do `ValidationPipe` global (`phase-02-auth/TD-06`).
- **Storage:** S3-compatible com MinIO em dev/test, AWS SDK v3, dois clientes (`S3_CLIENT` interno, `S3_SIGNER_CLIENT` público) (`videos/TD-02`).
- **Testes:** sufixo é contrato — `*.spec.ts` (unit), `*.integration-spec.ts` (DB/MinIO reais), `*.e2e-spec.ts` (HTTP + DB reais), sempre `--runInBand` (`nestjs-project/CLAUDE.md`).
- **Comandos:** todo `npm`/`npx`/test roda dentro do container `nestjs-api`.
- **Git:** branches `feature/*`/`bugfix/*` a partir de `dev`; agente não faz operações de git (root `CLAUDE.md`).

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Browser upload client (`videos/DD-01`) | deferred | phase-03-videos | Phase 03 é backend-only; o consumo das URLs assinadas no navegador fica para uma fase futura. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Service with branching + DB + side-effect dep (storage) | Unit (branch logic, mock repo/storage) + Integration (real DB + real MinIO) |
| Storage adapter method | Unit (client mockado) + Integration (MinIO real) |
| Controller / endpoint | E2E only — no unit tests |
| DTO | E2E: one validation wiring test per endpoint (unchanged) |
