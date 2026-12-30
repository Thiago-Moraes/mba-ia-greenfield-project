import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';
import {
  buildThumbnailStorageKey,
  VIDEO_PROCESSING_QUEUE,
} from '../src/videos/videos.constants';

describe('Videos Delivery (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storageService: StorageService;
  let videoRepo: Repository<Video>;
  let queue: Queue;
  let throttlerStorage: ThrottlerStorageService;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    storageService = moduleFixture.get(StorageService);
    videoRepo = dataSource.getRepository(Video);
    queue = moduleFixture.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    for (const key of createdKeys) {
      await storageService.deleteObject(key).catch(() => undefined);
    }
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  async function registerAndLogin(email: string): Promise<string> {
    const mailServiceInstance = app.get(MailService);
    let capturedToken = '';
    jest
      .spyOn(mailServiceInstance, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        capturedToken = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: 'password123' })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: capturedToken })
      .expect(204);
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'password123' })
      .expect(200);
    return (loginRes.body as { access_token: string }).access_token;
  }

  async function seedReadyVideo(
    ownerToken: string,
    payload: Buffer,
    thumbPayload = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  ): Promise<{ videoId: string; publicId: string; storageKey: string }> {
    const initRes = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Delivery Test',
        originalFilename: 'delivery test.mp4',
        mimeType: 'video/mp4',
        fileSize: payload.length,
      })
      .expect(201);

    const {
      id: videoId,
      publicId,
      storageKey,
    } = initRes.body as {
      id: string;
      publicId: string;
      storageKey: string;
    };
    const thumbKey = buildThumbnailStorageKey(videoId);
    createdKeys.push(storageKey, thumbKey);

    await storageService.putObject(storageKey, payload, 'video/mp4');
    await storageService.putObject(thumbKey, thumbPayload, 'image/jpeg');

    await videoRepo.update(
      { id: videoId },
      {
        status: VideoStatus.READY,
        thumbnail_key: thumbKey,
        upload_id: null,
        duration_seconds: 15.2,
        width: 1280,
        height: 720,
        codec: 'h264',
        bitrate: 1500000,
        metadata: { formatName: 'mp4' },
      },
    );

    return { videoId, publicId, storageKey };
  }

  it('enforces AMB-1: DRAFT video is 403 for anonymous/non-owner, 200 for owner (409 on stream)', async () => {
    const ownerToken = await registerAndLogin('draft-owner@example.com');
    const otherToken = await registerAndLogin('draft-other@example.com');

    const initRes = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        originalFilename: 'draft.mp4',
        mimeType: 'video/mp4',
        fileSize: 1024,
      })
      .expect(201);

    const { publicId } = initRes.body as { publicId: string };

    await request(app.getHttpServer()).get(`/videos/${publicId}`).expect(403);

    await request(app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(403);

    const ownerRes = await request(app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect((ownerRes.body as { status: string }).status).toBe('DRAFT');

    const streamRes = await request(app.getHttpServer())
      .get(`/videos/${publicId}/stream`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(409);
    expect((streamRes.body as { error: string }).error).toBe('VIDEO_NOT_READY');
  });

  it('serves READY video metadata, HTTP Range 206 streaming, 416 invalid range, download attachment, and JPEG thumbnail', async () => {
    const ownerToken = await registerAndLogin('ready-owner@example.com');
    const payload = Buffer.from(
      Array.from({ length: 2048 }, (_, i) => i % 256),
    );
    const { publicId } = await seedReadyVideo(ownerToken, payload);

    // 1. Metadata publicly accessible
    const metaRes = await request(app.getHttpServer())
      .get(`/videos/${publicId}`)
      .expect(200);
    const metaBody = metaRes.body as {
      status: string;
      publicId: string;
      durationSeconds: number;
      thumbnailUrl: string;
      streamUrl: string;
      downloadUrl: string;
    };
    expect(metaBody.status).toBe('READY');
    expect(metaBody.publicId).toBe(publicId);
    expect(metaBody.durationSeconds).toBe(15.2);
    expect(metaBody.thumbnailUrl).toBe(`/videos/${publicId}/thumbnail`);
    expect(metaBody.streamUrl).toBe(`/videos/${publicId}/stream`);
    expect(metaBody.downloadUrl).toBe(`/videos/${publicId}/download`);

    // 2. Partial streaming (206 Partial Content)
    const rangeRes = await request(app.getHttpServer())
      .get(`/videos/${publicId}/stream`)
      .set('Range', 'bytes=0-1023')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(206);

    expect(rangeRes.headers['accept-ranges']).toBe('bytes');
    expect(rangeRes.headers['content-range']).toBe('bytes 0-1023/2048');
    expect(rangeRes.headers['content-length']).toBe('1024');
    expect(rangeRes.headers['content-type']).toBe('video/mp4');
    expect((rangeRes.body as Buffer).equals(payload.subarray(0, 1024))).toBe(
      true,
    );

    // 3. Invalid range (416 INVALID_RANGE)
    const invalidRangeRes = await request(app.getHttpServer())
      .get(`/videos/${publicId}/stream`)
      .set('Range', 'bytes=5000-6000')
      .expect(416);
    expect((invalidRangeRes.body as { error: string }).error).toBe(
      'INVALID_RANGE',
    );

    // 4. Download attachment
    const dlRes = await request(app.getHttpServer())
      .get(`/videos/${publicId}/download`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(dlRes.headers['content-disposition']).toBe(
      'attachment; filename="delivery test.mp4"',
    );
    expect((dlRes.body as Buffer).equals(payload)).toBe(true);

    // 5. Thumbnail JPEG
    const thumbRes = await request(app.getHttpServer())
      .get(`/videos/${publicId}/thumbnail`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(thumbRes.headers['content-type']).toBe('image/jpeg');
    expect((thumbRes.body as Buffer)[0]).toBe(0xff);
    expect((thumbRes.body as Buffer)[1]).toBe(0xd8);
  });

  it('returns 404 VIDEO_NOT_FOUND for unknown publicId', async () => {
    const res = await request(app.getHttpServer())
      .get(`/videos/${randomUUID().slice(0, 11)}`)
      .expect(404);
    expect((res.body as { error: string }).error).toBe('VIDEO_NOT_FOUND');
    expect(queue).toBeDefined();
  });
});
