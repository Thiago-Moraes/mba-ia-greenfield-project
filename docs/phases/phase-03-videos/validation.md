---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 4
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-30T16:12:52-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T16:07:58-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Auth boundary for READY vs non-READY video read/stream/download endpoints"
  - id: AMB-2
    status: open
    summary: "Multipart presign/abort contract and dual S3_ENDPOINT/S3_PUBLIC_ENDPOINT"
  - id: AMB-3
    status: open
    summary: "Upload MIME/size limits, thumbnail offset fallback, and BullMQ retry policy"
  - id: OQ-1
    status: open
    summary: "Declare Libraries on TD-01/TD-02 and materialize library-refs.md"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — Authorization boundary for Phase 03 video read/stream/download endpoints before Phase 04 introduces publication visibility (`public`/`unlisted`): `TD-06` defines `DRAFT → PROCESSING → READY/FAILED` and `project-plan.md` specifies anonymous watching, but does not state whether `READY` videos are publicly accessible via `@Public()` in Phase 03 while `DRAFT`/`PROCESSING`/`FAILED` remain owner-only, or whether all video endpoints require JWT auth until Phase 04. Explicit choice: (a) `READY` videos accessible publicly (`@Public()`) for metadata, streaming, and download, while `DRAFT`/`PROCESSING`/`FAILED` are restricted to the channel owner; (b) all Phase 03 endpoints require JWT authentication (owner-only) until Phase 04 adds explicit publication/visibility.
- **AMB-2** — Multipart upload presigned URL contract and Docker MinIO host signing (`TD-03` + `TD-10`): `TD-03` Option A leaves open whether part presigned URLs are returned upfront on initiation or signed on demand/in batches, whether an explicit abort endpoint (`DELETE /videos/:id/uploads`) is exposed, and how AWS SigV4 `Host` signing avoids `SignatureDoesNotMatch` between internal `http://minio:9000` and external `http://localhost:9000`. Explicit choice: (a) on-demand/batched part presign endpoint (`POST /videos/:id/uploads/parts`) + abort endpoint (`DELETE /videos/:id/uploads`) + dual env `S3_ENDPOINT` (internal) / `S3_PUBLIC_ENDPOINT` (presigning, defaulting to `S3_ENDPOINT`); (b) return all presigned part URLs upfront in `POST /videos/uploads` using a single `S3_ENDPOINT`.
- **AMB-3** — Upload validation constraints, thumbnail timestamp fallback, and BullMQ retry policy (`TD-01`, `TD-03`, `TD-05`, `TD-06`): exact accepted video MIME types, 10GB max size enforcement (`10 * 1024 * 1024 * 1024` bytes), thumbnail frame offset for short videos (e.g., `< 5s`), and BullMQ retry count/backoff before transitioning a video to `FAILED` with `processing_error` are not fixed. Explicit choice: (a) allow standard web/broadcast formats (`video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`), enforce 10GB max at init + `HeadObject` verification, extract JPEG thumbnail at `min(5s, duration * 0.1)` (fallback `0s`), and configure BullMQ with 3 attempts + exponential backoff before setting status `FAILED` and storing `processing_error`; (b) restrict to `video/mp4` and `video/webm` only, fixed 1s thumbnail offset, and 3 attempts exponential backoff.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

- **OQ-1** — Newly introduced Phase 03 libraries from decided TDs (`TD-01`: `@nestjs/bullmq`, `bullmq`, `ioredis`; `TD-02`: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) are not yet declared in `**Libraries:**` fields in `docs/decisions/technical-decisions-phase-03-videos.md`, so `library-refs.md` has not been materialized yet. Resolution: resolve via `/plan-resolve phase-03-videos` to record `**Libraries:**` on `TD-01` and `TD-02`, look up official docs for NestJS 11 compatible versions, and generate `docs/phases/phase-03-videos/library-refs.md`.

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
