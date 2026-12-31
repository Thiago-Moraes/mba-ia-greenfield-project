import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video } from './../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import {
  buildThumbnailStorageKey,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/videos.constants';
import type { VideoProcessingJobData } from '../videos/videos.types';
import { MediaProcessorService } from './media-processor.service';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly mediaProcessorService: MediaProcessorService,
  ) {
    super();
  }

  async process(job: Job<VideoProcessingJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
    });

    if (!video) {
      this.logger.warn(`Video ${videoId} not found — skipping job ${job.id}`);
      return;
    }

    if (video.status === VideoStatus.READY) {
      this.logger.log(
        `Video ${videoId} is already READY — skipping job ${job.id}`,
      );
      return;
    }

    const inputUrl = await this.storageService.presignInternalGetObject(
      video.storage_key,
      300,
    );

    const probe = await this.mediaProcessorService.probeVideo(inputUrl);
    const thumbnailBuffer = await this.mediaProcessorService.generateThumbnail(
      inputUrl,
      probe.durationSeconds,
    );

    const thumbnailKey = buildThumbnailStorageKey(video.id);
    await this.storageService.putObject(
      thumbnailKey,
      thumbnailBuffer,
      'image/jpeg',
    );

    video.status = VideoStatus.READY;
    video.thumbnail_key = thumbnailKey;
    video.duration_seconds = probe.durationSeconds;
    video.width = probe.width;
    video.height = probe.height;
    video.codec = probe.codec;
    video.bitrate = probe.bitrate;
    video.metadata = probe.metadata;
    video.processing_error = null;
    await this.videoRepository.save(video);
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job<VideoProcessingJobData>): void {
    this.logger.log(`Job ${job.id} completed for video ${job.data.videoId}`);
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<VideoProcessingJobData> | undefined,
    err: Error,
  ): Promise<void> {
    if (!job) {
      this.logger.error(
        `Worker job failed without job context: ${err.message}`,
      );
      return;
    }

    const maxAttempts = job.opts.attempts ?? 1;
    if (job.attemptsMade >= maxAttempts) {
      this.logger.error(
        `Job ${job.id} permanently failed after ${job.attemptsMade}/${maxAttempts} attempts for video ${job.data.videoId}: ${err.message}`,
      );
      await this.videoRepository.update(
        { id: job.data.videoId },
        {
          status: VideoStatus.FAILED,
          processing_error: err.message.slice(0, 1000),
        },
      );
      return;
    }

    this.logger.warn(
      `Job ${job.id} failed attempt ${job.attemptsMade}/${maxAttempts} for video ${job.data.videoId}: ${err.message}`,
    );
  }
}
