---
kind: task
name: task-upload-complete-ordering
sources_mtime:
  docs/tasks/task-upload-complete-ordering/context.md: "2026-12-15T20:35:52-03:00"
  docs/tasks/task-upload-complete-ordering/validation.md: "2026-12-15T20:36:27-03:00"
  docs/tasks/task-upload-complete-ordering/library-refs.md: "2026-12-15T20:37:34-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-15T20:35:18-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-15T20:35:19-03:00"
---

# task-upload-complete-ordering

## Objective

Corrigir o `POST /videos/:publicId/upload/complete` contra MinIO real: finalizar o multipart antes de verificar o tamanho, encerrar a sessão e remover o objeto no mismatch, e eliminar os mocks que escondiam a ordem errada nas suítes de integração e e2e.

---

## Step Implementations

### SI-1 — `StorageService.deleteObject`

**Description:** Adicionar a operação de remoção usada pela compensação de SI-2.

**Technical actions:**

1. Importar `DeleteObjectCommand` de `@aws-sdk/client-s3` em `src/storage/storage.service.ts`.
2. Implementar `async deleteObject(key: string): Promise<void>` com `{ Bucket: this.config.bucket, Key: key }`, sem `try/catch` (erro do SDK propaga).

**Tests:**

| Artifact | Layer | Test file | Verifies |
|----------|-------|-----------|----------|
| `StorageService.deleteObject` | Unit | `src/storage/storage.service.spec.ts` | Comando enviado com `Bucket`/`Key` corretos |
| `StorageService.deleteObject` | Integration | `src/storage/storage.service.integration-spec.ts` | `putObjectFromStream` → `deleteObject` → `headObject` rejeita; delete de chave ausente resolve |

**Dependencies:** none

**Acceptance criteria:**

- `deleteObject` remove o objeto no MinIO real; `headObject` subsequente rejeita.
- Nenhum outro método de `StorageService` muda.

---

### SI-2 — Inverter a ordem em `completeUpload` + compensação

**Description:** Corrigir o defeito reportado em `src/videos/videos.service.ts`.

**Technical actions:**

1. Chamar `storage.completeMultipartUpload(...)` antes de `storage.headObject(...)`.
2. No mismatch (`storedSize !== Number(upload.declared_size)`): `upload.aborted_at = new Date()`, `videoUploadRepository.save(upload)`, `storage.deleteObject(video.storage_key)`, `throw new UploadIncompleteException()`.
3. Atualizar o doc comment do método.

**Tests:**

| Artifact | Layer | Test file | Verifies |
|----------|-------|-----------|----------|
| `VideosService.completeUpload` | Unit | `src/videos/videos.service.spec.ts` | Complete antes de head (`invocationCallOrder`); sucesso enfileira e marca `completed_at` |
| `VideosService.completeUpload` | Unit | mesmo arquivo | Mismatch lança `UploadIncompleteException`, salva `aborted_at`, apaga o objeto, não enfileira |
| `VideosService.completeUpload` | Unit | mesmo arquivo | Sessão fechada retorna `UploadAlreadyCompletedException` sem tocar storage |

**Dependencies:** SI-1

**Acceptance criteria:**

- Sucesso: 202, `completed_at`, vídeo `processing`, um job.
- Mismatch: 422, `aborted_at`, `completed_at` nulo, vídeo `draft`, sem job, objeto removido.

---

### SI-3 — Integração real de `completeUpload` contra MinIO

**Description:** Remover os spies de `headObject`/`completeMultipartUpload` e exercitar multipart real em `src/videos/videos.service.integration-spec.ts`.

**Technical actions:**

1. Sobrescrever `S3_SIGNER_CLIENT` com `useFactory({ inject: [storageConfig.KEY], factory })` apontando para o endpoint interno.
2. Chamar `storage.ensureBucket()` no `beforeAll`.
3. Reescrever o helper para criar sessão real, fazer `PUT` da parte com `fetch`, ler o `ETag` do header e completar; usar o helper nos dois testes existentes.
4. Adicionar o teste de mismatch (512 bytes contra 1024 declarados).

**Tests:**

| Artifact | Layer | Test file | Verifies |
|----------|-------|-----------|----------|
| `VideosService.completeUpload` | Integration | `src/videos/videos.service.integration-spec.ts` | Sessão → PUT → complete → job, DB e `headObject` real |
| `VideosService.completeUpload` | Integration | mesmo arquivo | Mismatch real → 422, sessão abortada, objeto removido |

**Dependencies:** SI-2

**Acceptance criteria:**

- Nenhum `jest.spyOn(storage, 'headObject' | 'completeMultipartUpload')` no arquivo.
- Suíte passa contra MinIO real sem objeto pré-existente.

---

### SI-4 — E2E real

**Description:** Remover os cinco stubs de storage em `test/videos-upload.e2e-spec.ts`.

**Technical actions:**

1. Sobrescrever `S3_SIGNER_CLIENT` no testing module com signer do endpoint interno; remover os `jest.spyOn`.
2. `createSession()` devolve `public_id`, `upload_id` e `parts`; todos os `complete`/`abort` usam o `upload_id` real.
3. Teste de sucesso: `PUT` de `Buffer.alloc(1024)`, ler `ETag`, completar → 202.
4. Adicionar teste HTTP de mismatch: 512 bytes → 422 `UPLOAD_INCOMPLETE`, vídeo `draft`, objeto removido.

**Tests:**

| Artifact | Layer | Test file | Verifies |
|----------|-------|-----------|----------|
| `POST /videos/:publicId/upload/complete` | E2E | `test/videos-upload.e2e-spec.ts` | Sucesso real: 202, `processing` |
| `POST /videos/:publicId/upload/complete` | E2E | mesmo arquivo | Mismatch real: 422, `draft`, objeto removido |

**Dependencies:** SI-2

**Acceptance criteria:**

- E2E sem mock de `StorageService`; `tsc`/lint limpos.
- O cenário do parecer responde 202, não 500.

---

### SI-5 — Documentação e pacote do task

**Description:** Corrigir a origem do erro e registrar o ajuste.

**Technical actions:**

1. Append de Revision em `videos/TD-01` (2026-12-15) superseding a ordem "`HeadObject` antes do Complete".
2. Corrigir `docs/phases/phase-03-videos/library-refs.md`.
3. Append de nota de correção pós-entrega em `docs/phases/phase-03-videos/progress.md` com os totais pós-correção.
4. Criar o pacote `docs/tasks/task-upload-complete-ordering/` (este conjunto).

**Tests:** _(empty — documentação)_

**Dependencies:** SI-2

**Acceptance criteria:**

- Nenhum documento afirma a ordem pré-complete como contrato; as cópias históricas estão cobertas pela Revision.
- `validation.md` com `status: clean`.

---

## Technical Specifications

### API Contract — `POST /videos/:publicId/upload/complete`

| Situação | Resposta | Efeito colateral |
|----------|----------|------------------|
| Partes válidas, tamanho confere | 202 `{ id, public_id, status: 'processing' }` | `completed_at`, vídeo `processing`, 1 job |
| Tamanho diverge | 422 `UPLOAD_INCOMPLETE` | `aborted_at`, objeto removido, vídeo `draft`, sem job |
| Sessão já fechada | 409 `UPLOAD_ALREADY_COMPLETED` | — |
| Sessão expirada | 409 `UPLOAD_EXPIRED` | — |

Schema inalterado; `openapi.json` não precisa ser regerado.

### Data Model

Sem mudança. `video_uploads.aborted_at` também é preenchido no mismatch de tamanho.

---

## Dependency Map

```
SI-1 (deleteObject)
  └─ SI-2 (ordem + compensação)
       ├─ SI-3 (integração real)
       ├─ SI-4 (e2e real)
       └─ SI-5 (docs + task)
```

---

## Deliverables

- [ ] SI-1: `deleteObject` + unit + integration
- [ ] SI-2: `completeUpload` corrigido + unit tests
- [ ] SI-3: integração real sem spies
- [ ] SI-4: e2e real sem stubs + mismatch HTTP
- [ ] SI-5: Revision TD-01, `library-refs.md`, `progress.md`, pacote do task
- [ ] Suíte completa, `tsc --noEmit`, `build`, `lint` verdes

## Fora de escopo

- Recuperação idempotente em `NoSuchUpload` após queda entre Complete e save.
- Mapear `InvalidPart`/`EntityTooSmall` e validar `parts.length === upload.part_count`.
- Falha do `deleteObject` no mismatch (500 + objeto órfão).
- Concorrência de dois `complete` na mesma sessão.
- Sweep de multipart abandonados e limpeza do bucket de teste.
- Regerar `docs/phases/phase-03-videos/context.md` (`/plan-context 03`).
