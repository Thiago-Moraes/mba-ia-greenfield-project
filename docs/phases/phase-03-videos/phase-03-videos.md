---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-30T18:03:30-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-30T18:03:30-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T18:03:08-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-01T15:37:39-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o backend completo de upload e processamento de vídeos no `nestjs-project/` com armazenamento em object storage S3/MinIO, fila assíncrona BullMQ/Redis e container worker FFmpeg/ffprobe dedicado, suportando upload multipart direto de até 10GB com pré-cadastro em rascunho (`DRAFT`), extração automática de metadados e thumbnail JPEG, identificador de URL único (`public_id`), reprodução via streaming HTTP Range (`206 Partial Content`) e download.

---

## Step Implementations

### SI-03.1 — Infra: Dependências, Namespaces de Configuração e Docker Compose

**Description:** Instalar as dependências de fila e object storage compatíveis com NestJS 11, criar os namespaces de configuração (`storage`, `queue`, `video`) com validação Joi e adicionar `minio`, `minio-init`, `redis` e `video-worker` ao `nestjs-project/compose.yaml`.

**Technical actions:**

1. Instalar dependências dentro de `nestjs-project/`: `@nestjs/bullmq@^11.0.0`, `bullmq@^5.0.0`, `ioredis@^5.0.0`, `@aws-sdk/client-s3@^3.729.0` e `@aws-sdk/s3-request-presigner@^3.729.0` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`; **não** instalar `@nestjs/bullmq@12`).
2. Criar `src/config/storage.config.ts`, `src/config/queue.config.ts` e `src/config/video.config.ts` usando `registerAs()` (per `phase-01-configuracao-base/TD-03`, `phase-03-videos/TD-10`), incluindo `S3_ENDPOINT` (interno, ex.: `http://minio:9000`) e `S3_PUBLIC_ENDPOINT` (presign, default `S3_ENDPOINT`) per `AMB-2`.
3. Atualizar `src/config/env.validation.ts` (Joi) e `nestjs-project/.env.example` com todas as chaves `S3_*`, `REDIS_*` e `VIDEO_*` (sempre usando nomes de serviço do Compose: `minio`, `redis`, `db`).
4. Criar `nestjs-project/Dockerfile.worker` baseado em Node 25 com `ffmpeg` instalado (mantendo `ffmpeg` fora da imagem da API, per `phase-03-videos/TD-04`).
5. Estender `nestjs-project/compose.yaml` adicionando `minio` (healthcheck + volume), `minio-init` (criação idempotente do bucket `streamtube` + CORS expondo `ETag`), `redis` (healthcheck + volume) e `video-worker` (per `phase-03-videos/TD-10`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `env.validation.ts` | Integration: validação Joi das novas variáveis `S3_*`, `REDIS_*` e `VIDEO_*` (defaults e rejeição de ausentes/inválidas) | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` sobe `db`, `mailpit`, `minio`, `minio-init`, `redis`, `nestjs-api` e `video-worker` sem erros; `minio-init` cria o bucket `streamtube` de forma idempotente e encerra com código `0`.
- `docker compose exec video-worker ffmpeg -version` e `ffprobe -version` executam com sucesso; `nestjs-api` permanece sem FFmpeg instalado.
- `env.validation.ts` rejeita startup quando variáveis obrigatórias de storage/fila estão ausentes ou com formato inválido (ex.: `S3_ENDPOINT` não-URI) e aplica default de `S3_PUBLIC_ENDPOINT = S3_ENDPOINT`.
- `package.json` declara `@nestjs/bullmq` na linha `^11.x` e `@aws-sdk/client-s3` / `@aws-sdk/s3-request-presigner` na linha `^3.729.x+`.

---

### SI-03.2 — Entidade Video, Enum de Status, Public ID e Migration

**Description:** Criar o modelo persistente `Video` ligado a `Channel` (N:1), o enum `VideoStatus`, o gerador de `public_id` curto URL-safe e a migration versionada `CreateVideos`.

**Technical actions:**

1. Criar `src/videos/video-status.enum.ts` com `VideoStatus` (`DRAFT`, `PROCESSING`, `READY`, `FAILED`) (per `phase-03-videos/TD-06`).
2. Criar `src/videos/entities/video.entity.ts` espelhando literalmente `### Data Model → Video` (campos `id`, `channel_id`, `public_id`, `title`, `original_filename`, `mime_type`, `file_size`, `status`, `storage_key`, `thumbnail_key`, `upload_id`, `duration_seconds`, `width`, `height`, `codec`, `bitrate`, `metadata`, `processing_error`, `created_at`, `updated_at`) e relação `ManyToOne(() => Channel, ...)` com `ON DELETE CASCADE`.
3. Atualizar `src/channels/entities/channel.entity.ts` adicionando relação inversa `OneToMany(() => Video, (video) => video.channel)`.
4. Criar `src/videos/public-id.util.ts` exportando `generatePublicId()` (11 caracteres URL-safe `[A-Za-z0-9_-]` via `crypto.randomBytes`, sem dependências externas, per `phase-03-videos/TD-07`).
5. Criar migration `src/database/migrations/<timestamp>-CreateVideos.ts` criando o enum Postgres `video_status_enum`, a tabela `videos`, FK `channel_id → channels(id) ON DELETE CASCADE`, unique `UQ_videos_public_id` e índices `IDX_videos_channel_id` e `IDX_videos_status` (com `down()` reversível).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `public-id.util.ts` | Unit: tamanho 11 chars, charset `[A-Za-z0-9_-]`, ausência de colisão em amostra | `src/videos/public-id.util.spec.ts` |
| `video.entity.ts` | Integration: persistência, defaults (`status = 'DRAFT'`), FK `channel_id`, `ON DELETE CASCADE`, unique `public_id` | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` migration | Integration: `migration:run` / `migration:revert` limpa no PostgreSQL | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `docker compose exec nestjs-api npm run migration:run` cria `video_status_enum`, tabela `videos`, FK para `channels` e os três índices esperados; `migration:revert` remove tudo sem resíduos.
- Inserir um `Video` sem informar `status` persiste `status = 'DRAFT'` e preenche `created_at` / `updated_at`.
- Inserir dois vídeos com o mesmo `public_id` falha com violação de constraint única (`23505`).
- Deletar um `Channel` remove em cascata seus registros em `videos`.
- `generatePublicId()` gera sempre strings de exatamente 11 caracteres pertencentes a `[A-Za-z0-9_-]`.

---

### SI-03.3 — Módulo de Object Storage (S3/MinIO Client e Presigner)

**Description:** Encapsular toda comunicação com S3/MinIO no `StorageModule` reutilizável pela API e pelo worker, utilizando o padrão de dois `S3Client` para evitar `SignatureDoesNotMatch` e garantindo compatibilidade com AWS SDK v3 `3.729+`.

**Technical actions:**

1. Criar `src/storage/storage.types.ts` definindo interfaces de retorno (`MultipartUploadInit`, `CompletedPartInput`, `ObjectHeadResult`, `ObjectStreamResult`).
2. Criar `src/storage/storage.service.ts` instanciando `internalClient` (`S3_ENDPOINT`) e `publicPresignClient` (`S3_PUBLIC_ENDPOINT || S3_ENDPOINT`), ambos com `forcePathStyle`, `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-02`, `AMB-2`).
3. Implementar métodos de multipart e objetos no `StorageService`: `createMultipartUpload`, `presignUploadPart` (`publicPresignClient`, default `900s`), `completeMultipartUpload`, `abortMultipartUpload`, `headObject`, `putObject`, `getObjectStream` (com suporte a `Range`), `presignInternalGetObject` (`internalClient`, default `300s`) e `deleteObject`.
4. Criar `src/storage/storage.module.ts` exportando `StorageService` (registrando `storageConfig` conforme `phase-01-configuracao-base/TD-03`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageModule` | Unit: compilação DI com `ConfigModule` e `storageConfig` | `src/storage/storage.module.spec.ts` |
| `StorageService` | Integration: ciclo real contra MinIO (`createMultipartUpload`, `presignUploadPart`, PUT HTTP na URL assinada, `completeMultipartUpload`, `headObject`, `getObjectStream` com `Range`, `putObject`, `abortMultipartUpload`, `deleteObject`) | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `StorageService.createMultipartUpload` + `presignUploadPart` permitem enviar uma parte via HTTP `PUT` direto ao MinIO e receber `ETag`, sem erro `SignatureDoesNotMatch` nem rejeição de checksum.
- `StorageService.completeMultipartUpload` consolida o objeto e `headObject` retorna `ContentLength` e `ContentType` exatos.
- `StorageService.getObjectStream(key, 'bytes=0-9')` retorna stream contendo exatamente os 10 primeiros bytes e `contentRange` correspondente.
- `StorageService.abortMultipartUpload` cancela uploads em aberto e `deleteObject` remove o objeto criado.
- `StorageService.presignInternalGetObject` gera URL assinada apontando para o host interno `S3_ENDPOINT` (`minio:9000`).

---

### SI-03.4 — Exceções de Domínio de Vídeo, Constantes e Configuração do BullMQ

**Description:** Definir as constantes de domínio, helper de `jobId` compatível com BullMQ v5, exceções mapeadas para `### Error Catalog` e registrar `BullModule.forRootAsync` no `AppModule`.

**Technical actions:**

1. Criar `src/videos/videos.constants.ts` com `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `VIDEO_PROCESSING_JOB = 'process-video'`, `ALLOWED_VIDEO_MIME_TYPES`, `MAX_VIDEO_FILE_SIZE_BYTES = 10 * 1024 * 1024 * 1024`, `MIN_PART_SIZE_BYTES = 5 * 1024 * 1024`, `MAX_MULTIPART_PARTS = 10000`, `MAX_PRESIGN_BATCH_SIZE = 50`, `buildVideoStorageKey(videoId, ext)`, `buildThumbnailStorageKey(videoId)` e `buildProcessVideoJobId(videoId)` retornando `` `process-video-${videoId}` `` (hífen, sem `:`, per revisão de `phase-03-videos/TD-09`).
2. Criar `src/videos/videos.types.ts` com `VideoProcessingJobData` (`{ videoId, storageKey }`) e tipos auxiliares de metadados/range.
3. Criar `src/videos/exceptions/video.exceptions.ts` estendendo `DomainException` (`phase-02-auth/TD-07`) com todos os 11 códigos de `### Error Catalog` (`UNSUPPORTED_VIDEO_FORMAT`, `VIDEO_TOO_LARGE`, `UPLOAD_PARTS_INVALID`, `INVALID_RANGE`, `VIDEO_ACCESS_DENIED`, `VIDEO_NOT_FOUND`, `THUMBNAIL_NOT_FOUND`, `CHANNEL_NOT_FOUND`, `VIDEO_INVALID_STATUS`, `VIDEO_NOT_READY`, `STORAGE_ERROR`).
4. Registrar `storageConfig`, `queueConfig`, `videoConfig` e `BullModule.forRootAsync` (com `connection: { host, port, password, maxRetriesPerRequest: null }` via `queueConfig.KEY`) no `src/app.module.ts` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-10`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `videos.constants.ts` | Unit: `buildProcessVideoJobId` não contém `:`, cálculo de chaves S3 e limites | `src/videos/videos.constants.spec.ts` |
| `video.exceptions.ts` | Unit: status HTTP e `errorCode` de cada exceção de domínio | `src/videos/exceptions/video.exceptions.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `buildProcessVideoJobId(uuid)` retorna `process-video-<uuid>` sem caracteres `:`, compatível com BullMQ v5.
- Cada exceção em `video.exceptions.ts` herda de `DomainException` e produz exatamente o par `(errorCode, HTTP)` definido em `### Error Catalog`.
- `AppModule` carrega `storageConfig`, `queueConfig`, `videoConfig` e `BullModule.forRootAsync` sem registrar nenhum `@Processor` no processo da API.

---

### SI-03.5 — Serviço de Início de Upload Multipart e Assinatura de Partes

**Description:** Implementar os DTOs e os métodos `initiateUpload` (pré-cadastro em `DRAFT` + `CreateMultipartUpload` + `public_id` único com retry) e `presignParts` (assinatura em lote sob demanda com verificação de ownership e status).

**Technical actions:**

1. Criar `src/videos/dto/initiate-upload.dto.ts` e `src/videos/dto/presign-parts.dto.ts` com validações `class-validator` alinhadas a `#### Validation Rules — Videos` (per `phase-02-auth/TD-06`).
2. Criar `src/videos/video-upload.service.ts` injetando `Repository<Video>`, `ChannelsService`, `StorageService`, `@InjectQueue(VIDEO_PROCESSING_QUEUE)` e `storageConfig` / `videoConfig`.
3. Implementar `initiateUpload(userId, dto)`: resolver canal do usuário (lançando `ChannelNotFoundException`), validar allowlist MIME (`UNSUPPORTED_VIDEO_FORMAT`) e `fileSize <= 10GB` (`VIDEO_TOO_LARGE`), calcular `partSize` (garantindo `>= 5 MiB` e `totalParts <= 10000`), gerar `public_id` com retry limitado em colisão única (`23505`), iniciar multipart upload no S3/MinIO, persistir `Video` com `status = 'DRAFT'` e `upload_id` (abortando multipart no S3 caso o `save` no banco falhe).
4. Implementar `presignParts(userId, videoId, dto)`: verificar existência (`VIDEO_NOT_FOUND`), ownership via canal do usuário (`VIDEO_ACCESS_DENIED`), `status === 'DRAFT'` e presença de `upload_id` (`VIDEO_INVALID_STATUS`), validar `partNumbers` únicos dentro de `1..totalParts` (`UPLOAD_PARTS_INVALID`) e retornar URLs pré-assinadas via `StorageService.presignUploadPart`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadService` (init + presign) | Unit: branches de MIME/tamanho, cálculo de `partSize`/`totalParts`, retry em colisão de `public_id`, rollback `abortMultipartUpload` em erro de DB, ownership e status | `src/videos/video-upload.service.spec.ts` |
| `VideoUploadService` (init + presign) | Integration: persistência real em `videos` (`DRAFT`) + multipart real no MinIO | `src/videos/video-upload.service.integration-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4

**Acceptance criteria:**

- `initiateUpload` com arquivo válido (incluindo metadata de 10GB) cria registro `DRAFT` no PostgreSQL com `public_id` único de 11 caracteres e retorna `uploadId`, `storageKey`, `partSize >= 5242880` e `totalParts <= 10000`.
- `initiateUpload` rejeita `mimeType` fora da allowlist com `UNSUPPORTED_VIDEO_FORMAT` e `fileSize > 10737418240` com `VIDEO_TOO_LARGE` sem criar registro no banco nem multipart no S3.
- Se a persistência do registro falhar após `CreateMultipartUpload`, `abortMultipartUpload` é chamado para não deixar upload órfão no S3/MinIO.
- `presignParts` rejeita não-dono com `VIDEO_ACCESS_DENIED`, vídeo fora de `DRAFT` com `VIDEO_INVALID_STATUS` e `partNumber` maior que `totalParts` com `UPLOAD_PARTS_INVALID`.

---

### SI-03.6 — Conclusão de Upload, Abort e Enfileiramento Idempotente

**Description:** Completar o `VideoUploadService` com `completeUpload` (finalização no S3, verificação real via `HeadObject`, transição atômica `DRAFT → PROCESSING` e enfileiramento idempotente no BullMQ) e `abortUpload` (cancelamento no S3 e limpeza do `upload_id`).

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` com `UploadPartItemDto` (`partNumber`, `eTag`) e validação de array não vazio (≤ `10000` itens, per `#### Validation Rules — Videos`).
2. Implementar `completeUpload(userId, videoId, dto)` em `VideoUploadService`: validar existência, ownership e `status === 'DRAFT'`; verificar unicidade/faixa de `parts` e ordenar por `partNumber` crescente; chamar `StorageService.completeMultipartUpload`; confirmar objeto real via `HeadObject` e validar `contentLength <= 10GB` (`VIDEO_TOO_LARGE`, deletando objeto se exceder); atualizar `status = 'PROCESSING'`, `file_size`, `upload_id = null` de forma atômica (`WHERE id = :id AND status = 'DRAFT'`, lançando `VIDEO_INVALID_STATUS` se zero linhas afetadas).
3. Enfileirar job `process-video` na fila `video-processing` com `jobId: buildProcessVideoJobId(video.id)`, `attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: 100` e `removeOnFail: 500` (per `phase-03-videos/TD-09`, `AMB-3`).
4. Implementar `abortUpload(userId, videoId)`: validar existência, ownership e `status === 'DRAFT'`; chamar `StorageService.abortMultipartUpload` quando `upload_id` existir; remover o registro `DRAFT` do banco (ou limpar `upload_id` conforme fluxo de descarte) e retornar sem erro.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadService` (complete + abort) | Unit: ordenação de partes, rejeição de duplicadas, `HeadObject` > 10GB, corrida atômica `DRAFT → PROCESSING`, `jobId` sem `:` e `abortUpload` | `src/videos/video-upload.service.spec.ts` |
| `VideoUploadService` (complete + abort) | Integration: upload multipart real no MinIO + transição `PROCESSING` no Postgres + job real enfileirado no Redis/BullMQ (sem duplicidade em retry) | `src/videos/video-upload.service.integration-spec.ts` |

**Dependencies:** SI-03.5

**Acceptance criteria:**

- `completeUpload` consolida o objeto no MinIO/S3, atualiza `videos.status` de `DRAFT` para `PROCESSING`, limpa `upload_id` e publica exatamente 1 job no BullMQ com `jobId = process-video-<videoId>`.
- Chamada duplicada de `completeUpload` após o vídeo sair de `DRAFT` retorna `VIDEO_INVALID_STATUS` (409) e não enfileira segundo job.
- Se `HeadObject` reportar tamanho superior a 10GB, o objeto é removido do S3/MinIO e o erro `VIDEO_TOO_LARGE` é lançado.
- `abortUpload` aborta o multipart upload no S3/MinIO e remove o registro `DRAFT`; chamadas por não-dono retornam `VIDEO_ACCESS_DENIED`.

---

### SI-03.7 — Endpoints HTTP de Upload e Wiring do VideosModule

**Description:** Expor os 4 endpoints REST de upload no `VideosController` (com DTOs de resposta e decoradores explícitos do `@nestjs/swagger`), registrar o `VideosModule` no `AppModule` e validar o fluxo completo via E2E contra Postgres, MinIO e Redis reais.

**Technical actions:**

1. Criar `src/videos/dto/video-upload-response.dto.ts` com DTOs de resposta para init (`201`), presign (`200`) e complete (`202`).
2. Criar `src/videos/videos.controller.ts` com `@Controller('videos')`, `@ApiTags('videos')`, `@ApiBearerAuth('access-token')` e decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiParam`) per `openapi-docs-nestjs/TD-01`: `POST /videos/uploads` (`201`), `POST /videos/:id/uploads/parts` (`200`), `POST /videos/:id/complete` (`202`) e `DELETE /videos/:id/uploads` (`204`).
3. Criar `src/videos/videos.module.ts` importando `TypeOrmModule.forFeature([Video])`, `ChannelsModule`, `StorageModule` e `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })` (sem registrar processor — per `phase-03-videos/TD-04`).
4. Registrar `VideosModule` em `src/app.module.ts`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosModule` | Unit: compilação DI (com `ConfigModule`, `TypeOrmModule`, `BullModule`, `StorageModule`, `ChannelsModule`) | `src/videos/videos.module.spec.ts` |
| Endpoints de upload (`POST /videos/uploads`, `/parts`, `/complete`, `DELETE /uploads`) | E2E: fluxo completo HTTP + PUT direto na URL pré-assinada do MinIO + job no Redis + `ValidationPipe` + 401/403/400/409 | `test/videos-upload.e2e-spec.ts` |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- `POST /videos/uploads` autenticado retorna `201` com `{ id, publicId, title, status: 'DRAFT', uploadId, storageKey, partSize, totalParts, createdAt }`; sem JWT retorna `401`.
- `POST /videos/:id/uploads/parts` retorna `200` com URLs pré-assinadas que aceitam `PUT` direto no MinIO retornando `ETag`.
- `POST /videos/:id/complete` com `{ parts }` válidos retorna `202` com `status: 'PROCESSING'` e `fileSize` confirmado; payload inválido retorna `400`.
- `DELETE /videos/:id/uploads` pelo dono retorna `204`; por outro usuário retorna `403`.
- Nenhum endpoint de upload recebe bytes do arquivo de vídeo pelo body da API NestJS.

---

### SI-03.8 — Serviço de Processamento de Mídia com FFmpeg/FFprobe

**Description:** Implementar o `MediaProcessorService` que executa `ffprobe` e `ffmpeg` diretamente via `child_process.execFile` lendo da URL pré-assinada interna do S3/MinIO (sem download completo do vídeo para disco e sem `fluent-ffmpeg`), extraindo metadados técnicos e gerando thumbnail JPEG.

**Technical actions:**

1. Criar `src/worker/media-processor.service.ts` (evitando `fluent-ffmpeg`, arquivado em maio/2025 — per `phase-03-videos/TD-05`).
2. Implementar `probeVideo(inputUrl: string): Promise<VideoProbeResult>` executando `ffprobe -v error -print_format json -show_format -show_streams <inputUrl>` via `execFile` com timeout configurável, extraindo `durationSeconds`, `width`, `height`, `codec`, `bitrate` e `metadata` JSON.
3. Implementar `generateThumbnail(inputUrl: string, durationSeconds: number): Promise<Buffer>` calculando `offset = Math.min(5, Math.max(0, durationSeconds * 0.1))` (fallback `0s` para vídeos curtos ou duração desconhecida, per `AMB-3`), executando `ffmpeg -y -ss <offset> -i <inputUrl> -frames:v 1 -q:v 2 <tmpPath>`, lendo o buffer JPEG e removendo o arquivo temporário no bloco `finally`.
4. Mapear erros de execução, timeout ou ausência de stream de vídeo para mensagens claras propagáveis ao processor BullMQ.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaProcessorService` | Unit: cálculo do offset (`min(5s, duration * 0.1)` e fallback `0s`), parsing do JSON do `ffprobe`, erro/timeout e limpeza de temp file | `src/worker/media-processor.service.spec.ts` |
| `MediaProcessorService` | Integration (no `video-worker` com FFmpeg real): probe + geração de thumbnail JPEG a partir de vídeo curto sintetizado servido via presigned URL do MinIO | `src/worker/media-processor.service.integration-spec.ts` |

**Dependencies:** SI-03.1, SI-03.3

**Acceptance criteria:**

- `probeVideo` sobre URL pré-assinada interna de um MP4 real retorna `durationSeconds > 0`, `width`, `height`, `codec` e objeto `metadata` válido sem baixar o vídeo completo para disco.
- `generateThumbnail` gera buffer JPEG válido (`FF D8` header) no offset `min(5s, duration * 0.1)` e faz fallback para `0s` em vídeos sem duração válida ou menores que 1s.
- Nenhum arquivo temporário `.jpg` permanece em `/tmp` após execução bem-sucedida ou com erro.
- Chamadas aos binários usam `execFile` com array de argumentos (zero shell interpolation).

---

### SI-03.9 — Container Standalone do Video Worker e Processor BullMQ

**Description:** Criar o entrypoint standalone `src/worker.ts`, o `WorkerModule` e o `VideoProcessingProcessor` (BullMQ `WorkerHost`) para consumir jobs da fila `video-processing` em container isolado (`video-worker`), atualizar metadados/thumbnail no S3 e PostgreSQL e tratar falhas após retries.

**Technical actions:**

1. Criar `src/worker/video-processing.processor.ts` com `@Processor(VIDEO_PROCESSING_QUEUE)` estendendo `WorkerHost`: gerar presigned GET URL interna (`StorageService.presignInternalGetObject`), executar `MediaProcessorService.probeVideo` + `generateThumbnail`, salvar JPEG via `StorageService.putObject` em `thumbnails/<videoId>/thumb.jpg` e atualizar o registro `Video` para `status = 'READY'` com metadados e `thumbnail_key` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`, `phase-03-videos/TD-06`).
2. Implementar `@OnWorkerEvent('failed')` gravando `status = 'FAILED'` e `processing_error = err.message` **somente** quando `job.attemptsMade >= (job.opts.attempts ?? 1)` (evitando falha prematura em retries intermediários, per `AMB-3`).
3. Criar `src/worker/worker.module.ts` carregando `ConfigModule` (`databaseConfig`, `storageConfig`, `queueConfig`, `videoConfig`, `envValidationSchema`), `TypeOrmModule.forRootAsync`, `TypeOrmModule.forFeature([Video])`, `BullModule.forRootAsync`, `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })`, `StorageModule`, `MediaProcessorService` e `VideoProcessingProcessor` (sem módulos HTTP).
4. Criar `src/worker.ts` usando `NestFactory.createApplicationContext(WorkerModule)` com `enableShutdownHooks()`.
5. Adicionar scripts `start:worker:dev` e `start:worker:prod` no `package.json` e confirmar comando do serviço `video-worker` no `compose.yaml`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilação DI sem controllers/HTTP | `src/worker/worker.module.spec.ts` |
| `VideoProcessingProcessor` | Unit: fluxo feliz (`READY` + metadados + `thumbnail_key`), não marca `FAILED` em tentativa 1/3, marca `FAILED` + `processing_error` na tentativa 3/3 | `src/worker/video-processing.processor.spec.ts` |
| Pipeline assíncrono completo (Redis → Worker → MinIO + FFmpeg → Postgres) | Integration: publica job real com vídeo válido (aguarda `READY` + thumbnail no MinIO) e vídeo corrompido (aguarda `FAILED` + `processing_error`) | `src/worker/video-processing.processor.integration-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4, SI-03.8

**Acceptance criteria:**

- Ao receber um job de vídeo válido no Redis, o container `video-worker` extrai duração/metadados, salva a thumbnail em `thumbnails/<videoId>/thumb.jpg` no MinIO e atualiza `videos.status` para `READY` no PostgreSQL.
- Quando uma tentativa intermediária falha (`attemptsMade < 3`), o vídeo permanece `PROCESSING` para retry automático do BullMQ.
- Quando as 3 tentativas falham (ex.: arquivo corrompido), o vídeo passa para `status = 'FAILED'` com `processing_error` preenchido.
- `WorkerModule` sobe com `createApplicationContext` sem abrir porta HTTP.

---

### SI-03.10 — Leitura de Metadados, Streaming HTTP Range (206), Download e Thumbnail

**Description:** Implementar o `VideosService` (consulta por `publicId`, política de autorização `AMB-1`, streaming HTTP Range `206 Partial Content` sem buffering, download com `Content-Disposition: attachment` e thumbnail JPEG) e os 4 endpoints `GET` correspondentes no `VideosController`.

**Technical actions:**

1. Criar `src/videos/dto/video-response.dto.ts` espelhando o payload de `GET /videos/:publicId` (incluindo `thumbnailUrl`, `streamUrl`, `downloadUrl`).
2. Criar `src/videos/videos.service.ts` implementando `findByPublicIdOrFail`, `assertReadAccess(video, userId)` (`READY` público; não-`READY` exige dono — `VIDEO_ACCESS_DENIED`), `getVideoDetails`, `getVideoStream` (parse seguro do header `Range: bytes=start-end` → `206` ou `416 INVALID_RANGE`; sem `Range` → `200`, via `StorageService.getObjectStream`), `getVideoDownload` (`Content-Disposition: attachment; filename="<safe-filename>"`) e `getThumbnailStream` (`image/jpeg`, `404 THUMBNAIL_NOT_FOUND` se ausente) (per `phase-03-videos/TD-07`, `phase-03-videos/TD-08`, `AMB-1`).
3. Criar helper leve de extração opcional de JWT (ou reusar `JwtService` via `VideosController`/guard opcional) nas rotas `@Public()` de leitura para que o dono consiga ler/baixar vídeos não-`READY` enquanto anônimos recebem `403` sem bloquear vídeos `READY`.
4. Adicionar `GET /videos/:publicId`, `GET /videos/:publicId/stream`, `GET /videos/:publicId/download` e `GET /videos/:publicId/thumbnail` em `VideosController` com decoradores `@Public()` e `@nestjs/swagger`, fazendo pipe direto do `Readable` S3 para a `Response` Express (com tratamento de erro/fechamento de stream para evitar leaks).
5. Registrar `VideosService` em `VideosModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: regra `AMB-1` (`READY` público vs não-`READY` dono/não-dono/anônimo), parse de header `Range` (válido, aberto `bytes=0-`, sufixo, fora de faixa → `416`), sanitização de filename | `src/videos/videos.service.spec.ts` |
| Endpoints `GET /videos/:publicId`, `/stream`, `/download`, `/thumbnail` | E2E: `200` anônimo em `READY`, `403` anônimo/não-dono em `DRAFT`/`PROCESSING`/`FAILED`, `200` dono em `DRAFT`, `206 Partial Content` com bytes exatos + `Content-Range`, `416` em `Range` inválido, `Content-Disposition: attachment` no download e `image/jpeg` na thumbnail | `test/videos-delivery.e2e-spec.ts` |

**Dependencies:** SI-03.7, SI-03.9

**Acceptance criteria:**

- `GET /videos/:publicId` retorna `200` anonimamente para vídeo `READY` (com metadados extraídos, `thumbnailUrl`, `streamUrl`, `downloadUrl`), `200` para o dono em qualquer status e `403` para anônimo/não-dono em `DRAFT`/`PROCESSING`/`FAILED`.
- `GET /videos/:publicId/stream` com `Range: bytes=0-1023` retorna `206 Partial Content`, `Accept-Ranges: bytes`, `Content-Range: bytes 0-1023/<total>`, `Content-Length: 1024` e exatamente 1024 bytes do vídeo.
- `GET /videos/:publicId/stream` com `Range` fora dos limites retorna `416` com `INVALID_RANGE`.
- `GET /videos/:publicId/download` retorna `200` com `Content-Disposition: attachment; filename="..."` e stream binário íntegro.
- `GET /videos/:publicId/thumbnail` retorna `200` com `Content-Type: image/jpeg` e bytes JPEG válidos; vídeo sem thumbnail retorna `404` com `THUMBNAIL_NOT_FOUND`.

---

### SI-03.11 — Exportação OpenAPI, Atualização de Documentação de IA e Verificação de DoD

**Description:** Atualizar o artefato estático `openapi.json`, documentar o estado real da Fase 03 (módulo de vídeos, endpoints, fila/worker e storage) no `CLAUDE.md` e `GEMINI.md` e confirmar toda a Definition of Done dentro do Docker.

**Technical actions:**

1. Executar `docker compose exec nestjs-api npm run openapi:export` para regenerar `nestjs-project/openapi.json` com todos os 8 endpoints, DTOs e envelopes de erro da Fase 03 (per `openapi-docs-nestjs/TD-02`).
2. Atualizar `CLAUDE.md` e `GEMINI.md` (raiz e `nestjs-project/`) refletindo fielmente os serviços reais (`minio`, `minio-init`, `redis`, `video-worker`), variáveis de ambiente, módulo `videos/`, `storage/`, `worker/`, os 8 endpoints e os novos scripts npm (sem citar arquivos ou comportamentos inexistentes).
3. Executar a suíte completa de testes unitários, integração e E2E (`nestjs-api` e `video-worker`), `npx tsc --noEmit`, `npm run lint` e `npm run build` dentro dos containers Docker.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `openapi-export` | E2E/Integration existente validando geração limpa do `openapi.json` | `test/swagger.e2e-spec.ts` |

**Dependencies:** SI-03.10

**Acceptance criteria:**

- `nestjs-project/openapi.json` contém os 8 endpoints de `/videos/*` com schemas de request/response/erro atualizados e `test/swagger.e2e-spec.ts` passa.
- `CLAUDE.md` e `GEMINI.md` (raiz e `nestjs-project/`) refletem exatamente os arquivos, serviços Compose e endpoints implementados na Fase 03.
- `npm test -- --runInBand`, `npm run test:e2e`, `npx tsc --noEmit`, `npm run lint` e `npm run build` finalizam todos com código `0` dentro do Docker.

---

## Technical Specifications

### Data Model

#### Video

Tabela `videos` (`@Entity('videos')`).

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated (`uuid_generate_v4()`) |
| channel_id | uuid | FK → `channels(id)` `ON DELETE CASCADE`, not null |
| public_id | varchar(16) | unique, not null — identificador URL-safe de 11 caracteres (`crypto`), per `phase-03-videos/TD-07` |
| title | varchar(200) | not null |
| original_filename | varchar(255) | not null |
| mime_type | varchar(100) | not null |
| file_size | bigint | not null |
| status | enum(`'DRAFT'`,`'PROCESSING'`,`'READY'`,`'FAILED'`) | not null, default `'DRAFT'` — tipo Postgres `video_status_enum`, per `phase-03-videos/TD-06` |
| storage_key | varchar(500) | not null — formato `videos/<videoId>/original.<ext>`, per `phase-03-videos/TD-02` |
| thumbnail_key | varchar(500) | nullable — formato `thumbnails/<videoId>/thumb.jpg`, per `phase-03-videos/TD-02` |
| upload_id | varchar(255) | nullable — `UploadId` do multipart upload S3 enquanto em andamento |
| duration_seconds | double precision | nullable |
| width | integer | nullable |
| height | integer | nullable |
| codec | varchar(50) | nullable |
| bitrate | bigint | nullable |
| metadata | jsonb | nullable — payload técnico extraído pelo `ffprobe` |
| processing_error | text | nullable — mensagem de erro quando `status = 'FAILED'` após esgotar retries |
| created_at | timestamptz | not null, default `now()` |
| updated_at | timestamptz | not null, default `now()` |

**Relations:**
- `Video` pertence a `Channel` (`ManyToOne`, `channel_id` → `channels.id`, `ON DELETE CASCADE`)
- `Channel` possui muitos `Video` (`OneToMany`)

**Indexes:**
- Unique `UQ_videos_public_id` em `public_id`
- Index `IDX_videos_channel_id` em `channel_id`
- Index `IDX_videos_status` em `status`

### API Contracts

_Backend tier — todos os endpoints seguem o envelope de erro `{ statusCode, error, message }` (`phase-02-auth/TD-07`) e são documentados com decoradores explícitos do `@nestjs/swagger` (`openapi-docs-nestjs/TD-01`)._

#### POST /videos/uploads (SI-03.7)

**Request headers:**
- Authorization: Bearer `<access_token>`
- Content-Type: application/json

**Request body:**
- title: string, optional — max 200 caracteres (default: nome do arquivo sem extensão)
- originalFilename: string, required — min 1, max 255 caracteres
- mimeType: string, required — um dos MIME types permitidos (`video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`)
- fileSize: number, required — inteiro positivo, entre `1` e `10737418240` bytes (10GB)

**Response 201:**
- id: string (uuid)
- publicId: string (11 caracteres URL-safe)
- title: string
- status: `'DRAFT'`
- uploadId: string
- storageKey: string (`videos/<videoId>/original.<ext>`)
- partSize: number (bytes — mínimo `5242880` / 5 MiB)
- totalParts: number (calculado como `Math.ceil(fileSize / partSize)`, ≤ `10000`)
- createdAt: string (ISO-8601)

**Error responses:**
- 400 UNSUPPORTED_VIDEO_FORMAT: quando `mimeType` não está na allowlist
- 400 VIDEO_TOO_LARGE: quando `fileSize` excede `10737418240` bytes (10GB)
- 400 validation error: quando o payload falha na validação do `ValidationPipe`
- 401 Unauthorized: quando ausente ou inválido JWT
- 404 CHANNEL_NOT_FOUND: quando o usuário autenticado não possui canal vinculado
- 502 STORAGE_ERROR: quando o S3/MinIO falha ao iniciar o multipart upload

---

#### POST /videos/:id/uploads/parts (SI-03.7)

**Request headers:**
- Authorization: Bearer `<access_token>`
- Content-Type: application/json

**Request body:**
- partNumbers: number[], required — array com 1 a 50 inteiros únicos no intervalo `1..10000`

**Response 200:**
- videoId: string (uuid)
- uploadId: string
- expiresIn: number (segundos — default `900`)
- parts: `{ partNumber: number, url: string }[]`

**Error responses:**
- 400 UPLOAD_PARTS_INVALID: quando `partNumbers` excede `totalParts` ou é inválido
- 400 validation error: quando o payload falha na validação
- 401 Unauthorized: quando ausente ou inválido JWT
- 403 VIDEO_ACCESS_DENIED: quando o usuário não é dono do canal do vídeo
- 404 VIDEO_NOT_FOUND: quando o vídeo não existe
- 409 VIDEO_INVALID_STATUS: quando `status !== 'DRAFT'` ou `upload_id` está ausente
- 502 STORAGE_ERROR: quando falha ao assinar URLs no S3/MinIO

---

#### POST /videos/:id/complete (SI-03.7)

**Request headers:**
- Authorization: Bearer `<access_token>`
- Content-Type: application/json

**Request body:**
- parts: `{ partNumber: number, eTag: string }[]`, required — lista não vazia com `partNumber` inteiro em `1..10000` e `eTag` não vazio

**Response 202:**
- id: string (uuid)
- publicId: string
- status: `'PROCESSING'`
- fileSize: number (bytes confirmados via `HeadObject`)

**Error responses:**
- 400 UPLOAD_PARTS_INVALID: quando partes estão ausentes, duplicadas ou rejeitadas pelo S3/MinIO
- 400 VIDEO_TOO_LARGE: quando o tamanho real confirmado via `HeadObject` excede 10GB
- 400 validation error: quando o payload falha na validação
- 401 Unauthorized: quando ausente ou inválido JWT
- 403 VIDEO_ACCESS_DENIED: quando o usuário não é dono do canal do vídeo
- 404 VIDEO_NOT_FOUND: quando o vídeo não existe
- 409 VIDEO_INVALID_STATUS: quando `status !== 'DRAFT'` (idempotente ou transição inválida)
- 502 STORAGE_ERROR: quando `CompleteMultipartUpload` ou `HeadObject` falha

---

#### DELETE /videos/:id/uploads (SI-03.7)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 204:** No content.

**Error responses:**
- 401 Unauthorized: quando ausente ou inválido JWT
- 403 VIDEO_ACCESS_DENIED: quando o usuário não é dono do canal do vídeo
- 404 VIDEO_NOT_FOUND: quando o vídeo não existe
- 409 VIDEO_INVALID_STATUS: quando `status !== 'DRAFT'`
- 502 STORAGE_ERROR: quando falha ao abortar o multipart upload no S3/MinIO

---

#### GET /videos/:publicId (SI-03.10)

**Request headers:**
- Authorization: Bearer `<access_token>` (opcional — obrigatório apenas para vídeos não-`READY`)

**Response 200:**
- id: string (uuid)
- publicId: string
- channelId: string (uuid)
- title: string
- originalFilename: string
- mimeType: string
- fileSize: number
- status: `'DRAFT' | 'PROCESSING' | 'READY' | 'FAILED'`
- durationSeconds: number | null
- width: number | null
- height: number | null
- codec: string | null
- bitrate: number | null
- metadata: object | null
- processingError: string | null
- thumbnailUrl: string | null (`/videos/:publicId/thumbnail` quando disponível)
- streamUrl: string (`/videos/:publicId/stream`)
- downloadUrl: string (`/videos/:publicId/download`)
- createdAt: string (ISO-8601)
- updatedAt: string (ISO-8601)

**Error responses:**
- 403 VIDEO_ACCESS_DENIED: quando `status !== 'READY'` e o solicitante não é dono do canal
- 404 VIDEO_NOT_FOUND: quando `publicId` não existe

---

#### GET /videos/:publicId/stream (SI-03.10)

**Request headers:**
- Authorization: Bearer `<access_token>` (opcional — obrigatório apenas para vídeos não-`READY`)
- Range: `bytes=<start>-<end>` (opcional)

**Response 206 (com `Range` válido) / 200 (sem `Range`):**
- Headers: `Accept-Ranges: bytes`, `Content-Type: <mimeType>`, `Content-Length`, `Content-Range` (apenas em `206`)
- Body: stream binário vindo diretamente do `GetObjectCommand` do S3/MinIO (sem buffering em RAM)

**Error responses:**
- 403 VIDEO_ACCESS_DENIED: quando `status !== 'READY'` e o solicitante não é dono do canal
- 404 VIDEO_NOT_FOUND: quando `publicId` não existe
- 409 VIDEO_NOT_READY: quando `status !== 'READY'` (mesmo para o dono, se o objeto final não estiver pronto)
- 416 INVALID_RANGE: quando o header `Range` é malformado ou está fora dos limites do arquivo
- 502 STORAGE_ERROR: quando a leitura do stream no S3/MinIO falha

---

#### GET /videos/:publicId/download (SI-03.10)

**Request headers:**
- Authorization: Bearer `<access_token>` (opcional — obrigatório apenas para vídeos não-`READY`)

**Response 200:**
- Headers: `Content-Type: <mimeType>`, `Content-Length`, `Content-Disposition: attachment; filename="<safe-filename>"`
- Body: stream binário vindo diretamente do `GetObjectCommand` do S3/MinIO

**Error responses:**
- 403 VIDEO_ACCESS_DENIED: quando `status !== 'READY'` e o solicitante não é dono do canal
- 404 VIDEO_NOT_FOUND: quando `publicId` não existe
- 409 VIDEO_NOT_READY: quando `status !== 'READY'`
- 502 STORAGE_ERROR: quando a leitura do objeto no S3/MinIO falha

---

#### GET /videos/:publicId/thumbnail (SI-03.10)

**Request headers:**
- Authorization: Bearer `<access_token>` (opcional — obrigatório apenas para vídeos não-`READY`)

**Response 200:**
- Headers: `Content-Type: image/jpeg`, `Content-Length`
- Body: stream binário da thumbnail JPEG vinda do S3/MinIO

**Error responses:**
- 403 VIDEO_ACCESS_DENIED: quando `status !== 'READY'` e o solicitante não é dono do canal
- 404 VIDEO_NOT_FOUND: quando `publicId` não existe
- 404 THUMBNAIL_NOT_FOUND: quando `thumbnail_key` é nulo ou não existe no S3/MinIO
- 502 STORAGE_ERROR: quando a leitura da thumbnail no S3/MinIO falha

---

#### Validation Rules — Videos

- `mimeType`: allowlist `['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska']`
- `fileSize`: inteiro, `1 <= fileSize <= 10737418240` (10GB = `10 * 1024 * 1024 * 1024` bytes)
- `partNumbers`: array não vazio, máx 50 itens por chamada, inteiros únicos entre `1` e `10000`
- `parts`: array não vazio, máx `10000` itens, cada item com `partNumber` inteiro em `1..10000` e `eTag` string não vazia
- `title`: string opcional, máx 200 caracteres
- `originalFilename`: string obrigatória, min 1, máx 255 caracteres

### Authorization Matrix

Regra decidida em `AMB-1`: vídeos `READY` são públicos (`@Public()` com decodificação opcional do JWT quando presente) para leitura, streaming, download e thumbnail; vídeos `DRAFT`, `PROCESSING` e `FAILED` permanecem restritos ao dono do canal. Operações de upload são sempre autenticadas e restritas ao dono do canal.

| Endpoint | Anonymous | Authenticated (Non-owner) | Owner |
|----------|-----------|---------------------------|-------|
| `POST /videos/uploads` | ✗ (401) | ✓ (cria no próprio canal) | ✓ |
| `POST /videos/:id/uploads/parts` | ✗ (401) | ✗ (403) | ✓ |
| `POST /videos/:id/complete` | ✗ (401) | ✗ (403) | ✓ |
| `DELETE /videos/:id/uploads` | ✗ (401) | ✗ (403) | ✓ |
| `GET /videos/:publicId` | ✓ se `READY` / ✗ (403) caso contrário | ✓ se `READY` / ✗ (403) caso contrário | ✓ (qualquer status) |
| `GET /videos/:publicId/stream` | ✓ se `READY` / ✗ (403) caso contrário | ✓ se `READY` / ✗ (403) caso contrário | ✓ (409 se não `READY`) |
| `GET /videos/:publicId/download` | ✓ se `READY` / ✗ (403) caso contrário | ✓ se `READY` / ✗ (403) caso contrário | ✓ (409 se não `READY`) |
| `GET /videos/:publicId/thumbnail` | ✓ se `READY` / ✗ (403) caso contrário | ✓ se `READY` / ✗ (403) caso contrário | ✓ (404 se sem thumbnail) |

### Error Catalog

Reutiliza o envelope de erro `{ statusCode, error, message }` definido em `phase-02-auth/TD-07` via `DomainException` e `DomainExceptionFilter`.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| `UNSUPPORTED_VIDEO_FORMAT` | 400 | `mimeType` fora da allowlist (`video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`) |
| `VIDEO_TOO_LARGE` | 400 | `fileSize` (init ou `HeadObject`) excede `10737418240` bytes (10GB) |
| `UPLOAD_PARTS_INVALID` | 400 | `partNumbers` ou `parts` inválidos, fora de faixa, duplicados ou rejeitados pelo S3/MinIO |
| `INVALID_RANGE` | 416 | Header `Range` malformado ou fora dos limites do arquivo em `/stream` |
| `VIDEO_ACCESS_DENIED` | 403 | Acesso a vídeo não-`READY` ou mutação de upload por usuário que não é dono do canal |
| `VIDEO_NOT_FOUND` | 404 | Vídeo não encontrado por `id` ou `publicId` |
| `THUMBNAIL_NOT_FOUND` | 404 | Vídeo sem `thumbnail_key` ou objeto de thumbnail ausente no S3/MinIO |
| `CHANNEL_NOT_FOUND` | 404 | Canal não encontrado para o usuário autenticado ao iniciar upload |
| `VIDEO_INVALID_STATUS` | 409 | Operação de presign/complete/abort em vídeo fora do status `DRAFT` |
| `VIDEO_NOT_READY` | 409 | Tentativa de streaming ou download enquanto vídeo não está com status `READY` |
| `STORAGE_ERROR` | 502 | Erro de comunicação ou resposta inesperada do S3/MinIO |

### Events/Messages

#### `video-processing` / `process-video`

**Payload:**

```json
{
  "videoId": "uuid",
  "storageKey": "videos/<videoId>/original.<ext>"
}
```

**Producer:** `VideoUploadService` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-09`)
**Consumer:** `VideoProcessingProcessor` em container `video-worker` dedicado (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`)
**Trigger:** Disparo explícito por `POST /videos/:id/complete` após `CompleteMultipartUpload`, validação via `HeadObject` e transição atômica `DRAFT → PROCESSING` no PostgreSQL (per `phase-03-videos/TD-09`).
**Delivery semantics:** `at-least-once` com idempotência por `jobId` determinístico **`process-video-${videoId}`** (hífen, sem `:`, pois o BullMQ v5 rejeita dois-pontos em IDs customizados — revisão de `phase-03-videos/TD-09`). Retry configurado com `attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: 100`, `removeOnFail: 500`. Somente quando `job.attemptsMade >= (job.opts.attempts ?? 1)` o worker grava `status = 'FAILED'` e `processing_error` no banco (per `AMB-3`).

---

## Dependency Map

```text
SI-03.1 (root: deps, config namespaces, env validation, Dockerfile.worker, compose.yaml)
├── SI-03.2 — depends on SI-03.1 (Video entity, VideoStatus, public_id, CreateVideos migration)
├── SI-03.3 — depends on SI-03.1 (StorageModule, dual S3Client, presigner)
│   └── SI-03.8 — depends on SI-03.1, SI-03.3 (MediaProcessorService: ffprobe/ffmpeg CLI)
└── SI-03.4 — depends on SI-03.1 (constants, BullMQ jobId helper, domain exceptions, BullModule.forRootAsync)
    ├── SI-03.5 — depends on SI-03.2, SI-03.3, SI-03.4 (initiateUpload + presignParts)
    │   └── SI-03.6 — depends on SI-03.5 (completeUpload + abortUpload + idempotent enqueue)
    │       └── SI-03.7 — depends on SI-03.6 (upload HTTP endpoints + VideosModule wiring)
    └── SI-03.9 — depends on SI-03.2, SI-03.3, SI-03.4, SI-03.8 (VideoProcessingProcessor + WorkerModule + src/worker.ts)
        └── SI-03.10 — depends on SI-03.7, SI-03.9 (GET metadata, stream 206, download, thumbnail)
            └── SI-03.11 — depends on SI-03.10 (openapi:export, CLAUDE.md/GEMINI.md update, full DoD)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: Dependências, Namespaces de Configuração e Docker Compose
- [ ] SI-03.2 — Entidade Video, Enum de Status, Public ID e Migration
- [ ] SI-03.3 — Módulo de Object Storage (S3/MinIO Client e Presigner)
- [ ] SI-03.4 — Exceções de Domínio de Vídeo, Constantes e Configuração do BullMQ
- [ ] SI-03.5 — Serviço de Início de Upload Multipart e Assinatura de Partes
- [ ] SI-03.6 — Conclusão de Upload, Abort e Enfileiramento Idempotente
- [ ] SI-03.7 — Endpoints HTTP de Upload e Wiring do VideosModule
- [ ] SI-03.8 — Serviço de Processamento de Mídia com FFmpeg/FFprobe
- [ ] SI-03.9 — Container Standalone do Video Worker e Processor BullMQ
- [ ] SI-03.10 — Leitura de Metadados, Streaming HTTP Range (206), Download e Thumbnail
- [ ] SI-03.11 — Exportação OpenAPI, Atualização de Documentação de IA e Verificação de DoD

**Full test suites:**

- [ ] Backend unit & integration tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] Worker FFmpeg integration tests pass (`cd nestjs-project && docker compose exec video-worker npx jest --runInBand --testRegex="worker/.*\\.integration-spec\\.ts$"`)
- [ ] Backend E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] TypeScript compilation passes (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Production build passes (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
