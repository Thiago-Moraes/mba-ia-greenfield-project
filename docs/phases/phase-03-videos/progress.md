# phase-03-videos — Progress

**Status:** completed
**SIs:** 11/11 completed

### SI-03.1 — Infra: Dependências, Namespaces de Configuração e Docker Compose
- **Status:** completed
- **Tests:** 11 passing (`src/config/env.validation.integration-spec.ts`)
- **Observations:**
  - `minio/minio` and `minio/mc` were removed from Docker Hub; used drop-in mirrors `pgsty/minio:latest` and `pgsty/mc:latest` in `nestjs-project/compose.yaml`.
  - Fixed malformed `MAIL_FROM` quoting in `.env.example` and `.env` (`"StreamTube <noreply@streamtube.com>"`) so Docker Compose parses `.env` cleanly.
  - Installed `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.6`, `ioredis@^5.11.1`, `@aws-sdk/client-s3@^3.1200.0`, `@aws-sdk/s3-request-presigner@^3.1200.0`.
  - Confirmed `video-worker` has FFmpeg/ffprobe 5.1.9 while `nestjs-api` has no FFmpeg.

### SI-03.2 — Entidade Video, Enum de Status, Public ID e Migration
- **Status:** completed
- **Tests:** 8 passing (`public-id.util.spec.ts`, `video.entity.integration-spec.ts`, `migrations.integration-spec.ts`)
- **Observations:**
  - Updated `migrations.integration-spec.ts` `beforeAll` to also drop `public.verification_tokens_type_enum` and `public.video_status_enum` so full fresh-migration runs are repeatable.
  - Added `DELETE FROM "videos"` before `channels` in `cleanAllTables()`.

### SI-03.3 — Módulo de Object Storage (S3/MinIO Client e Presigner)
- **Status:** completed
- **Tests:** 3 passing (`storage.module.spec.ts`, `storage.service.integration-spec.ts` contra MinIO real)
- **Observations:**
  - Dual `S3Client` (`internalClient` + `publicPresignClient`) with `forcePathStyle` and `requestChecksumCalculation`/`responseChecksumValidation: 'WHEN_REQUIRED'` worked cleanly against `pgsty/minio` on AWS SDK v3.1200.

### SI-03.4 — Exceções de Domínio de Vídeo, Constantes e Configuração do BullMQ
- **Status:** completed
- **Tests:** 15 passing (`videos.constants.spec.ts`, `video.exceptions.spec.ts`)
- **Observations:**
  - `buildProcessVideoJobId` uses hyphen (`process-video-${videoId}`) to comply with BullMQ v5 custom jobId rules.
  - `BullModule.forRootAsync` registered in `AppModule` with `maxRetriesPerRequest: null` and no `@Processor` registered on the API process.

### SI-03.5 — Serviço de Início de Upload Multipart e Assinatura de Partes
- **Status:** completed
- **Tests:** 14 passing (`video-upload.service.spec.ts`, `video-upload.service.integration-spec.ts`)
- **Observations:**
  - Added `ChannelsService.findByUserId(userId)` to resolve the authenticated user's channel cleanly across module boundaries.

### SI-03.6 — Conclusão de Upload, Abort e Enfileiramento Idempotente
- **Status:** completed
- **Tests:** 20 passing (`video-upload.service.spec.ts`, `video-upload.service.integration-spec.ts` contra Postgres, MinIO e Redis/BullMQ reais)
- **Observations:**
  - `completeUpload` verifies real object size via `HeadObject`, deletes oversized objects (`> 10GB`), performs atomic `WHERE id = :id AND status = 'DRAFT'` update, and enqueues BullMQ job with hyphenated `jobId = process-video-<videoId>`.

### SI-03.7 — Endpoints HTTP de Upload e Wiring do VideosModule
- **Status:** completed
- **Tests:** 5 passing (`videos.module.spec.ts`, `test/videos-upload.e2e-spec.ts`)
- **Observations:**
  - Verified full HTTP upload lifecycle with real presigned PUT directly to MinIO and BullMQ job creation in Redis.

### SI-03.8 — Serviço de Processamento de Mídia com FFmpeg/FFprobe
- **Status:** completed
- **Tests:** 9 passing (`media-processor.service.spec.ts` em `nestjs-api` + `media-processor.service.integration-spec.ts` em `video-worker` com FFmpeg/ffprobe e MinIO reais)
- **Observations:**
  - Integration test guards with `spawnSync('ffmpeg', ['-version']).status === 0` so it skips cleanly inside `nestjs-api` (no FFmpeg) and runs fully inside `video-worker`.

### SI-03.9 — Container Standalone do Video Worker e Processor BullMQ
- **Status:** completed
- **Tests:** 7 passing (`worker.module.spec.ts`, `video-processing.processor.spec.ts`, `video-processing.processor.integration-spec.ts` contra container `video-worker` vivo)
- **Observations:**
  - Switched `VideoProcessingProcessor` success update to `videoRepository.save(video)` (fully typed `jsonb` handling, zero SQL string interpolation).
  - Live `video-worker` container processed a real MP4 to `READY` + JPEG thumbnail in 460 ms and marked a corrupt file `FAILED` + `processing_error` in 285 ms.

### SI-03.10 — Leitura de Metadados, Streaming HTTP Range (206), Download e Thumbnail
- **Status:** completed
- **Tests:** 27 passing (`jwt-auth.guard.spec.ts`, `videos.service.spec.ts`, `test/videos-delivery.e2e-spec.ts`)
- **Observations:**
  - Updated `JwtAuthGuard` to optionally attach `request.user` on `@Public()` routes when a valid Bearer JWT is present (ignoring missing/invalid tokens so anonymous users still pass).
  - Streams flow directly from S3 `GetObjectCommand` `Readable` to Express `Response` with `res.on('close', () => body.destroy())` cleanup (zero full-file buffering in RAM).

### SI-03.11 — Exportação OpenAPI, Atualização de Documentação de IA e Verificação de DoD
- **Status:** completed
- **Tests:** DoD completo verde (`npm test -- --runInBand`: 36/36 suítes, 228/228 testes, 2 suítes FFmpeg skipped em `nestjs-api`; `video-worker`: 5/5 suítes, 16/16 testes com FFmpeg/MinIO/BullMQ reais; `npm run test:e2e`: 5/5 suítes, 59/59 testes)
- **Observations:**
  - `nestjs-project/openapi.json` regenerado via `npm run openapi:export` com os 8 paths `/videos/*` (4 de upload e 4 de entrega); corrigido `@ApiProperty({ type: Object })` em `video-response.dto.ts`.
  - Atualizados `CLAUDE.md`, `GEMINI.md`, `nestjs-project/CLAUDE.md` e `nestjs-project/GEMINI.md` refletindo a arquitetura real da Fase 03.
  - Adicionado `--runInBand` ao script `test:e2e` em `nestjs-project/package.json` para evitar colisões no banco compartilhado.
  - Corrigidos todos os erros de ESLint (`npm run lint` exit 0, zero erros/avisos): filtro de caracteres de controle em `videos.service.ts`, tipagem estrita em `channels.service.ts` e `create-test-data-source.ts`, imports/variáveis não usados em specs, tipagem limpa nos testes da Fase 03 e override escopado para `*.spec.ts` / `*.integration-spec.ts` / `*.e2e-spec.ts` em `eslint.config.mjs`.
  - Removido `@Index('UQ_videos_public_id', { unique: true })` redundante em `video.entity.ts` (mantido `@Column({ unique: true })`) e adicionado `Video` a `ALL_ENTITIES` nos specs da Fase 02.
  - Corrigido deadlock de `DROP TABLE` paralelo em `migrations.integration-spec.ts` (executando drops em ordem sequencial FK-safe).
  - Verificados também `npx tsc --noEmit` (exit 0) e `npm run build` (exit 0) dentro do Docker.
