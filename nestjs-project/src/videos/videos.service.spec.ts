import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Readable } from 'node:stream';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import {
  InvalidRangeException,
  ThumbnailNotFoundException,
  VideoAccessDeniedException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './exceptions/video.exceptions';
import { VideoStatus } from './video-status.enum';
import {
  parseByteRange,
  sanitizeDownloadFilename,
  VideosService,
} from './videos.service';

describe('VideosService (unit)', () => {
  let service: VideosService;
  let videoRepo: { findOne: jest.Mock };
  let storageService: { getObjectStream: jest.Mock };

  beforeEach(async () => {
    videoRepo = { findOne: jest.fn() };
    storageService = { getObjectStream: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepo },
        { provide: StorageService, useValue: storageService },
      ],
    }).compile();

    service = moduleRef.get(VideosService);
  });

  describe('parseByteRange', () => {
    it('parses closed range bytes=start-end', () => {
      expect(parseByteRange('bytes=0-1023', 5000)).toEqual({
        start: 0,
        end: 1023,
        contentLength: 1024,
        headerValue: 'bytes=0-1023',
      });
    });

    it('parses open-ended range bytes=start-', () => {
      expect(parseByteRange('bytes=100-', 500)).toEqual({
        start: 100,
        end: 499,
        contentLength: 400,
        headerValue: 'bytes=100-499',
      });
    });

    it('parses suffix range bytes=-N', () => {
      expect(parseByteRange('bytes=-100', 500)).toEqual({
        start: 400,
        end: 499,
        contentLength: 100,
        headerValue: 'bytes=400-499',
      });
    });

    it('clamps end to totalSize - 1 when end exceeds file size', () => {
      expect(parseByteRange('bytes=10-9999', 100)).toEqual({
        start: 10,
        end: 99,
        contentLength: 90,
        headerValue: 'bytes=10-99',
      });
    });

    it.each([
      ['items=0-10', 100],
      ['bytes=-', 100],
      ['bytes=200-300', 100],
      ['bytes=50-10', 100],
      ['bytes=-0', 100],
      ['bytes=0-10', 0],
    ])('throws InvalidRangeException for %s with size %d', (range, size) => {
      expect(() => parseByteRange(range, size)).toThrow(InvalidRangeException);
    });
  });

  describe('sanitizeDownloadFilename', () => {
    it('strips directory paths and control/quote characters', () => {
      expect(sanitizeDownloadFilename('../../evil"name\r\n.mp4')).toBe(
        'evil_name__.mp4',
      );
      expect(sanitizeDownloadFilename('my clip.mp4')).toBe('my clip.mp4');
    });
  });

  describe('access control (AMB-1)', () => {
    const baseVideo = {
      id: 'vid-1',
      public_id: 'PubId123456',
      channel_id: 'ch-1',
      title: 'Title',
      original_filename: 'clip.mp4',
      mime_type: 'video/mp4',
      file_size: 1024,
      storage_key: 'videos/vid-1/original.mp4',
      thumbnail_key: 'thumbnails/vid-1/thumb.jpg',
      duration_seconds: 10,
      width: 320,
      height: 240,
      codec: 'h264',
      bitrate: 50000,
      metadata: {},
      processing_error: null,
      created_at: new Date(),
      updated_at: new Date(),
      channel: { user_id: 'owner-1' },
    };

    it('throws VideoNotFoundException when video does not exist', async () => {
      videoRepo.findOne.mockResolvedValue(null);
      await expect(service.getVideoDetails('missing')).rejects.toThrow(
        VideoNotFoundException,
      );
    });

    it('allows anonymous access to READY video details', async () => {
      videoRepo.findOne.mockResolvedValue({
        ...baseVideo,
        status: VideoStatus.READY,
      });

      const dto = await service.getVideoDetails('PubId123456');
      expect(dto.publicId).toBe('PubId123456');
      expect(dto.thumbnailUrl).toBe('/videos/PubId123456/thumbnail');
      expect(dto.streamUrl).toBe('/videos/PubId123456/stream');
      expect(dto.downloadUrl).toBe('/videos/PubId123456/download');
    });

    it('denies anonymous and non-owner access to DRAFT/PROCESSING/FAILED videos', async () => {
      for (const status of [
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        VideoStatus.FAILED,
      ]) {
        videoRepo.findOne.mockResolvedValue({ ...baseVideo, status });
        await expect(service.getVideoDetails('PubId123456')).rejects.toThrow(
          VideoAccessDeniedException,
        );
        await expect(
          service.getVideoDetails('PubId123456', 'other-user'),
        ).rejects.toThrow(VideoAccessDeniedException);
      }
    });

    it('allows owner to view DRAFT metadata, but rejects stream/download with VideoNotReadyException', async () => {
      videoRepo.findOne.mockResolvedValue({
        ...baseVideo,
        status: VideoStatus.DRAFT,
      });

      const dto = await service.getVideoDetails('PubId123456', 'owner-1');
      expect(dto.status).toBe(VideoStatus.DRAFT);

      await expect(
        service.getVideoStream('PubId123456', undefined, 'owner-1'),
      ).rejects.toThrow(VideoNotReadyException);
      await expect(
        service.getVideoDownload('PubId123456', 'owner-1'),
      ).rejects.toThrow(VideoNotReadyException);
    });

    it('returns 206 partial stream for valid Range header', async () => {
      videoRepo.findOne.mockResolvedValue({
        ...baseVideo,
        status: VideoStatus.READY,
      });
      storageService.getObjectStream.mockResolvedValue({
        body: Readable.from(['hello']),
        contentLength: 5,
        contentRange: 'bytes 0-4/1024',
      });

      const res = await service.getVideoStream('PubId123456', 'bytes=0-4');
      expect(res.statusCode).toBe(206);
      expect(res.contentLength).toBe(5);
      expect(res.contentRange).toBe('bytes 0-4/1024');
    });

    it('throws ThumbnailNotFoundException when thumbnail_key is null', async () => {
      videoRepo.findOne.mockResolvedValue({
        ...baseVideo,
        status: VideoStatus.READY,
        thumbnail_key: null,
      });

      await expect(service.getThumbnailStream('PubId123456')).rejects.toThrow(
        ThumbnailNotFoundException,
      );
    });
  });
});
