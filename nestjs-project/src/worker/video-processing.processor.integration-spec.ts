import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import {
  buildProcessVideoJobId,
  buildThumbnailStorageKey,
  VIDEO_PROCESSING_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/videos.constants';
import type { VideoProcessingJobData } from '../videos/videos.types';

const execFileAsync = promisify(execFile);
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const describeWithFfmpeg = hasFfmpeg ? describe : describe.skip;

async function waitForVideoStatus(
  repo: Repository<Video>,
  videoId: string,
  expected: VideoStatus,
  timeoutMs = 30000,
): Promise<Video> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const video = await repo.findOneBy({ id: videoId });
    if (video && video.status === expected) {
      return video;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const latest = await repo.findOneBy({ id: videoId });
  throw new Error(
    `Timed out waiting for video ${videoId} to reach ${expected} (last status: ${latest?.status}, error: ${latest?.processing_error})`,
  );
}

describeWithFfmpeg(
  'VideoProcessingProcessor (integration with live video-worker)',
  () => {
    let moduleRef: TestingModule;
    let dataSource: DataSource;
    let storageService: StorageService;
    let queue: Queue<VideoProcessingJobData>;
    let userRepo: Repository<User>;
    let channelRepo: Repository<Channel>;
    let videoRepo: Repository<Video>;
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
          StorageModule,
        ],
      }).compile();

      dataSource = moduleRef.get(DataSource);
      storageService = moduleRef.get(StorageService);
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
      await moduleRef.close();
    });

    beforeEach(async () => {
      await cleanAllTables(dataSource);
    });

    async function seedVideo(
      storageKey: string,
      fileSize: number,
    ): Promise<Video> {
      const user = await userRepo.save(
        userRepo.create({
          email: `worker-${Date.now()}-${Math.random()}@example.com`,
          password: 'hash',
        }),
      );
      const channel = await channelRepo.save(
        channelRepo.create({
          name: 'worker_ch',
          nickname: `wk_${Math.random().toString(36).slice(2, 10)}`,
          user_id: user.id,
        }),
      );
      return videoRepo.save(
        videoRepo.create({
          channel_id: channel.id,
          public_id: `Wk${Math.random().toString(36).slice(2, 11).padEnd(9, '0')}`,
          title: 'Worker Pipeline Test',
          original_filename: 'sample.mp4',
          mime_type: 'video/mp4',
          file_size: fileSize,
          status: VideoStatus.PROCESSING,
          storage_key: storageKey,
        }),
      );
    }

    it('processes a valid MP4 via Redis -> video-worker -> FFmpeg -> MinIO -> Postgres READY', async () => {
      const tmpVideoPath = join(
        tmpdir(),
        `streamtube-pipe-${randomUUID()}.mp4`,
      );
      const videoKey = `test-pipeline/${randomUUID()}/original.mp4`;
      createdKeys.push(videoKey);

      let videoBytes: Buffer;
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=duration=2:size=320x240:rate=15',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          'faststart',
          tmpVideoPath,
        ]);
        videoBytes = await readFile(tmpVideoPath);
        await storageService.putObject(videoKey, videoBytes, 'video/mp4');
      } finally {
        await unlink(tmpVideoPath).catch(() => undefined);
      }

      const video = await seedVideo(videoKey, videoBytes.length);
      const thumbKey = buildThumbnailStorageKey(video.id);
      createdKeys.push(thumbKey);
      const jobId = buildProcessVideoJobId(video.id);
      createdJobIds.push(jobId);

      await queue.add(
        VIDEO_PROCESSING_JOB,
        { videoId: video.id, storageKey: videoKey },
        { jobId, attempts: 2, backoff: { type: 'fixed', delay: 500 } },
      );

      const ready = await waitForVideoStatus(
        videoRepo,
        video.id,
        VideoStatus.READY,
      );
      expect(ready.thumbnail_key).toBe(thumbKey);
      expect(ready.duration_seconds).toBeGreaterThanOrEqual(1.5);
      expect(ready.width).toBe(320);
      expect(ready.height).toBe(240);
      expect(ready.codec).toBe('h264');
      expect(ready.processing_error).toBeNull();

      const thumbHead = await storageService.headObject(thumbKey);
      expect(thumbHead.contentType).toBe('image/jpeg');
      expect(thumbHead.contentLength).toBeGreaterThan(100);
    });

    it('marks a corrupt video FAILED with processing_error after attempts are exhausted', async () => {
      const videoKey = `test-pipeline/${randomUUID()}/corrupt.mp4`;
      createdKeys.push(videoKey);
      const corruptBytes = Buffer.from('not a valid video file at all');
      await storageService.putObject(videoKey, corruptBytes, 'video/mp4');

      const video = await seedVideo(videoKey, corruptBytes.length);
      const jobId = buildProcessVideoJobId(video.id);
      createdJobIds.push(jobId);

      await queue.add(
        VIDEO_PROCESSING_JOB,
        { videoId: video.id, storageKey: videoKey },
        { jobId, attempts: 1 },
      );

      const failed = await waitForVideoStatus(
        videoRepo,
        video.id,
        VideoStatus.FAILED,
      );
      expect(failed.processing_error).toBeTruthy();
      expect(failed.thumbnail_key).toBeNull();
    });
  },
);
