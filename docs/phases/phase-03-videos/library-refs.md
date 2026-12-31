---
libs:
  "@nestjs/bullmq":
    version: "^11.0.0"
    source: "official-docs"
    fetched_at: "2026-12-30T18:03:15-03:00"
  "bullmq":
    version: "^5.0.0"
    source: "official-docs"
    fetched_at: "2026-12-30T18:03:15-03:00"
  "ioredis":
    version: "^5.0.0"
    source: "official-docs"
    fetched_at: "2026-12-30T18:03:15-03:00"
  "@aws-sdk/client-s3":
    version: "^3.729.0"
    source: "official-docs"
    fetched_at: "2026-12-30T18:03:15-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.729.0"
    source: "official-docs"
    fetched_at: "2026-12-30T18:03:15-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T18:03:08-03:00"
---

# Library References — phase-03-videos

Cached official documentation excerpts and integration gotchas for libraries introduced in Phase 03 (`nestjs-project/`).

---

## @nestjs/bullmq

**Version line:** `^11.0.0` (compatible with `@nestjs/core ^11.0.1` installed in `nestjs-project/`; **do NOT install `12.x`**, which targets NestJS 12).
**Decided in:** `phase-03-videos/TD-01` (Option A — BullMQ + Redis).

### 1. Root async setup (`BullModule.forRootAsync`)

Follow Phase 01's `registerAs()` + `ConfigType<typeof queueConfig>` convention using the Docker Compose service name (`redis`, never `localhost`):

```typescript
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import queueConfig from './config/queue.config';

BullModule.forRootAsync({
  imports: [ConfigModule],
  inject: [queueConfig.KEY],
  useFactory: (config: ConfigType<typeof queueConfig>) => ({
    connection: {
      host: config.host,
      port: config.port,
      password: config.password,
      maxRetriesPerRequest: null,
    },
  }),
});
```

### 2. Producer registration (API `VideosModule`)

Register the queue in the API module and inject via `@InjectQueue()`. **Never register `@Processor(...)` inside `AppModule`** — processors run exclusively in the dedicated `video-worker` container (`TD-04`).

```typescript
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';

// In VideosModule imports:
BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE });

// In producer service:
constructor(
  @InjectQueue(VIDEO_PROCESSING_QUEUE)
  private readonly videoProcessingQueue: Queue<VideoProcessingJobData>,
) {}
```

### 3. Consumer registration (`WorkerModule` only)

In the standalone worker entrypoint (`src/worker.ts` bootstrapped with `NestFactory.createApplicationContext(WorkerModule)`), extend `WorkerHost` and handle worker events via `@OnWorkerEvent()`:

```typescript
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  async process(job: Job<VideoProcessingJobData>): Promise<void> {
    this.logger.log(`Processing job ${job.id} for video ${job.data.videoId}`);
    // Run ffprobe, generate JPEG thumbnail, upload thumbnail, update video READY
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job<VideoProcessingJobData>) {
    this.logger.log(`Job ${job.id} completed`);
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<VideoProcessingJobData> | undefined, err: Error) {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    // Only mark FAILED in PostgreSQL once all retries are exhausted
    if (job.attemptsMade >= maxAttempts) {
      this.logger.error(`Job ${job.id} permanently failed: ${err.message}`);
      // Update video status = FAILED, processing_error = err.message
    }
  }
}
```

---

## bullmq

**Version line:** `^5.0.0`.
**Decided in:** `phase-03-videos/TD-01`, `phase-03-videos/TD-09`.

### 1. Enqueueing with deterministic `jobId`, retries & exponential backoff

```typescript
await this.videoProcessingQueue.add(
  'process-video',
  { videoId, storageKey },
  {
    jobId: `process-video-${videoId}`,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 5000,
    },
    removeOnComplete: 100,
    removeOnFail: 500,
  },
);
```

### 2. Critical gotchas (v5)

- **Custom `jobId` MUST NOT contain colons (`:`):** BullMQ uses `:` internally as a Redis key separator and throws `Custom Id cannot contain :`. Always use hyphens (`process-video-${videoId}`), per `phase-03-videos/TD-09` revision.
- **Custom `jobId` MUST NOT be a pure integer string:** Always prefix with a non-digit string (e.g., `process-video-`).
- **Premature failure updates:** `@OnWorkerEvent('failed')` fires after *every* failed attempt, not just the final one. Guard DB terminal state transitions (`FAILED` + `processing_error`) with `job.attemptsMade >= (job.opts.attempts ?? 1)`.

---

## ioredis

**Version line:** `^5.0.0` (explicit peer/direct dependency required by newer BullMQ releases).
**Decided in:** `phase-03-videos/TD-01`.

### Connection notes

- Passing a plain connection options object `{ host, port, password, maxRetriesPerRequest: null }` lets BullMQ manage its dedicated blocking/non-blocking Redis connections cleanly.
- `maxRetriesPerRequest: null` is required by BullMQ workers using blocking Redis commands (`BZPOPMIN`).
- Always use the Docker Compose service name (`REDIS_HOST=redis`, never `localhost`).

---

## @aws-sdk/client-s3

**Version line:** `^3.729.0`.
**Decided in:** `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-08`.

### 1. `S3Client` initialization (MinIO + AWS S3 compatible)

Starting at AWS SDK v3 `3.729.0`, flexible checksum calculation (`WHEN_SUPPORTED`) runs by default and breaks presigned URLs/uploads against MinIO (`SignatureDoesNotMatch` / `NotImplemented`). Explicitly set both checksum flags to `'WHEN_REQUIRED'` and `forcePathStyle: true` (when targeting MinIO / custom endpoint):

```typescript
import { S3Client } from '@aws-sdk/client-s3';

const s3Client = new S3Client({
  region: config.region,
  endpoint: config.endpoint,
  credentials: {
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  },
  forcePathStyle: config.forcePathStyle,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
```

### 2. Commands used in Phase 03

- **`CreateMultipartUploadCommand`** — initiates multipart upload and returns `UploadId`.
- **`UploadPartCommand`** — uploads a single chunk (presigned directly to client). **S3 limits:** minimum part size is **5 MiB** (except the last part), maximum part size is **5 GiB**, maximum **10,000 parts** per upload.
- **`CompleteMultipartUploadCommand`** — assembles the object from `{ MultipartUpload: { Parts: [{ PartNumber, ETag }] } }` sorted by `PartNumber` ascending.
- **`AbortMultipartUploadCommand`** — cancels an incomplete multipart upload and cleans up orphan parts.
- **`HeadObjectCommand`** — checks object existence, `ContentLength`, `ContentType`, and `ETag` without downloading body bytes (used on completion verification).
- **`PutObjectCommand`** — uploads generated JPEG thumbnails (`thumbnails/<videoId>/thumb.jpg`).
- **`GetObjectCommand`** — supports `Range: 'bytes=start-end'` for HTTP `206 Partial Content` streaming; `response.Body` is a Node.js `Readable` stream (pipe directly to Express `Response`, never buffer in RAM).
- **`DeleteObjectCommand`** — removes objects on cleanup/failure rollback if needed.

---

## @aws-sdk/s3-request-presigner

**Version line:** `^3.729.0`.
**Decided in:** `phase-03-videos/TD-03`, `phase-03-videos/TD-05`.

### 1. Dual `S3Client` pattern (prevents Docker `SignatureDoesNotMatch`)

AWS SigV4 binds the `Host` header into the presigned URL signature. Inside Docker Compose, API/worker reach MinIO via `http://minio:9000`, whereas external clients on the host reach it via `http://localhost:9000`. Instantiate two clients:

1. **`internalClient`** (`S3_ENDPOINT`, e.g., `http://minio:9000`) — used for backend commands (`CreateMultipartUpload`, `CompleteMultipartUpload`, `AbortMultipartUpload`, `HeadObject`, `PutObject`, `GetObject`) AND for signing internal worker GET URLs passed to `ffprobe`/`ffmpeg`.
2. **`publicPresignClient`** (`S3_PUBLIC_ENDPOINT || S3_ENDPOINT`, e.g., `http://localhost:9000`) — used exclusively with `getSignedUrl()` for client-facing `UploadPartCommand` presigned URLs.

### 2. Generating presigned URLs

```typescript
import { GetObjectCommand, UploadPartCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// Client-facing upload part URL (15 min = 900s)
const uploadUrl = await getSignedUrl(
  publicPresignClient,
  new UploadPartCommand({
    Bucket: bucket,
    Key: storageKey,
    UploadId: uploadId,
    PartNumber: partNumber,
  }),
  { expiresIn: 900 },
);

// Worker-internal read URL for ffprobe/ffmpeg (5 min = 300s)
const readUrl = await getSignedUrl(
  internalClient,
  new GetObjectCommand({
    Bucket: bucket,
    Key: storageKey,
  }),
  { expiresIn: 300 },
);
```

**Notes:**
- `expiresIn` is in seconds (default `900`). For multipart uploads, the upload of each part must *start* before its URL expires.
- Browser-based direct uploads (future frontend phase) require bucket CORS allowing `PUT` and exposing the `ETag` header (`ExposeHeaders: ["ETag"]`).
