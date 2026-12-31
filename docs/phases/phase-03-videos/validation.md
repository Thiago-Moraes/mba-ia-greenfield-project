---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-30T18:03:30-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T18:03:08-03:00"
issues:
  - id: AMB-1
    status: resolved
    summary: "Auth boundary for READY vs non-READY video read/stream/download endpoints"
    resolved_by: clarification
  - id: AMB-2
    status: resolved
    summary: "Multipart presign/abort contract and dual S3_ENDPOINT/S3_PUBLIC_ENDPOINT"
    resolved_by: clarification
  - id: AMB-3
    status: resolved
    summary: "Upload MIME/size limits, thumbnail offset fallback, and BullMQ retry policy"
    resolved_by: clarification
  - id: OQ-1
    status: resolved
    summary: "Declare Libraries on TD-01/TD-02 and materialize library-refs.md"
    resolved_by: "phase-03-videos/TD-01, phase-03-videos/TD-02"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **AMB-1** _(resolved_by clarification)_ — Option (a): `READY` videos are publicly accessible (`@Public()`) for metadata, streaming, and download; `DRAFT`, `PROCESSING`, and `FAILED` videos remain restricted to the channel owner (JWT authentication).
- **AMB-2** _(resolved_by clarification)_ — Option (a): Expose on-demand/batched part presign endpoint (`POST /videos/:id/uploads/parts`) and explicit abort endpoint (`DELETE /videos/:id/uploads`). Use dual env vars `S3_ENDPOINT` (internal Docker, e.g., `http://minio:9000`) and `S3_PUBLIC_ENDPOINT` (client-facing presigning, defaulting to `S3_ENDPOINT`) to prevent SigV4 `SignatureDoesNotMatch`.
- **AMB-3** _(resolved_by clarification)_ — Option (a): Accept `video/mp4`, `video/webm`, `video/quicktime`, and `video/x-matroska`; enforce 10GB max size (`10 * 1024 * 1024 * 1024` bytes) at upload initiation and via `HeadObject` verification on complete; extract JPEG thumbnail at `min(5s, duration * 0.1)` (fallback `0s`); configure BullMQ with 3 attempts and exponential backoff (5s base delay) before transitioning video status to `FAILED` and storing `processing_error`.
- **OQ-1** _(resolved_by phase-03-videos/TD-01, phase-03-videos/TD-02)_ — Option (a): Declared `**Libraries:**` on `TD-01` (`@nestjs/bullmq, bullmq, ioredis`) and `TD-02` (`@aws-sdk/client-s3, @aws-sdk/s3-request-presigner`), revised `TD-09` deterministic `jobId` to hyphenated `process-video-${videoId}` (BullMQ v5 disallows colons), and materialized `docs/phases/phase-03-videos/library-refs.md`.
