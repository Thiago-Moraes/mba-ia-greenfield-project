import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import type { CompleteUploadDto } from './dto/complete-upload.dto';
import type { InitiateUploadDto } from './dto/initiate-upload.dto';
import type { PresignPartsDto } from './dto/presign-parts.dto';
import { Video } from './entities/video.entity';
import {
  ChannelNotFoundException,
  StorageOperationException,
  UnsupportedVideoFormatException,
  UploadPartsInvalidException,
  VideoAccessDeniedException,
  VideoInvalidStatusException,
  VideoNotFoundException,
  VideoTooLargeException,
} from './exceptions/video.exceptions';
import { generatePublicId } from './public-id.util';
import { VideoStatus } from './video-status.enum';
import {
  ALLOWED_VIDEO_MIME_TYPES,
  buildProcessVideoJobId,
  buildVideoStorageKey,
  calculateMultipartLayout,
  resolveVideoExtension,
  VIDEO_PROCESSING_ATTEMPTS,
  VIDEO_PROCESSING_BACKOFF_DELAY_MS,
  VIDEO_PROCESSING_JOB,
  VIDEO_PROCESSING_QUEUE,
  VIDEO_PROCESSING_REMOVE_ON_COMPLETE,
  VIDEO_PROCESSING_REMOVE_ON_FAIL,
} from './videos.constants';
import type { VideoProcessingJobData } from './videos.types';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_PUBLIC_ID_RETRIES = 5;

function isUniqueViolationOnPublicId(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const driverErr = err as QueryFailedError & {
    code?: string;
    detail?: string;
  };
  return (
    driverErr.code === PG_UNIQUE_VIOLATION &&
    typeof driverErr.detail === 'string' &&
    driverErr.detail.includes('public_id')
  );
}

function defaultTitleFromFilename(filename: string): string {
  const lastDot = filename.lastIndexOf('.');
  const base = lastDot > 0 ? filename.slice(0, lastDot) : filename;
  return base.trim().slice(0, 200) || 'Untitled Video';
}

export interface InitiateUploadResult {
  id: string;
  publicId: string;
  title: string;
  status: VideoStatus;
  uploadId: string;
  storageKey: string;
  partSize: number;
  totalParts: number;
  createdAt: Date;
}

export interface PresignPartsResult {
  videoId: string;
  uploadId: string;
  expiresIn: number;
  parts: Array<{ partNumber: number; url: string }>;
}

export interface CompleteUploadResult {
  id: string;
  publicId: string;
  status: VideoStatus;
  fileSize: number;
}

@Injectable()
export class VideoUploadService {
  private readonly logger = new Logger(VideoUploadService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly videoProcessingQueue: Queue<VideoProcessingJobData>,
    @Inject(storageConfig.KEY)
    private readonly s3Config: ConfigType<typeof storageConfig>,
    @Inject(videoConfig.KEY)
    private readonly vidConfig: ConfigType<typeof videoConfig>,
  ) {}

  async initiateUpload(
    userId: string,
    dto: InitiateUploadDto,
  ): Promise<InitiateUploadResult> {
    if (
      !ALLOWED_VIDEO_MIME_TYPES.includes(
        dto.mimeType as (typeof ALLOWED_VIDEO_MIME_TYPES)[number],
      )
    ) {
      throw new UnsupportedVideoFormatException(dto.mimeType);
    }

    if (dto.fileSize > this.vidConfig.maxFileSizeBytes) {
      throw new VideoTooLargeException(this.vidConfig.maxFileSizeBytes);
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const { partSize, totalParts } = calculateMultipartLayout(
      dto.fileSize,
      this.vidConfig.partSizeBytes,
    );

    const videoId = randomUUID();
    const ext = resolveVideoExtension(dto.mimeType, dto.originalFilename);
    const storageKey = buildVideoStorageKey(videoId, ext);
    const title =
      dto.title?.trim() || defaultTitleFromFilename(dto.originalFilename);

    let uploadId: string;
    try {
      const init = await this.storageService.createMultipartUpload(
        storageKey,
        dto.mimeType,
      );
      uploadId = init.uploadId;
    } catch (err) {
      this.logger.error(
        `Failed to initiate multipart upload for key ${storageKey}`,
        err,
      );
      throw new StorageOperationException(
        'Failed to initiate multipart upload in object storage',
      );
    }

    try {
      const saved = await this.saveVideoWithUniquePublicId({
        id: videoId,
        channel_id: channel.id,
        title,
        original_filename: dto.originalFilename,
        mime_type: dto.mimeType,
        file_size: dto.fileSize,
        status: VideoStatus.DRAFT,
        storage_key: storageKey,
        upload_id: uploadId,
      });

      return {
        id: saved.id,
        publicId: saved.public_id,
        title: saved.title,
        status: saved.status,
        uploadId,
        storageKey: saved.storage_key,
        partSize,
        totalParts,
        createdAt: saved.created_at,
      };
    } catch (err) {
      await this.storageService
        .abortMultipartUpload(storageKey, uploadId)
        .catch((abortErr) => {
          this.logger.error(
            `Failed to abort multipart upload ${uploadId} during rollback`,
            abortErr,
          );
        });
      throw err;
    }
  }

  async presignParts(
    userId: string,
    videoId: string,
    dto: PresignPartsDto,
  ): Promise<PresignPartsResult> {
    const video = await this.findOwnedDraftVideo(userId, videoId);
    if (!video.upload_id) {
      throw new VideoInvalidStatusException(video.status, VideoStatus.DRAFT);
    }

    const { totalParts } = calculateMultipartLayout(
      video.file_size,
      this.vidConfig.partSizeBytes,
    );

    const uniquePartNumbers = new Set(dto.partNumbers);
    if (uniquePartNumbers.size !== dto.partNumbers.length) {
      throw new UploadPartsInvalidException('Duplicate part numbers supplied');
    }

    for (const partNumber of dto.partNumbers) {
      if (partNumber < 1 || partNumber > totalParts) {
        throw new UploadPartsInvalidException(
          `Part number ${partNumber} is out of range (1..${totalParts})`,
        );
      }
    }

    const expiresIn = this.s3Config.presignExpiresIn;
    try {
      const parts = await Promise.all(
        dto.partNumbers.map(async (partNumber) => ({
          partNumber,
          url: await this.storageService.presignUploadPart(
            video.storage_key,
            video.upload_id!,
            partNumber,
            expiresIn,
          ),
        })),
      );

      return {
        videoId: video.id,
        uploadId: video.upload_id,
        expiresIn,
        parts,
      };
    } catch (err) {
      this.logger.error(
        `Failed to presign upload parts for video ${video.id}`,
        err,
      );
      throw new StorageOperationException(
        'Failed to generate presigned upload part URLs',
      );
    }
  }

  async completeUpload(
    userId: string,
    videoId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResult> {
    const video = await this.findOwnedDraftVideo(userId, videoId);
    if (!video.upload_id) {
      throw new VideoInvalidStatusException(video.status, VideoStatus.DRAFT);
    }

    const seenPartNumbers = new Set<number>();
    for (const part of dto.parts) {
      if (seenPartNumbers.has(part.partNumber)) {
        throw new UploadPartsInvalidException(
          `Duplicate part number ${part.partNumber}`,
        );
      }
      seenPartNumbers.add(part.partNumber);
    }

    const sortedParts = [...dto.parts].sort(
      (a, b) => a.partNumber - b.partNumber,
    );

    try {
      await this.storageService.completeMultipartUpload(
        video.storage_key,
        video.upload_id,
        sortedParts,
      );
    } catch (err) {
      this.logger.error(
        `Failed to complete multipart upload for video ${video.id}`,
        err,
      );
      throw new UploadPartsInvalidException(
        'Object storage rejected multipart upload completion — verify part numbers and ETags',
      );
    }

    let actualSize: number;
    try {
      const head = await this.storageService.headObject(video.storage_key);
      actualSize = head.contentLength;
    } catch (err) {
      this.logger.error(
        `HeadObject failed after completing upload for video ${video.id}`,
        err,
      );
      throw new StorageOperationException(
        'Failed to verify uploaded video object in storage',
      );
    }

    if (actualSize > this.vidConfig.maxFileSizeBytes) {
      await this.storageService
        .deleteObject(video.storage_key)
        .catch((delErr) => {
          this.logger.error(
            `Failed to delete oversized video ${video.storage_key}`,
            delErr,
          );
        });
      throw new VideoTooLargeException(this.vidConfig.maxFileSizeBytes);
    }

    const updateResult = await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      {
        status: VideoStatus.PROCESSING,
        file_size: actualSize,
        upload_id: null,
        processing_error: null,
      },
    );

    if (!updateResult.affected) {
      throw new VideoInvalidStatusException(
        VideoStatus.PROCESSING,
        VideoStatus.DRAFT,
      );
    }

    const jobData: VideoProcessingJobData = {
      videoId: video.id,
      storageKey: video.storage_key,
    };

    await this.videoProcessingQueue.add(VIDEO_PROCESSING_JOB, jobData, {
      jobId: buildProcessVideoJobId(video.id),
      attempts: VIDEO_PROCESSING_ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: VIDEO_PROCESSING_BACKOFF_DELAY_MS,
      },
      removeOnComplete: VIDEO_PROCESSING_REMOVE_ON_COMPLETE,
      removeOnFail: VIDEO_PROCESSING_REMOVE_ON_FAIL,
    });

    return {
      id: video.id,
      publicId: video.public_id,
      status: VideoStatus.PROCESSING,
      fileSize: actualSize,
    };
  }

  async abortUpload(userId: string, videoId: string): Promise<void> {
    const video = await this.findOwnedDraftVideo(userId, videoId);

    if (video.upload_id) {
      try {
        await this.storageService.abortMultipartUpload(
          video.storage_key,
          video.upload_id,
        );
      } catch (err) {
        this.logger.error(
          `Failed to abort multipart upload for video ${video.id}`,
          err,
        );
        throw new StorageOperationException(
          'Failed to abort multipart upload in object storage',
        );
      }
    }

    await this.videoRepository.delete({ id: video.id });
  }

  protected async findOwnedDraftVideo(
    userId: string,
    videoId: string,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
      relations: ['channel'],
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    if (video.channel?.user_id !== userId) {
      throw new VideoAccessDeniedException();
    }
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoInvalidStatusException(video.status, VideoStatus.DRAFT);
    }
    return video;
  }

  private async saveVideoWithUniquePublicId(
    fields: Omit<Partial<Video>, 'public_id'>,
  ): Promise<Video> {
    for (let attempt = 0; attempt < MAX_PUBLIC_ID_RETRIES; attempt++) {
      const entity = this.videoRepository.create({
        ...fields,
        public_id: generatePublicId(),
      });
      try {
        return await this.videoRepository.save(entity);
      } catch (err) {
        if (
          isUniqueViolationOnPublicId(err) &&
          attempt < MAX_PUBLIC_ID_RETRIES - 1
        ) {
          continue;
        }
        throw err;
      }
    }

    throw new Error('Could not generate a unique public_id after max retries');
  }
}
