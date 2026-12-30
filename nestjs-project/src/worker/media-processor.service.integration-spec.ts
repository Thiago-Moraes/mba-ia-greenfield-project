import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { MediaProcessorService } from './media-processor.service';

const execFileAsync = promisify(execFile);
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const describeWithFfmpeg = hasFfmpeg ? describe : describe.skip;

describeWithFfmpeg(
  'MediaProcessorService (integration with FFmpeg + MinIO)',
  () => {
    let service: MediaProcessorService;
    let storageService: StorageService;
    const createdKeys: string[] = [];

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            load: [storageConfig, videoConfig],
          }),
          StorageModule,
        ],
        providers: [MediaProcessorService],
      }).compile();

      service = moduleRef.get(MediaProcessorService);
      storageService = moduleRef.get(StorageService);
    });

    afterAll(async () => {
      for (const key of createdKeys) {
        await storageService.deleteObject(key).catch(() => undefined);
      }
      storageService.onModuleDestroy();
    });

    it('probes metadata and generates a valid JPEG thumbnail from MinIO presigned GET URL', async () => {
      const tmpVideoPath = join(
        tmpdir(),
        `streamtube-test-${randomUUID()}.mp4`,
      );
      const key = `test-worker/${randomUUID()}/sample.mp4`;
      createdKeys.push(key);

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

        const videoBytes = await readFile(tmpVideoPath);
        await storageService.putObject(key, videoBytes, 'video/mp4');
      } finally {
        await unlink(tmpVideoPath).catch(() => undefined);
      }

      const signedUrl = await storageService.presignInternalGetObject(key, 120);
      const probe = await service.probeVideo(signedUrl);

      expect(probe.durationSeconds).toBeGreaterThanOrEqual(1.5);
      expect(probe.width).toBe(320);
      expect(probe.height).toBe(240);
      expect(probe.codec).toBe('h264');

      const thumbnail = await service.generateThumbnail(
        signedUrl,
        probe.durationSeconds,
      );
      expect(thumbnail.length).toBeGreaterThan(100);
      expect(thumbnail[0]).toBe(0xff);
      expect(thumbnail[1]).toBe(0xd8);
    });
  },
);
