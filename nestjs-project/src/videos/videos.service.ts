import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Readable } from 'node:stream';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import type { VideoResponseDto } from './dto/video-response.dto';
import { Video } from './entities/video.entity';
import {
  InvalidRangeException,
  StorageOperationException,
  ThumbnailNotFoundException,
  VideoAccessDeniedException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './exceptions/video.exceptions';
import { VideoStatus } from './video-status.enum';
import type { ParsedByteRange } from './videos.types';

export function parseByteRange(
  rangeHeader: string,
  totalSize: number,
): ParsedByteRange {
  if (totalSize <= 0) {
    throw new InvalidRangeException('Cannot satisfy range for empty video');
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    throw new InvalidRangeException(`Malformed Range header: "${rangeHeader}"`);
  }

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') {
    throw new InvalidRangeException(`Malformed Range header: "${rangeHeader}"`);
  }

  let start: number;
  let end: number;

  if (rawStart === '') {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      throw new InvalidRangeException('Invalid suffix range length');
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
      throw new InvalidRangeException(
        `Range start ${rawStart} out of bounds (0..${totalSize - 1})`,
      );
    }

    if (rawEnd === '') {
      end = totalSize - 1;
    } else {
      end = Number.parseInt(rawEnd, 10);
      if (!Number.isFinite(end) || end < start) {
        throw new InvalidRangeException(
          `Range end ${rawEnd} is invalid for start ${start}`,
        );
      }
      end = Math.min(end, totalSize - 1);
    }
  }

  return {
    start,
    end,
    contentLength: end - start + 1,
    headerValue: `bytes=${start}-${end}`,
  };
}

export function sanitizeDownloadFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? 'video.mp4';
  const cleaned = Array.from(base)
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 || ch === '"' ? '_' : ch;
    })
    .join('')
    .trim();
  return cleaned || 'video.mp4';
}

export interface VideoStreamPayload {
  statusCode: 200 | 206;
  body: Readable;
  contentType: string;
  contentLength: number;
  contentRange?: string;
}

export interface VideoDownloadPayload {
  body: Readable;
  contentType: string;
  contentLength: number;
  filename: string;
}

export interface ThumbnailStreamPayload {
  body: Readable;
  contentType: string;
  contentLength?: number;
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {}

  async findByPublicIdOrFail(publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId },
      relations: ['channel'],
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  assertReadAccess(video: Video, requesterUserId?: string): void {
    if (video.status === VideoStatus.READY) {
      return;
    }
    if (!requesterUserId || video.channel?.user_id !== requesterUserId) {
      throw new VideoAccessDeniedException();
    }
  }

  async getVideoDetails(
    publicId: string,
    requesterUserId?: string,
  ): Promise<VideoResponseDto> {
    const video = await this.findByPublicIdOrFail(publicId);
    this.assertReadAccess(video, requesterUserId);

    return {
      id: video.id,
      publicId: video.public_id,
      channelId: video.channel_id,
      title: video.title,
      originalFilename: video.original_filename,
      mimeType: video.mime_type,
      fileSize: video.file_size,
      status: video.status,
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      codec: video.codec,
      bitrate: video.bitrate,
      metadata: video.metadata,
      processingError: video.processing_error,
      thumbnailUrl: video.thumbnail_key
        ? `/videos/${video.public_id}/thumbnail`
        : null,
      streamUrl: `/videos/${video.public_id}/stream`,
      downloadUrl: `/videos/${video.public_id}/download`,
      createdAt: video.created_at,
      updatedAt: video.updated_at,
    };
  }

  async getVideoStream(
    publicId: string,
    rangeHeader?: string,
    requesterUserId?: string,
  ): Promise<VideoStreamPayload> {
    const video = await this.findByPublicIdOrFail(publicId);
    this.assertReadAccess(video, requesterUserId);

    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException(video.status);
    }

    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, video.file_size);
      try {
        const result = await this.storageService.getObjectStream(
          video.storage_key,
          parsed.headerValue,
        );
        return {
          statusCode: 206,
          body: result.body,
          contentType: video.mime_type,
          contentLength: result.contentLength ?? parsed.contentLength,
          contentRange:
            result.contentRange ??
            `bytes ${parsed.start}-${parsed.end}/${video.file_size}`,
        };
      } catch (err) {
        this.logger.error(
          `Failed to stream range ${parsed.headerValue} for video ${video.id}`,
          err,
        );
        throw new StorageOperationException(
          'Failed to read video stream from object storage',
        );
      }
    }

    try {
      const result = await this.storageService.getObjectStream(
        video.storage_key,
      );
      return {
        statusCode: 200,
        body: result.body,
        contentType: video.mime_type,
        contentLength: result.contentLength ?? video.file_size,
      };
    } catch (err) {
      this.logger.error(`Failed to stream video ${video.id}`, err);
      throw new StorageOperationException(
        'Failed to read video stream from object storage',
      );
    }
  }

  async getVideoDownload(
    publicId: string,
    requesterUserId?: string,
  ): Promise<VideoDownloadPayload> {
    const video = await this.findByPublicIdOrFail(publicId);
    this.assertReadAccess(video, requesterUserId);

    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException(video.status);
    }

    try {
      const result = await this.storageService.getObjectStream(
        video.storage_key,
      );
      return {
        body: result.body,
        contentType: video.mime_type,
        contentLength: result.contentLength ?? video.file_size,
        filename: sanitizeDownloadFilename(video.original_filename),
      };
    } catch (err) {
      this.logger.error(`Failed to download video ${video.id}`, err);
      throw new StorageOperationException(
        'Failed to read video for download from object storage',
      );
    }
  }

  async getThumbnailStream(
    publicId: string,
    requesterUserId?: string,
  ): Promise<ThumbnailStreamPayload> {
    const video = await this.findByPublicIdOrFail(publicId);
    this.assertReadAccess(video, requesterUserId);

    if (!video.thumbnail_key) {
      throw new ThumbnailNotFoundException();
    }

    try {
      const result = await this.storageService.getObjectStream(
        video.thumbnail_key,
      );
      return {
        body: result.body,
        contentType: 'image/jpeg',
        contentLength: result.contentLength,
      };
    } catch (err) {
      this.logger.error(
        `Failed to fetch thumbnail ${video.thumbnail_key} for video ${video.id}`,
        err,
      );
      throw new StorageOperationException(
        'Failed to read thumbnail from object storage',
      );
    }
  }
}
