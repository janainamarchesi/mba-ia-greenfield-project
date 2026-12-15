---
kind: task
name: task-upload-complete-ordering
status: clean
issue_count: 0
sources_mtime:
  docs/tasks/task-upload-complete-ordering/context.md: "2026-12-15T20:35:52-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-15T20:35:18-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-01 pedia HeadObject antes do Complete, ordem impossível contra o storage"
    resolved_by: videos/TD-01 (Revision 2026-12-15)
  - id: IC-2
    status: resolved
    summary: "library-refs repetia a ordem incorreta"
    resolved_by: docs/phases/phase-03-videos/library-refs.md
  - id: AMB-1
    status: resolved
    summary: "Comportamento no mismatch de tamanho não estava especificado"
    resolved_by: videos/TD-01 (Revision 2026-12-15)
---

# task-upload-complete-ordering — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ _(Task sem UI — UIG-N suprimido por construção.)_

## Resolved Issues

- **IC-1** _(resolved_by videos/TD-01, Revision 2026-12-15)_ — a ordem "`HeadObject` antes de `CompleteMultipartUpload`" foi substituída por "Complete primeiro, `HeadObject` depois"; o objeto não existe antes da finalização.
- **IC-2** _(resolved_by `docs/phases/phase-03-videos/library-refs.md`)_ — a linha de size enforcement agora descreve a ordem correta e explica por que a ordem anterior não funciona.
- **AMB-1** _(resolved_by videos/TD-01, Revision 2026-12-15)_ — mismatch de tamanho encerra a sessão (`aborted_at`), remove o objeto (`DeleteObject`) e responde `422 UPLOAD_INCOMPLETE`; vídeo permanece `draft`, sem job.
