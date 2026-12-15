# task-upload-complete-ordering — Progress

**Status:** completed
**SIs:** 5/5 completed

**Final verification:**

- `npm test -- --runInBand` — 225/225 passing (36 suites) — antes da correção: 218
- `npm run test:e2e` — 73/73 passing (6 suites) — antes da correção: 72
- `npx tsc --noEmit` — exit 0 (executado após as alterações de código; a reexecução pós-`lint --fix` foi interrompida, mas o `nest build` — que compila via `tsc` — passou e o IDE não reporta erros nos arquivos alterados)
- `npm run build` — exit 0 (`nest build`)
- `npm run lint` — clean (executado com `--fix`)

### SI-1 — `StorageService.deleteObject`

- **Status:** completed
- **Tests:** 14 passing (storage unit + integration)
- **Observations:**
  - `DeleteObjectCommand` importado de `@aws-sdk/client-s3`; método sem `try/catch`, seguindo `abortMultipartUpload`.
  - O teste de integração confirma que `headObject` rejeita após o delete e que repetir o delete de uma chave ausente resolve (idempotência).

### SI-2 — `completeUpload`: complete antes do head + compensação

- **Status:** completed
- **Tests:** 23 passing (`videos.service.spec.ts`)
- **Observations:**
  - Ordem corrigida: `completeMultipartUpload` → `headObject` → comparação com `Number(upload.declared_size)`.
  - Mismatch: `aborted_at` salvo, `deleteObject`, `UploadIncompleteException` (422); nenhum job; vídeo permanece `draft`.
  - Teste de ordem usa `mock.invocationCallOrder`; sessão fechada é rejeitada antes de tocar o storage.

### SI-3 — Integração real contra MinIO

- **Status:** completed
- **Tests:** 8 passing (`videos.service.integration-spec.ts`)
- **Observations:**
  - `S3_SIGNER_CLIENT` sobrescrito com `useFactory({ inject: [storageConfig.KEY], factory })`; `ensureBucket()` no `beforeAll`.
  - Helper faz sessão real → `PUT` da parte via `fetch` → `ETag` do header → `completeUpload`. Nenhum spy de storage.
  - O teste de mismatch (512 bytes contra 1024 declarados) comprova a compensação e a remoção do objeto no MinIO real.

### SI-4 — E2E real

- **Status:** completed
- **Tests:** 73 passing (6 suites); `videos-upload` ganhou o teste de mismatch
- **Observations:**
  - Removidos os cinco `jest.spyOn` de `StorageService`; `createSession()` devolve `upload_id` e `parts` reais, usados em todos os `complete`/`abort`.
  - Sucesso envia 1024 bytes e recebe 202; mismatch envia 512 e recebe 422 `UPLOAD_INCOMPLETE`, com vídeo `draft` e objeto removido.
  - O e2e foi executado com `videos-worker` parado para evitar que um job real de 1 KiB concorresse com as asserções.

### SI-5 — Documentação

- **Status:** completed
- **Tests:** no tests (documentação)
- **Observations:**
  - Revision 2026-12-15 em `videos/TD-01` superseding a ordem "`HeadObject` antes do Complete".
  - `docs/phases/phase-03-videos/library-refs.md` corrigido; nota de correção pós-entrega em `docs/phases/phase-03-videos/progress.md`.
  - Pacote criado: `context.md`, `validation.md`, `library-refs.md`, `task-upload-complete-ordering.md`, `progress.md`.

### Pendências / follow-ups

- Recuperação idempotente em `NoSuchUpload` após queda entre Complete e save.
- Mapear `InvalidPart`/`EntityTooSmall` e validar `parts.length === upload.part_count`.
- Falha do `deleteObject` no mismatch (500 + objeto órfão) e sweep de multiparts abandonados.
- Regerar `docs/phases/phase-03-videos/context.md` (`/plan-context 03`) para propagar a Revision ao artefato derivado.
