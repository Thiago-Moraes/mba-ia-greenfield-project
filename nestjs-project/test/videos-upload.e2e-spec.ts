import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  buildProcessVideoJobId,
  VIDEO_PROCESSING_QUEUE,
} from '../src/videos/videos.constants';

describe('Videos Upload (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storageService: StorageService;
  let queue: Queue;
  let throttlerStorage: ThrottlerStorageService;
  const createdKeys: string[] = [];
  const createdJobIds: string[] = [];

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
    queue = moduleFixture.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    for (const jobId of createdJobIds) {
      const job = await queue.getJob(jobId);
      if (job) {
        await job.remove().catch(() => undefined);
      }
    }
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

  it('should reject unauthenticated requests to upload endpoints with 401', async () => {
    await request(app.getHttpServer())
      .post('/videos/uploads')
      .send({
        originalFilename: 'a.mp4',
        mimeType: 'video/mp4',
        fileSize: 1024,
      })
      .expect(401);
  });

  it('should reject invalid DTO payload with 400 validation error', async () => {
    const token = await registerAndLogin('invalid@example.com');

    const res = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({ originalFilename: '', mimeType: 'video/mp4', fileSize: -5 })
      .expect(400);

    expect((res.body as { statusCode: number }).statusCode).toBe(400);
  });

  it('should complete full multipart upload flow directly to MinIO and enqueue BullMQ job', async () => {
    const token = await registerAndLogin('owner@example.com');
    const otherToken = await registerAndLogin('other@example.com');
    const payload = Buffer.from('fake mp4 payload bytes for e2e test');

    // 1. Initiate upload (DRAFT)
    const initRes = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'E2E Video',
        originalFilename: 'e2e.mp4',
        mimeType: 'video/mp4',
        fileSize: payload.length,
      })
      .expect(201);

    const {
      id: videoId,
      publicId,
      status,
      storageKey,
      totalParts,
    } = initRes.body as {
      id: string;
      publicId: string;
      status: string;
      storageKey: string;
      totalParts: number;
    };
    createdKeys.push(storageKey);
    expect(status).toBe('DRAFT');
    expect(publicId).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(totalParts).toBe(1);

    // 2. Non-owner cannot presign parts
    await request(app.getHttpServer())
      .post(`/videos/${videoId}/uploads/parts`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ partNumbers: [1] })
      .expect(403);

    // 3. Owner presigns part 1
    const presignRes = await request(app.getHttpServer())
      .post(`/videos/${videoId}/uploads/parts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ partNumbers: [1] })
      .expect(200);

    const uploadUrl = (presignRes.body as { parts: Array<{ url: string }> })
      .parts[0].url;

    // 4. Client uploads part directly to MinIO (bypasses NestJS API)
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      body: payload,
    });
    expect(putRes.ok).toBe(true);
    const eTag = putRes.headers.get('etag')!;

    // 5. Owner completes upload (202 PROCESSING)
    const completeRes = await request(app.getHttpServer())
      .post(`/videos/${videoId}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ partNumber: 1, eTag }] })
      .expect(202);

    const completeBody = completeRes.body as {
      status: string;
      fileSize: number;
    };
    expect(completeBody.status).toBe('PROCESSING');
    expect(completeBody.fileSize).toBe(payload.length);

    const jobId = buildProcessVideoJobId(videoId);
    createdJobIds.push(jobId);
    const job = await queue.getJob(jobId);
    expect(job).toBeDefined();

    // 6. Duplicate complete returns 409 VIDEO_INVALID_STATUS
    const dupRes = await request(app.getHttpServer())
      .post(`/videos/${videoId}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ partNumber: 1, eTag }] })
      .expect(409);

    expect((dupRes.body as { error: string }).error).toBe(
      'VIDEO_INVALID_STATUS',
    );
  });

  it('should allow owner to abort upload (204) and reject non-owner (403)', async () => {
    const token = await registerAndLogin('aborter@example.com');
    const otherToken = await registerAndLogin('intruder@example.com');

    const initRes = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        originalFilename: 'abort.mp4',
        mimeType: 'video/mp4',
        fileSize: 1024,
      })
      .expect(201);

    const videoId = (initRes.body as { id: string }).id;

    await request(app.getHttpServer())
      .delete(`/videos/${videoId}/uploads`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/videos/${videoId}/uploads`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
  });
});
