import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import type { VideoProcessingJobData } from '../videos/videos.types';
import { MediaProcessorService } from './media-processor.service';
import { VideoProcessingProcessor } from './video-processing.processor';

function makeJob(
  data: VideoProcessingJobData,
  attemptsMade = 0,
  attempts = 3,
): Job<VideoProcessingJobData> {
  return {
    id: `process-video-${data.videoId}`,
    data,
    attemptsMade,
    opts: { attempts },
  } as Job<VideoProcessingJobData>;
}

describe('VideoProcessingProcessor (unit)', () => {
  let processor: VideoProcessingProcessor;
  let videoRepo: { findOne: jest.Mock; update: jest.Mock; save: jest.Mock };
  let storageService: {
    presignInternalGetObject: jest.Mock;
    putObject: jest.Mock;
  };
  let mediaProcessor: {
    probeVideo: jest.Mock;
    generateThumbnail: jest.Mock;
  };

  beforeEach(async () => {
    videoRepo = { findOne: jest.fn(), update: jest.fn(), save: jest.fn() };
    storageService = {
      presignInternalGetObject: jest.fn(),
      putObject: jest.fn(),
    };
    mediaProcessor = {
      probeVideo: jest.fn(),
      generateThumbnail: jest.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessingProcessor,
        { provide: getRepositoryToken(Video), useValue: videoRepo },
        { provide: StorageService, useValue: storageService },
        { provide: MediaProcessorService, useValue: mediaProcessor },
      ],
    }).compile();

    processor = moduleRef.get(VideoProcessingProcessor);
  });

  it('probes video, generates and uploads thumbnail, and marks video READY', async () => {
    const videoId = 'vid-1';
    const thumbBuf = Buffer.from([0xff, 0xd8, 0xff]);
    videoRepo.findOne.mockResolvedValue({
      id: videoId,
      status: VideoStatus.PROCESSING,
      storage_key: 'videos/vid-1/original.mp4',
    });
    storageService.presignInternalGetObject.mockResolvedValue(
      'http://minio:9000/signed',
    );
    mediaProcessor.probeVideo.mockResolvedValue({
      durationSeconds: 12.5,
      width: 1280,
      height: 720,
      codec: 'h264',
      bitrate: 1000000,
      metadata: { formatName: 'mp4' },
    });
    mediaProcessor.generateThumbnail.mockResolvedValue(thumbBuf);
    storageService.putObject.mockResolvedValue(undefined);
    videoRepo.save.mockResolvedValue({});

    await processor.process(
      makeJob({ videoId, storageKey: 'videos/vid-1/original.mp4' }),
    );

    expect(storageService.putObject).toHaveBeenCalledWith(
      'thumbnails/vid-1/thumb.jpg',
      thumbBuf,
      'image/jpeg',
    );
    expect(videoRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: videoId,
        status: VideoStatus.READY,
        thumbnail_key: 'thumbnails/vid-1/thumb.jpg',
        duration_seconds: 12.5,
        width: 1280,
        height: 720,
        codec: 'h264',
        bitrate: 1000000,
        metadata: { formatName: 'mp4' },
        processing_error: null,
      }),
    );
  });

  it('skips processing idempotently when video is already READY', async () => {
    videoRepo.findOne.mockResolvedValue({
      id: 'vid-ready',
      status: VideoStatus.READY,
      storage_key: 'videos/vid-ready/original.mp4',
    });

    await processor.process(
      makeJob({
        videoId: 'vid-ready',
        storageKey: 'videos/vid-ready/original.mp4',
      }),
    );

    expect(mediaProcessor.probeVideo).not.toHaveBeenCalled();
    expect(videoRepo.update).not.toHaveBeenCalled();
  });

  it('does NOT mark video FAILED on intermediate retry attempt (1/3)', async () => {
    await processor.onFailed(
      makeJob({ videoId: 'vid-retry', storageKey: 'k' }, 1, 3),
      new Error('transient error'),
    );

    expect(videoRepo.update).not.toHaveBeenCalled();
  });

  it('marks video FAILED with processing_error on terminal attempt (3/3)', async () => {
    videoRepo.update.mockResolvedValue({ affected: 1 });

    await processor.onFailed(
      makeJob({ videoId: 'vid-fail', storageKey: 'k' }, 3, 3),
      new Error('corrupt stream'),
    );

    expect(videoRepo.update).toHaveBeenCalledWith(
      { id: 'vid-fail' },
      {
        status: VideoStatus.FAILED,
        processing_error: 'corrupt stream',
      },
    );
  });
});
