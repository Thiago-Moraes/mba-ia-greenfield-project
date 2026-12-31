import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { ChannelsModule } from '../channels/channels.module';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoInvalidStatusException } from './exceptions/video.exceptions';
import { VideoStatus } from './video-status.enum';
import { VideoUploadService } from './video-upload.service';
import {
  buildProcessVideoJobId,
  VIDEO_PROCESSING_QUEUE,
} from './videos.constants';

describe('VideoUploadService (integration)', () => {
  let moduleRef: TestingModule;
  let service: VideoUploadService;
  let storageService: StorageService;
  let dataSource: DataSource;
  let userRepo: Repository<User>;
  let channelRepo: Repository<Channel>;
  let videoRepo: Repository<Video>;
  let queue: Queue;
  const openUploads: Array<{ key: string; uploadId: string }> = [];
  const createdKeys: string[] = [];
  const createdJobIds: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [databaseConfig, queueConfig, storageConfig, videoConfig],
        }),
        TypeOrmModule.forRootAsync({
          inject: [databaseConfig.KEY],
          useFactory: (dbConfig: ConfigType<typeof databaseConfig>) => ({
            type: 'postgres',
            host: dbConfig.host,
            port: dbConfig.port,
            username: dbConfig.username,
            password: dbConfig.password,
            database: dbConfig.name,
            entities: [User, Channel, Video],
            synchronize: false,
          }),
        }),
        TypeOrmModule.forFeature([Video]),
        BullModule.forRootAsync({
          inject: [queueConfig.KEY],
          useFactory: (qConfig: ConfigType<typeof queueConfig>) => ({
            connection: {
              host: qConfig.host,
              port: qConfig.port,
              ...(qConfig.password ? { password: qConfig.password } : {}),
              maxRetriesPerRequest: null,
            },
          }),
        }),
        BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
        ChannelsModule,
        StorageModule,
      ],
      providers: [VideoUploadService],
    }).compile();

    service = moduleRef.get(VideoUploadService);
    storageService = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    queue = moduleRef.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    userRepo = dataSource.getRepository(User);
    channelRepo = dataSource.getRepository(Channel);
    videoRepo = dataSource.getRepository(Video);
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
    for (const u of openUploads) {
      await storageService
        .abortMultipartUpload(u.key, u.uploadId)
        .catch(() => undefined);
    }
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function seedUserAndChannel(): Promise<{
    user: User;
    channel: Channel;
  }> {
    const user = await userRepo.save(
      userRepo.create({
        email: `uploader-${Date.now()}-${Math.random()}@example.com`,
        password: 'hash',
      }),
    );
    const channel = await channelRepo.save(
      channelRepo.create({
        name: 'uploader',
        nickname: `up_${Math.random().toString(36).slice(2, 10)}`,
        user_id: user.id,
      }),
    );
    return { user, channel };
  }

  it('should initiate DRAFT video in Postgres, create multipart upload in MinIO, and presign part URLs', async () => {
    const { user, channel } = await seedUserAndChannel();

    const init = await service.initiateUpload(user.id, {
      title: 'My Test Clip',
      originalFilename: 'clip.mp4',
      mimeType: 'video/mp4',
      fileSize: 2048,
    });
    openUploads.push({ key: init.storageKey, uploadId: init.uploadId });

    expect(init.status).toBe(VideoStatus.DRAFT);
    expect(init.publicId).toHaveLength(11);

    const dbRow = await videoRepo.findOneBy({ id: init.id });
    expect(dbRow).not.toBeNull();
    expect(dbRow!.channel_id).toBe(channel.id);
    expect(dbRow!.upload_id).toBe(init.uploadId);

    const presigned = await service.presignParts(user.id, init.id, {
      partNumbers: [1],
    });
    expect(presigned.parts).toHaveLength(1);
    expect(presigned.parts[0].url).toContain('minio:9000');
  });

  it('should complete upload, transition to PROCESSING, enqueue idempotent BullMQ job, and reject duplicate complete', async () => {
    const { user } = await seedUserAndChannel();
    const payload = Buffer.from('real video bytes for integration test');

    const init = await service.initiateUpload(user.id, {
      title: 'Complete Me',
      originalFilename: 'complete.mp4',
      mimeType: 'video/mp4',
      fileSize: payload.length,
    });
    createdKeys.push(init.storageKey);

    const presigned = await service.presignParts(user.id, init.id, {
      partNumbers: [1],
    });
    const putRes = await fetch(presigned.parts[0].url, {
      method: 'PUT',
      body: payload,
    });
    expect(putRes.ok).toBe(true);
    const eTag = putRes.headers.get('etag')!;

    const completed = await service.completeUpload(user.id, init.id, {
      parts: [{ partNumber: 1, eTag }],
    });
    expect(completed.status).toBe(VideoStatus.PROCESSING);
    expect(completed.fileSize).toBe(payload.length);

    const jobId = buildProcessVideoJobId(init.id);
    createdJobIds.push(jobId);
    const job = await queue.getJob(jobId);
    expect(job).toBeDefined();
    expect(job!.data).toEqual({
      videoId: init.id,
      storageKey: init.storageKey,
    });

    await expect(
      service.completeUpload(user.id, init.id, {
        parts: [{ partNumber: 1, eTag }],
      }),
    ).rejects.toThrow(VideoInvalidStatusException);
  });

  it('should abort multipart upload in MinIO and delete DRAFT row', async () => {
    const { user } = await seedUserAndChannel();

    const init = await service.initiateUpload(user.id, {
      title: 'Abort Me',
      originalFilename: 'abort.mp4',
      mimeType: 'video/mp4',
      fileSize: 1024,
    });

    await service.abortUpload(user.id, init.id);

    const dbRow = await videoRepo.findOneBy({ id: init.id });
    expect(dbRow).toBeNull();
  });
});
