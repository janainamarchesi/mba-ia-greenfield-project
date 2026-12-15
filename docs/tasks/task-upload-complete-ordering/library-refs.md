---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T07:45:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T07:45:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-videos.md: "2026-12-15T20:35:18-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-15T20:35:19-03:00"
---

# Library References — task-upload-complete-ordering

Trecho relevante do cache da Phase 03 (`docs/phases/phase-03-videos/library-refs.md`), corrigido para a ordem de finalização do multipart.

## @aws-sdk/client-s3 + @aws-sdk/s3-request-presigner (v3.1185.x)

### Multipart lifecycle

1. `CreateMultipartUploadCommand({ Bucket, Key })` → `UploadId`.
2. Por parte: `getSignedUrl(client, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn })`.
3. O cliente envia cada parte para a URL assinada e lê o header `ETag`. CORS do bucket precisa expor `ETag`.
4. `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })`. Partes ascendentes e consecutivas a partir de 1. **O objeto só existe depois deste comando.**
5. `AbortMultipartUploadCommand({ Bucket, Key, UploadId })` só funciona enquanto o multipart está aberto; depois do Complete o `UploadId` foi consumido.
6. `DeleteObjectCommand({ Bucket, Key })` remove um objeto já materializado; é idempotente (chave ausente resolve).

Limites: partes 1–10.000; parte não-final ≥ 5 MiB; `PutObject` único ≤ 5 GiB. Um upload de uma única parte pode ter qualquer tamanho (ela é a última parte).

### Size enforcement

- Uma URL `PUT`/`UploadPart` assinada **não** limita o tamanho do corpo.
- O teto de 10 GiB é garantido na API: rejeitar `declaredSize > 10 GiB` e `partCount > 10.000` na criação da sessão.
- Verificação do tamanho real: **finalizar o multipart primeiro** (`CompleteMultipartUpload`) e então chamar `HeadObjectCommand` para comparar `ContentLength` com `declared_size`. `HeadObject` antes do Complete responde 404/NotFound porque o objeto ainda não existe.
- Mismatch: encerrar a sessão (`aborted_at`), remover o objeto com `DeleteObjectCommand` e responder `422 UPLOAD_INCOMPLETE`.
