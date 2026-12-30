---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-23
scope_description: "Backend architecture and infrastructure for Phase 03 (video upload and processing): message queue, S3/MinIO access and layout, 10GB upload strategy, worker topology, FFmpeg processing, status lifecycle, unique URL identifier, streaming/download delivery, upload-confirmation trigger, and Compose/env layout."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend API, background video worker, object storage integration, message queue, Compose infrastructure, database migrations, and tests.
- `next-frontend/` — Out of scope for Phase 03 (backend-only delivery; the video UI is deferred to later phases per `docs/informacoes.md`). Cross-layer contract TDs (`TD-03`, `TD-07`, `TD-08`) are still marked `Cross-layer` so the API handshake, URL format, and streaming/download semantics remain stable when the frontend consumes them.

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** Both `docs/project-plan.md` and `docs/diagrams/software-arch.mermaid` leave the `Message Queue` container explicitly as `TBD`. Video processing (metadata extraction and thumbnail generation via FFmpeg/ffprobe) must run asynchronously in the background with retries, failure visibility, and clean NestJS 11 integration.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq@^11` + `bullmq` + `ioredis`)
- Official NestJS queue integration backed by Redis. Jobs are pushed from the API via `@InjectQueue()`, processed by a worker class/process, with built-in retries, exponential backoff, job states (`waiting`, `active`, `completed`, `failed`), concurrency control, and delayed/stalled-job recovery.
- **Pros:** First-class NestJS 11 support (`@nestjs/bullmq@^11`). Battle-tested retry, backoff, concurrency, and dead-letter/failed-job inspection. Redis is lightweight in Docker Compose and can also back distributed rate limiting or caching in later phases.
- **Cons:** Adds a new stateful service (Redis) to `compose.yaml` and a new operational dependency alongside PostgreSQL. Requires explicit `ioredis` dependency with newer BullMQ versions.

### Option B: RabbitMQ (`amqplib` / `@nestjs/microservices` RMQ transport)
- Dedicated AMQP message broker with durable queues, exchanges, routing keys, manual acknowledgements, and dead-letter exchanges (DLX). Runs as a separate container in Compose.
- **Pros:** Strong message-broker semantics (routing, fan-out, DLX) suited for complex multi-service event topologies. Decouples producers and consumers across heterogeneous languages.
- **Cons:** Higher memory/operational footprint in Docker Compose than Redis. NestJS RMQ microservice transport adds boilerplate for retry/backoff policies (typically requires manual DLX/TTL topology). Overkill for a single video-processing queue.

### Option C: pg-boss (PostgreSQL-backed queue)
- Node.js job queue (`pg-boss` v12, compatible with Node `>=22.12.0` — current image is Node `25.6.0-slim`) using the existing PostgreSQL 17 database via `SKIP LOCKED`. No extra broker container.
- **Pros:** Zero new infrastructure service in Compose — reuses PostgreSQL 17 already in the stack. Supports transactional enqueueing (insert video row + enqueue job in one DB transaction). Built-in retries, expiration, and singleton keys.
- **Cons:** Does **not** introduce a separate queue container as depicted in `docs/diagrams/software-arch.mermaid` and expected by `docs/informacoes.md` ("serviços de object storage, fila e worker, subindo junto com a stack"). No official `@nestjs/*` integration package — requires manual NestJS lifecycle wiring. Heavy job polling adds load to the primary OLTP database.

**Recommendation:** **Option A (BullMQ + Redis)** — Matches the C4 architecture diagram's dedicated `Message Queue` container and Phase 03's Docker Compose requirement while providing native NestJS 11 integration (`@nestjs/bullmq@^11`), built-in retry/backoff, and stalled-job recovery with minimal footprint.

**Decision:** Siga com a opçao A é mais aderente ao que está sendo pedido
**Libraries:** @nestjs/bullmq, bullmq, ioredis

---

## TD-02: Object Storage Client & Bucket Layout

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Object storage itself is **not** an open stack choice — `docs/diagrams/software-arch.mermaid` and `docs/informacoes.md` already establish S3-compatible storage (MinIO locally in Docker Compose, S3 in production). What remains open is which Node.js client SDK to use and how buckets and object keys are organized.

**Options:**

### Option A: AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) with single bucket + prefixes
- Use the modular AWS SDK v3 configured with `forcePathStyle: true` and custom `endpoint` for MinIO in dev (swapping only env vars for AWS S3 in production). One bucket (e.g., `streamtube`) partitioned by key prefixes: `videos/<videoId>/original.<ext>` and `thumbnails/<videoId>/thumb.jpg`.
- **Pros:** Official S3 API — zero code change between MinIO and AWS S3 (or R2/GCS S3-compat). Modular packages keep bundle size small. Single bucket simplifies local provisioning, IAM policies, and lifecycle rules; prefixes cleanly isolate original videos from thumbnails.
- **Cons:** Bucket-level policies apply to both videos and thumbnails unless scoped by prefix (e.g., thumbnails publicly readable vs videos restricted). Requires `forcePathStyle: true` flag for MinIO compatibility.

### Option B: AWS SDK v3 with separate buckets (`streamtube-videos`, `streamtube-thumbnails`)
- Same AWS SDK v3 client, but video binaries and thumbnail images live in separate buckets.
- **Pros:** Coarse-grained access policies are trivial (e.g., public read on thumbnails bucket, private on videos bucket). Distinct lifecycle rules (e.g., abort incomplete multipart uploads only on videos bucket).
- **Cons:** Twice the bucket provisioning, env vars, and initialization checks in Compose and production. More cross-bucket config to keep aligned across environments.

### Option C: MinIO JS SDK (`minio`) with single bucket + prefixes
- Use the vendor-specific `minio` npm client instead of AWS SDK v3.
- **Pros:** Convenient helpers for MinIO-specific operations and local bucket checks.
- **Cons:** Less idiomatic for AWS S3 production targets and lacks first-class modularity of AWS SDK v3. Risk of coupling to MinIO-specific APIs or helper signatures.

**Recommendation:** **Option A (AWS SDK v3 with single bucket + prefixes)** — Keeps the codebase truly S3-provider agnostic (MinIO in dev, AWS S3 in prod via env vars alone) while keeping bucket setup, env schema, and Compose initialization minimal. Prefix-based IAM policies and lifecycle rules cover future thumbnail publicity requirements.

**Decision:** Siga com a opçao A
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-03: Large Video Upload Strategy (up to 10GB)

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** Buffering or streaming a 10GB file through the NestJS/Express process exhausts memory/event-loop resources, ties up HTTP connections, and fails on timeouts or flaky networks. The upload protocol defines the handshake contract between the backend API, object storage, and any future frontend client (`next-frontend/`).

**Options:**

### Option A: S3 Multipart Upload with Presigned Part URLs (direct client → storage)
- Client calls API (`POST /videos/uploads`) to create a `DRAFT` video record and initiate an S3 multipart upload (`CreateMultipartUpload`). API returns `videoId`, unique `shortId`/`slug`, `uploadId`, part size, and presigned `UploadPart` URLs (or an endpoint to sign parts on demand). Client uploads chunks directly to MinIO/S3 in parallel, then calls `POST /videos/:id/complete` with the collected `{ partNumber, eTag }` list so the API executes `CompleteMultipartUpload`.
- **Pros:** Video bytes **never** touch the NestJS API (zero API RAM/CPU/bandwidth bottleneck). Native support for files up to 5TB (10GB is well within limits with e.g. 16MB–64MB parts). Resilient: failed parts can be retried individually without restarting the whole upload. Pure S3-standard protocol — no extra upload server container.
- **Cons:** Slightly richer client handshake (initiate → upload parts → complete / abort). Requires CORS configuration on MinIO/S3 for direct browser uploads (future frontend phase). Must configure lifecycle cleanup or abort endpoint for abandoned multipart uploads.

### Option B: Single Presigned PUT URL (direct client → storage)
- API creates the `DRAFT` record and returns a single presigned `PutObject` URL. Client uploads the entire file in one HTTP `PUT` directly to MinIO/S3.
- **Pros:** Simplest possible handshake (one URL, one PUT). Video bytes still bypass the API.
- **Cons:** Hard S3 limit of **5GB per single PUT** — **cannot satisfy the 10GB requirement**. Any network interruption at 90% forces restarting from 0%.

### Option C: Streaming Proxy through NestJS API
- Client sends a `multipart/form-data` or raw stream to NestJS, which pipes chunks directly into S3 multipart upload without loading the full file into memory.
- **Pros:** Client only talks to one origin (no storage CORS needed). Works without presigned URL knowledge on the client.
- **Cons:** Still ties up an API HTTP connection and bandwidth for the full duration of a 10GB upload (minutes to hours), directly impacting API throughput and violating the intent of keeping the API unblocked. Fails on common reverse-proxy/load-balancer timeouts.

### Option D: tus Resumable Upload Protocol (`tus-node-server`)
- Deploy a tus-compliant upload endpoint or container that receives resumable chunks and writes to S3/MinIO storage.
- **Pros:** Industry-standard resumable upload protocol with mature browser clients (`tus-js-client`) and automatic pause/resume.
- **Cons:** Adds an extra protocol dependency (`@tus/server` + `@tus/s3-store`) or container and still proxies bytes through a Node.js server unless backed by dedicated edge infrastructure. Increases operational complexity relative to native S3 multipart.

**Recommendation:** **Option A (S3 Multipart Upload with Presigned Part URLs)** — It is the only S3-native option that satisfies the 10GB requirement (single PUT caps at 5GB) while keeping video traffic completely off the NestJS API and supporting per-part retries with no extra server container.

**Decision:** Siga com a opçao A

---

## TD-04: Video Worker Runtime & Deployment Topology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** FFmpeg/ffprobe processing is CPU- and I/O-intensive. Running it inside the HTTP API process risks starving request handling and makes independent scaling or resource limits impossible. `docs/diagrams/software-arch.mermaid` and `docs/informacoes.md` specify a separate `Video Worker` container.

**Options:**

### Option A: Separate NestJS Standalone Application Context container (same codebase, separate entrypoint)
- Add a second entrypoint (e.g., `src/worker.ts`) bootstrapped with `NestFactory.createApplicationContext(WorkerModule)` inside `nestjs-project/`. Run it as a dedicated `video-worker` service in `compose.yaml` using an image/Dockerfile that installs `ffmpeg`/`ffprobe`. Shares entities, TypeORM config, storage service, and queue definitions directly with the API.
- **Pros:** Zero code duplication — reuses existing `database.config.ts`, `storage.config.ts`, entities, repositories, and Joi validation (`TD-01`/`TD-03` of Phase 01). Isolates CPU/memory-heavy FFmpeg work from the HTTP API container. Scales independently (e.g., multiple worker replicas). Keeps `ffmpeg` binary out of the API container image.
- **Cons:** Slightly longer Docker build for the worker image (installs FFmpeg). Must ensure `WorkerModule` does not import HTTP-only modules (controllers, throttler, Swagger).

### Option B: In-process queue consumer inside `nestjs-api`
- Register the queue processor provider directly inside `AppModule` so the API container both serves HTTP requests and executes FFmpeg jobs.
- **Pros:** Single container and single build image in Compose. Simplest local startup.
- **Cons:** Violates the separate `Video Worker` container in `docs/diagrams/software-arch.mermaid` and `docs/informacoes.md` (auto-fail criterion). FFmpeg CPU/RAM spikes directly degrade API latency; API image must bundle FFmpeg.

### Option C: Separate standalone Node.js worker repository/package
- Create a brand-new `video-worker/` package at the monorepo root with its own `package.json`, DB driver/schema definitions, and queue consumer.
- **Pros:** Complete build and dependency isolation from NestJS. Could theoretically be rewritten in another language (e.g., Go/Rust) without touching `nestjs-project/`.
- **Cons:** Duplicates TypeORM entities, migrations awareness, config loading, and storage helpers (or requires introducing monorepo workspaces tooling prematurely). High ceremony for Phase 03 with no benefit over a second entrypoint in `nestjs-project/`.

**Recommendation:** **Option A (Separate NestJS Standalone Application Context container)** — Delivers true container isolation (matching `software-arch.mermaid` and Compose requirements) and keeps FFmpeg out of the API container while reusing 100% of existing NestJS config, entities, storage, and TypeORM infrastructure with zero duplication.

**Decision:** Siga com a opçao A

---

## TD-05: Video Metadata Extraction & Thumbnail Generation

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Once a video finishes uploading to object storage, the worker must extract duration and technical metadata (codec, resolution/width/height, mime/format, file size, bitrate if available) and generate a thumbnail image from a frame of the video. Note: `fluent-ffmpeg` was officially **deprecated and archived on May 22, 2025** (read-only on GitHub, no security/FFmpeg 6–7 updates).

**Options:**

### Option A: Direct `ffprobe`/`ffmpeg` CLI via `child_process` (`execFile`/`spawn`) reading from S3 presigned GET URL (no full-file disk download)
- Worker generates a short-lived internal presigned GET URL (using the Docker service hostname, e.g., `http://minio:9000/...`) and passes it directly as input to `ffprobe -print_format json -show_format -show_streams` and `ffmpeg -ss <offset> -i <url> -frames:v 1 -q:v 2 <tmpThumb.jpg>`. Only the small JPEG thumbnail is written to temp disk, uploaded to S3, and deleted in `finally`.
- **Pros:** Avoids the deprecated/archived `fluent-ffmpeg` dependency entirely — zero wrapper bloat or CVEs. For a 10GB video, avoids downloading the entire 10GB file to worker disk (HTTP Range seeking reads only headers and the target frame). Strictly typed JSON output from `ffprobe`. Safe argument array (`execFile`) prevents shell injection.
- **Cons:** Some non-faststart container formats (e.g., certain MP4s with `moov` atom at the end) still trigger extra HTTP range requests when probing. Requires handling process timeouts, stderr capture, and clean error mapping for corrupt files.

### Option B: Direct `ffprobe`/`ffmpeg` CLI reading from a temporary local disk copy
- Worker streams the full object from S3 to `/tmp/<videoId>.<ext>`, runs `ffprobe` and `ffmpeg` against the local file, uploads the thumbnail, and deletes the temp file in `finally`.
- **Pros:** Works reliably even for poorly muxed/non-seekable video formats that struggle over HTTP Range. Avoids any network stalls mid-FFmpeg execution.
- **Cons:** Requires **10GB+ of scratch disk per concurrent job** in the worker container (severe bottleneck at high concurrency). Much higher job latency due to copying the full 10GB binary before probing even starts.

### Option C: `fluent-ffmpeg` wrapper library
- Use the `fluent-ffmpeg` npm package to build `ffprobe` and screenshot commands via fluent JS chains.
- **Pros:** Familiar API in older Node.js tutorials and examples.
- **Cons:** **Deprecated and archived since May 2025** — no bug fixes, no security patches, no FFmpeg 7+ compatibility guarantees. Still wraps the exact same CLI binaries and requires installing FFmpeg in the container.

**Recommendation:** **Option A (Direct `ffprobe`/`ffmpeg` CLI via `child_process` reading from internal presigned GET URL)** — Eliminates the deprecated `fluent-ffmpeg` dependency, prevents 10GB disk exhaustion on the worker container, and keeps argument passing shell-injection safe with structured JSON output from `ffprobe`.

**Decision:** Opcao A

---

## TD-06: Video Status Lifecycle & Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** Phase 03 creates the video row as a draft when upload starts, transitions through asynchronous processing, and ends in ready or failed. Phase 04 will later add publication visibility (`public` / `unlisted` and `draft` → `published`). Choosing whether processing state and publication state share one enum affects Phase 04 extensibility.

**Options:**

### Option A: Single status enum (`DRAFT` → `PROCESSING` → `READY` / `FAILED`)
- One `status` column on `videos` tracks the entire lifecycle: created as `DRAFT` on upload initiation, moved to `PROCESSING` on upload completion/enqueue, and finalized to `READY` (with metadata + thumbnail key) or `FAILED` (with `processing_error` / failure reason) after retries are exhausted.
- **Pros:** Simple, direct state machine matching `docs/informacoes.md` ("rascunho → processando → pronto/erro"). Single column to query and filter in Phase 03.
- **Cons:** Conflates media processing with Phase 04's publication state (a video that is `READY` may still be an unpublished draft or published publicly). Requires migration/refactoring in Phase 04 to separate `visibility` or `published_at`.

### Option B: Separate `status` (lifecycle) and `visibility` (reserved for Phase 04) / decoupled `processing_status`
- Keep `status` focused on publication lifecycle (`DRAFT` initially; Phase 04 adds `PUBLISHED`) or keep `processing_status` (`PENDING_UPLOAD` → `PROCESSING` → `READY` → `FAILED`) explicitly separate from publication state (`status: DRAFT`). Store `processing_error` (nullable text) on terminal failure.
- **Pros:** Cleanly decouples background FFmpeg processing from user-facing publishing decisions in Phase 04. Avoids ambiguous states (e.g., "is a `READY` video already public?"). Clear retry semantics: a `FAILED` job can be retried without mutating publication intent.
- **Cons:** Two columns instead of one for a Phase 03-only reader. Slightly more verbose API contract and status DTOs in Phase 03.

### Option C: Minimal 3-state enum (`DRAFT` → `READY` / `FAILED`)
- Omit an explicit `PROCESSING` state and rely solely on the queue job state to know whether processing is in flight.
- **Pros:** Fewest enum values in PostgreSQL.
- **Cons:** Forces API reads to query the queue (Redis) alongside PostgreSQL to show accurate processing status to clients. Loses clear observability in the database and contradicts the expected `rascunho → processando → pronto/erro` transition.

**Recommendation:** **Option A (Single status enum: `DRAFT` → `PROCESSING` → `READY` / `FAILED`)** — Wait: compare honestly against Option B. Option A directly matches Phase 03's contract (`rascunho → processando → pronto/erro`) with minimal schema complexity (and Phase 04 can add a `visibility` column or `published_at` timestamp cleanly without breaking `status`). Option B is cleaner long-term if you want zero semantic overload between processing completion and publication right away.

**Decision:** Opcao A

---

## TD-07: Unique Video URL Identifier Strategy

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Every video needs a unique, URL-safe, collision-free identifier for watch, streaming, and download URLs (e.g., `/videos/:publicId` or `/watch/:slug`). This identifier is part of the public API contract consumed by future frontend routes (`next-frontend/`) and external links (including unlisted videos in Phases 04–05).

**Options:**

### Option A: Random URL-safe short ID (11-character base62/base64url via `crypto` / `nanoid`)
- Keep `id` (`uuid`) as the internal primary key and add a unique, indexed `public_id` (or `slug`/`short_id`) column of 11 URL-safe characters (`[A-Za-z0-9_-]`, ~64 bits of entropy, YouTube-style) generated with `crypto.randomBytes`. Handle the vanishingly rare unique-constraint collision with a small retry loop.
- **Pros:** Clean, human-shareable URLs (`/watch/dQw4w9WgXcQ`). Zero dependency on mutable video title (title edits in Phase 04 never break links). Does not leak internal UUID/creation order. No extra npm dependency needed when using Node's built-in `crypto`.
- **Cons:** Adds one extra unique indexed column alongside `id` (`uuid`). Not human-readable for SEO words (unlike title slugs).

### Option B: Reuse internal UUID v4 (`id`) directly in URLs
- Expose the primary key `id` (`uuid`) directly as the unique URL segment (`/videos/<uuid>`).
- **Pros:** Zero extra column, zero collision retry logic, already guaranteed unique and indexed as PK.
- **Cons:** Long, noisy URLs (36 characters with hyphens). Ties public URL contract directly to the internal database primary key.

### Option C: Slugified title + short random suffix (`my-video-title-a1b2c3`)
- Generate a URL slug from the video title appended with a random suffix (e.g., 6–8 chars) for uniqueness.
- **Pros:** Human-readable and slightly SEO-friendly URLs.
- **Cons:** Couples URL generation to the title (which may be a placeholder or filename during draft upload initiation in Phase 03, before the user edits metadata in Phase 04). Requires unicode normalization/transliteration edge cases.

**Recommendation:** **Option A (Random 11-char URL-safe `public_id` using Node `crypto` + internal `uuid` PK)** — Produces clean YouTube-like shareable URLs that never break when titles are edited in Phase 04, adds zero extra dependencies, and enforces uniqueness at the PostgreSQL constraint level with a bounded retry loop.

**Decision:** Opcao A

---

## TD-08: Video Streaming & Download Delivery Strategy

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Players require seeking without downloading the whole file (HTTP `Range` / `206 Partial Content`). Downloads must trigger a save-file disposition (`Content-Disposition: attachment`). The delivery mechanism determines whether video bytes flow through the NestJS API or directly from MinIO/S3, directly affecting API scalability and access control.

**Options:**

### Option A: API-mediated HTTP Range streaming (`206 Partial Content`) & download proxy
- Clients call `GET /videos/:identifier/stream` (honoring `Range: bytes=start-end`, returning `206 Partial Content`, `Accept-Ranges: bytes`, `Content-Range`, `Content-Length`, `Content-Type`) and `GET /videos/:identifier/download` (streaming with `Content-Disposition: attachment; filename="..."`). NestJS opens an S3 `GetObjectCommand` stream (passing the `Range` header for streaming) and pipes it directly to the Express response without buffering.
- **Pros:** Works cleanly in local Docker Compose and e2e tests (`supertest`) **without** exposing MinIO hostnames (`http://minio:9000`) to external browsers. Centralizes authorization, future view-counting (Phase 05), and `unlisted` access checks in the API. No presigned URL expiration issues mid-playback for long videos.
- **Cons:** Video egress bandwidth passes through the NestJS API process (streaming, not buffered — low RAM, but consumes network I/O and open sockets). Scaling to high concurrent viewership eventually motivates a CDN/edge layer.

### Option B: Short-lived S3 Presigned GET URLs (direct client → storage)
- API returns a JSON payload (or `302` redirect) containing a short-lived presigned `GetObject` URL (S3 natively supports `Range` / `206` and `ResponseContentDisposition: attachment` for downloads).
- **Pros:** Zero video egress bandwidth on the NestJS API. Ideal for production behind S3 + CloudFront/CDN.
- **Cons:** In local Docker Compose, the internal hostname `http://minio:9000` used by the API/worker is **not reachable** from the host browser/test client without dual-endpoint config (`S3_ENDPOINT` vs `S3_PUBLIC_ENDPOINT`). Long videos can hit presigned URL expiration mid-seek. Harder to assert full streaming behavior cleanly via `supertest` without following external redirects.

### Option C: Hybrid — Presigned URLs for streaming (production) / configurable public endpoint + API download redirect
- API issues presigned URLs using a dedicated `S3_PUBLIC_ENDPOINT` for direct browser/player playback (matching `software-arch.mermaid`'s `frontend -> storage: Streams`), and a separate endpoint for download returning a presigned URL with `ResponseContentDisposition: attachment`.
- **Pros:** Aligns directly with `software-arch.mermaid` (`Frontend → Object Storage: Streams`). Offloads bandwidth in production while staying configurable for local MinIO (`localhost:9000`).
- **Cons:** Requires managing two S3 endpoint env vars (`S3_ENDPOINT` internal vs `S3_PUBLIC_ENDPOINT` external) because AWS S3 signatures include the `Host` header — signing with `minio:9000` breaks when fetched via `localhost:9000`.

**Recommendation:** **Option A (API-mediated HTTP Range streaming & download proxy)** for Phase 03 backend delivery — or **Option C** if strict alignment with `software-arch.mermaid` (`Frontend → Storage: Streams`) is preferred over zero-config local/e2e simplicity. Option A gives rock-solid `206 Partial Content` behavior testable directly via `supertest`, centralizes authorization, and avoids dual-host signature complexity; migrating playback to CDN/presigned URLs later only changes the controller response behind the same URL contract.

**Decision:** Opcao A

---

## TD-09: Upload Completion Trigger & Job Idempotency

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Serviço de processamento em segundo plano (filas)"

**Context:** Because large files upload directly to MinIO/S3 (`TD-03`), the API/queue needs a reliable signal that all parts have landed before enqueuing video processing. Duplicate completion requests (e.g., network retries from client) must not spawn duplicate FFmpeg jobs.

**Options:**

### Option A: Explicit API completion endpoint (`POST /videos/:id/complete`) with S3 verification & idempotent job ID
- Client calls `POST /videos/:id/complete` after finishing all part uploads. The API verifies ownership, calls `CompleteMultipartUpload` (or `HeadObject` if already completed), transitions video status `DRAFT` → `PROCESSING` atomically (only if currently `DRAFT`), and enqueues the job using a deterministic `jobId` (e.g., `process-video:<videoId>`) to prevent duplicate processing.
- **Pros:** Works identically on MinIO (dev) and AWS S3 (prod) with zero broker/webhook wiring. Guarantees atomic ownership check and exact client feedback (returns HTTP error immediately if parts are missing/invalid). Deterministic `jobId` makes duplicate retries idempotent.
- **Cons:** Relies on the client calling `/complete`; abandoned uploads stay in `DRAFT` until explicitly aborted or cleaned up.

### Option B: S3/MinIO Bucket Event Notifications → Webhook/Queue
- Configure MinIO/S3 to publish `s3:ObjectCreated:*` events to an internal API webhook or queue when an object finishes writing.
- **Pros:** Automatic trigger even if the client disconnects immediately after the final upload byte.
- **Cons:** MinIO webhook config differs from AWS S3 Event Notifications (provider-specific Compose setup). Harder to test deterministically in integration/e2e suites and still requires an API call to finalize multipart uploads (`CompleteMultipartUpload`).

### Option C: Periodic DB polling / reconciliation job
- A scheduled cron job periodically scans `DRAFT` videos, calls `HeadObject` on S3, and enqueues processing when objects appear.
- **Pros:** Recovers missed completion calls automatically.
- **Cons:** Adds unnecessary polling latency and S3 `HeadObject` load. Does not finalize multipart uploads without a client-provided part/ETag list.

**Recommendation:** **Option A (Explicit API completion endpoint with S3 verification & idempotent job ID)** — Strictly required to finalize S3 Multipart Uploads (`CompleteMultipartUpload` needs the client's ETags), works identically across MinIO and AWS S3, is immediately testable in e2e/integration suites, and enforces idempotency via both DB state transition guard and deterministic queue `jobId`.

**Decision:** Opcao A

**Revisions:**
- 2026-12-30 — Deterministic `jobId` uses `process-video-${videoId}` (hyphen instead of colon `:`). Rationale: BullMQ v5 rejects colons in custom job IDs (`Custom Id cannot contain :`).

---

## TD-10: Environment Variables Schema & Docker Compose Structure

**Scope:** Repo-wide

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)"

**Context:** Phase 03 introduces new cross-component infrastructure: object storage (MinIO), message queue (Redis if `TD-01` = A), and the video worker container. Environment variable keys must stay consistent across `nestjs-project/src/config/env.validation.ts`, `registerAs()` config files, `nestjs-project/.env.example`, and `nestjs-project/compose.yaml` (following Phase 01's config foundation and Docker networking rule: always use Compose service names, never `localhost`).

**Options:**

### Option A: Extend `nestjs-project/compose.yaml` and existing `src/config/` namespaced pattern
- Add `minio` (plus a one-shot `minio-init` bucket-creation job), `redis` (if BullMQ is chosen), and `video-worker` directly to `nestjs-project/compose.yaml`. Add `src/config/storage.config.ts`, `src/config/queue.config.ts`, and `src/config/video.config.ts` (using `registerAs()`), validate all new keys in `src/config/env.validation.ts` (Joi), and document defaults in `nestjs-project/.env.example` using service names (`minio`, `redis`, `db`).
- **Pros:** Fully consistent with Phase 01 (`registerAs` + Joi + `nestjs-project/.env`). Single `docker compose up -d` brings up the entire backend stack (API, DB, Mailpit, MinIO, Redis, Worker). Zero extra monorepo tooling or root compose files.
- **Cons:** `nestjs-project/compose.yaml` grows larger (still manageable at ~6 services).

### Option B: Split Compose files using `include` / Docker Compose `profiles`
- Keep core services in `nestjs-project/compose.yaml` and move MinIO/Redis/worker into `compose.storage.yaml` or `compose.worker.yaml` referenced via `include` or gated behind `--profile videos`.
- **Pros:** Developers working only on auth could skip starting storage/worker containers.
- **Cons:** Breaks the expectation of a single `docker compose up -d` bringing up the whole backend stack (risking missing services during e2e tests). Adds unnecessary file fragmentation for only 3–4 new services.

**Recommendation:** **Option A (Extend `nestjs-project/compose.yaml` and existing `src/config/` namespaced pattern)** — Directly continues Phase 01's established `registerAs()` + Joi + per-subproject `.env` conventions and guarantees `docker compose up -d` starts the entire backend stack (including storage, queue, and worker) with zero profile flags.

**Decision:** Opcao A

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Message Queue Technology | Option A (BullMQ + Redis) | A (BullMQ + Redis) |
| TD-02 | Backend | Object Storage Client & Bucket Layout | Option A (AWS SDK v3, single bucket + prefixes) | A (AWS SDK v3, single bucket + prefixes) |
| TD-03 | Cross-layer | Large Video Upload Strategy (up to 10GB) | Option A (S3 Multipart Upload + Presigned Part URLs) | A (S3 Multipart Upload + Presigned Part URLs) |
| TD-04 | Backend | Video Worker Runtime & Deployment Topology | Option A (Separate NestJS Standalone App Context container) | A (Separate NestJS Standalone App Context container) |
| TD-05 | Backend | Video Metadata Extraction & Thumbnail Generation | Option A (Direct `ffprobe`/`ffmpeg` CLI via `child_process` + presigned GET URL) | A (Direct ffprobe/ffmpeg CLI via child_process + presigned GET URL) |
| TD-06 | Backend | Video Status Lifecycle & Failure Handling | Option A (Single status enum `DRAFT` → `PROCESSING` → `READY`/`FAILED`) — or Option B for Phase 04 decoupling | A (Single status enum: DRAFT → PROCESSING → READY/FAILED) |
| TD-07 | Cross-layer | Unique Video URL Identifier Strategy | Option A (11-char URL-safe `public_id` via `crypto` + internal `uuid` PK) | A (11-char URL-safe public_id via crypto + internal uuid PK) |
| TD-08 | Cross-layer | Video Streaming & Download Delivery Strategy | Option A (API-mediated HTTP Range `206` & download proxy) — or Option C for direct storage streams | A (API-mediated HTTP Range 206 & download proxy) |
| TD-09 | Backend | Upload Completion Trigger & Job Idempotency | Option A (Explicit `POST /videos/:id/complete` + S3 verification + deterministic `jobId`) | A (Explicit POST /videos/:id/complete + S3 verification + deterministic jobId) |
| TD-10 | Repo-wide | Environment Variables Schema & Docker Compose Structure | Option A (Extend `nestjs-project/compose.yaml` + `src/config/` `registerAs()` pattern) | A (Extend nestjs-project/compose.yaml + src/config/ registerAs() pattern) |
