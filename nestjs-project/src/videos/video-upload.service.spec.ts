import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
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
import { VideoStatus } from './video-status.enum';
import { VideoUploadService } from './video-upload.service';
import {
  MAX_VIDEO_FILE_SIZE_BYTES,
  MIN_PART_SIZE_BYTES,
  VIDEO_PROCESSING_QUEUE,
} from './videos.constants';

describe('VideoUploadService (unit)', () => {
  let service: VideoUploadService;
  let videoRepo: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  let channelsService: { findByUserId: jest.Mock };
  let storageService: {
    createMultipartUpload: jest.Mock;
    presignUploadPart: jest.Mock;
    completeMultipartUpload: jest.Mock;
    abortMultipartUpload: jest.Mock;
    headObject: jest.Mock;
    deleteObject: jest.Mock;
  };
  let queue: { add: jest.Mock };

  beforeEach(async () => {
    videoRepo = {
      create: jest.fn((data: Partial<Video>) => ({ ...data })),
      save: jest.fn((entity: Partial<Video>) =>
        Promise.resolve({
          ...entity,
          created_at: new Date('2026-12-30T00:00:00Z'),
        }),
      ),
      findOne: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };
    channelsService = { findByUserId: jest.fn() };
    storageService = {
      createMultipartUpload: jest.fn(),
      presignUploadPart: jest.fn(),
      completeMultipartUpload: jest.fn(),
      abortMultipartUpload: jest.fn(),
      headObject: jest.fn(),
      deleteObject: jest.fn(),
    };
    queue = { add: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoUploadService,
        { provide: getRepositoryToken(Video), useValue: videoRepo },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
        {
          provide: storageConfig.KEY,
          useValue: { presignExpiresIn: 900 },
        },
        {
          provide: videoConfig.KEY,
          useValue: {
            maxFileSizeBytes: MAX_VIDEO_FILE_SIZE_BYTES,
            partSizeBytes: 16 * 1024 * 1024,
            ffmpegTimeoutMs: 120000,
          },
        },
      ],
    }).compile();

    service = moduleRef.get(VideoUploadService);
  });

  describe('initiateUpload', () => {
    it('should reject unsupported MIME type before hitting DB or S3', async () => {
      await expect(
        service.initiateUpload('user-1', {
          originalFilename: 'clip.avi',
          mimeType: 'video/avi',
          fileSize: 1024,
        }),
      ).rejects.toThrow(UnsupportedVideoFormatException);

      expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
      expect(videoRepo.save).not.toHaveBeenCalled();
    });

    it('should reject fileSize exceeding 10GB', async () => {
      await expect(
        service.initiateUpload('user-1', {
          originalFilename: 'huge.mp4',
          mimeType: 'video/mp4',
          fileSize: MAX_VIDEO_FILE_SIZE_BYTES + 1,
        }),
      ).rejects.toThrow(VideoTooLargeException);

      expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should throw ChannelNotFoundException if user has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(
        service.initiateUpload('user-1', {
          originalFilename: 'clip.mp4',
          mimeType: 'video/mp4',
          fileSize: 1024,
        }),
      ).rejects.toThrow(ChannelNotFoundException);
    });

    it('should create DRAFT video and multipart upload for valid 10GB metadata', async () => {
      channelsService.findByUserId.mockResolvedValue({
        id: 'channel-1',
        user_id: 'user-1',
      });
      storageService.createMultipartUpload.mockResolvedValue({
        uploadId: 'upload-123',
        bucket: 'streamtube',
        key: 'videos/x/original.mp4',
      });

      const result = await service.initiateUpload('user-1', {
        originalFilename: 'movie.mp4',
        mimeType: 'video/mp4',
        fileSize: MAX_VIDEO_FILE_SIZE_BYTES,
      });

      expect(result.status).toBe(VideoStatus.DRAFT);
      expect(result.title).toBe('movie');
      expect(result.publicId).toHaveLength(11);
      expect(result.uploadId).toBe('upload-123');
      expect(result.partSize).toBeGreaterThanOrEqual(MIN_PART_SIZE_BYTES);
      expect(result.totalParts).toBeLessThanOrEqual(10000);
    });

    it('should retry on public_id unique violation (23505)', async () => {
      channelsService.findByUserId.mockResolvedValue({
        id: 'channel-1',
        user_id: 'user-1',
      });
      storageService.createMultipartUpload.mockResolvedValue({
        uploadId: 'upload-123',
        bucket: 'streamtube',
        key: 'videos/x/original.mp4',
      });
      const collisionErr = new QueryFailedError('INSERT', [], {
        name: 'error',
        message: 'duplicate key',
        code: '23505',
        detail: 'Key (public_id)=(abc) already exists.',
      } as unknown as Error);
      videoRepo.save
        .mockRejectedValueOnce(collisionErr)
        .mockImplementationOnce((entity: Partial<Video>) =>
          Promise.resolve({
            ...entity,
            created_at: new Date(),
          }),
        );

      const result = await service.initiateUpload('user-1', {
        originalFilename: 'clip.mp4',
        mimeType: 'video/mp4',
        fileSize: 2048,
      });

      expect(videoRepo.save).toHaveBeenCalledTimes(2);
      expect(result.status).toBe(VideoStatus.DRAFT);
    });

    it('should abort multipart upload when DB save fails', async () => {
      channelsService.findByUserId.mockResolvedValue({
        id: 'channel-1',
        user_id: 'user-1',
      });
      storageService.createMultipartUpload.mockResolvedValue({
        uploadId: 'upload-rollback',
        bucket: 'streamtube',
        key: 'videos/x/original.mp4',
      });
      storageService.abortMultipartUpload.mockResolvedValue(undefined);
      videoRepo.save.mockRejectedValue(new Error('DB down'));

      await expect(
        service.initiateUpload('user-1', {
          originalFilename: 'clip.mp4',
          mimeType: 'video/mp4',
          fileSize: 2048,
        }),
      ).rejects.toThrow('DB down');

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original\.mp4$/),
        'upload-rollback',
      );
    });

    it('should map S3 errors to StorageOperationException', async () => {
      channelsService.findByUserId.mockResolvedValue({
        id: 'channel-1',
        user_id: 'user-1',
      });
      storageService.createMultipartUpload.mockRejectedValue(
        new Error('S3 unreachable'),
      );

      await expect(
        service.initiateUpload('user-1', {
          originalFilename: 'clip.mp4',
          mimeType: 'video/mp4',
          fileSize: 2048,
        }),
      ).rejects.toThrow(StorageOperationException);
    });
  });

  describe('presignParts', () => {
    it('should throw VideoNotFoundException when video does not exist', async () => {
      videoRepo.findOne.mockResolvedValue(null);

      await expect(
        service.presignParts('user-1', 'missing', { partNumbers: [1] }),
      ).rejects.toThrow(VideoNotFoundException);
    });

    it('should throw VideoAccessDeniedException for non-owner', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.DRAFT,
        upload_id: 'up-1',
        file_size: 1024,
        channel: { user_id: 'other-user' },
      });

      await expect(
        service.presignParts('user-1', 'vid-1', { partNumbers: [1] }),
      ).rejects.toThrow(VideoAccessDeniedException);
    });

    it('should throw VideoInvalidStatusException when video is not DRAFT', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.PROCESSING,
        upload_id: null,
        file_size: 1024,
        channel: { user_id: 'user-1' },
      });

      await expect(
        service.presignParts('user-1', 'vid-1', { partNumbers: [1] }),
      ).rejects.toThrow(VideoInvalidStatusException);
    });

    it('should throw UploadPartsInvalidException when partNumber exceeds totalParts', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.DRAFT,
        upload_id: 'up-1',
        file_size: 1024,
        storage_key: 'videos/vid-1/original.mp4',
        channel: { user_id: 'user-1' },
      });

      await expect(
        service.presignParts('user-1', 'vid-1', { partNumbers: [2] }),
      ).rejects.toThrow(UploadPartsInvalidException);
    });

    it('should return presigned URLs for valid part numbers', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.DRAFT,
        upload_id: 'up-1',
        file_size: 20 * 1024 * 1024,
        storage_key: 'videos/vid-1/original.mp4',
        channel: { user_id: 'user-1' },
      });
      storageService.presignUploadPart.mockImplementation(
        (_k: string, _u: string, partNum: number) =>
          Promise.resolve(`http://minio:9000/signed-${partNum}`),
      );

      const res = await service.presignParts('user-1', 'vid-1', {
        partNumbers: [1, 2],
      });

      expect(res.videoId).toBe('vid-1');
      expect(res.uploadId).toBe('up-1');
      expect(res.expiresIn).toBe(900);
      expect(res.parts).toEqual([
        { partNumber: 1, url: 'http://minio:9000/signed-1' },
        { partNumber: 2, url: 'http://minio:9000/signed-2' },
      ]);
    });
  });

  describe('completeUpload', () => {
    const draftVideo = {
      id: '11111111-2222-3333-4444-555555555555',
      public_id: 'AbCdEf12345',
      status: VideoStatus.DRAFT,
      upload_id: 'up-1',
      file_size: 2048,
      storage_key: 'videos/11111111-2222-3333-4444-555555555555/original.mp4',
      channel: { user_id: 'user-1' },
    };

    it('should reject duplicate part numbers', async () => {
      videoRepo.findOne.mockResolvedValue(draftVideo);

      await expect(
        service.completeUpload('user-1', draftVideo.id, {
          parts: [
            { partNumber: 1, eTag: 'etag-1' },
            { partNumber: 1, eTag: 'etag-2' },
          ],
        }),
      ).rejects.toThrow(UploadPartsInvalidException);
    });

    it('should sort parts, verify HeadObject, transition atomically, and enqueue with hyphenated jobId', async () => {
      videoRepo.findOne.mockResolvedValue(draftVideo);
      storageService.completeMultipartUpload.mockResolvedValue(undefined);
      storageService.headObject.mockResolvedValue({
        contentLength: 4096,
        contentType: 'video/mp4',
      });
      videoRepo.update.mockResolvedValue({ affected: 1 });
      queue.add.mockResolvedValue({ id: 'job-1' });

      const result = await service.completeUpload('user-1', draftVideo.id, {
        parts: [
          { partNumber: 2, eTag: 'e2' },
          { partNumber: 1, eTag: 'e1' },
        ],
      });

      expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
        draftVideo.storage_key,
        draftVideo.upload_id,
        [
          { partNumber: 1, eTag: 'e1' },
          { partNumber: 2, eTag: 'e2' },
        ],
      );
      expect(videoRepo.update).toHaveBeenCalledWith(
        { id: draftVideo.id, status: VideoStatus.DRAFT },
        expect.objectContaining({
          status: VideoStatus.PROCESSING,
          file_size: 4096,
          upload_id: null,
        }),
      );
      expect(queue.add).toHaveBeenCalledWith(
        'process-video',
        { videoId: draftVideo.id, storageKey: draftVideo.storage_key },
        expect.objectContaining({
          jobId: `process-video-${draftVideo.id}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
        }),
      );
      expect(result).toEqual({
        id: draftVideo.id,
        publicId: draftVideo.public_id,
        status: VideoStatus.PROCESSING,
        fileSize: 4096,
      });
    });

    it('should delete oversized object and throw VideoTooLargeException when HeadObject > 10GB', async () => {
      videoRepo.findOne.mockResolvedValue(draftVideo);
      storageService.completeMultipartUpload.mockResolvedValue(undefined);
      storageService.headObject.mockResolvedValue({
        contentLength: MAX_VIDEO_FILE_SIZE_BYTES + 100,
        contentType: 'video/mp4',
      });
      storageService.deleteObject.mockResolvedValue(undefined);

      await expect(
        service.completeUpload('user-1', draftVideo.id, {
          parts: [{ partNumber: 1, eTag: 'e1' }],
        }),
      ).rejects.toThrow(VideoTooLargeException);

      expect(storageService.deleteObject).toHaveBeenCalledWith(
        draftVideo.storage_key,
      );
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('should throw VideoInvalidStatusException on concurrent transition race (affected === 0)', async () => {
      videoRepo.findOne.mockResolvedValue(draftVideo);
      storageService.completeMultipartUpload.mockResolvedValue(undefined);
      storageService.headObject.mockResolvedValue({
        contentLength: 1024,
        contentType: 'video/mp4',
      });
      videoRepo.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.completeUpload('user-1', draftVideo.id, {
          parts: [{ partNumber: 1, eTag: 'e1' }],
        }),
      ).rejects.toThrow(VideoInvalidStatusException);

      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('abortUpload', () => {
    it('should abort multipart upload in S3 and delete DRAFT video row', async () => {
      const draftVideo = {
        id: 'vid-abort',
        status: VideoStatus.DRAFT,
        upload_id: 'up-abort',
        storage_key: 'videos/vid-abort/original.mp4',
        channel: { user_id: 'user-1' },
      };
      videoRepo.findOne.mockResolvedValue(draftVideo);
      storageService.abortMultipartUpload.mockResolvedValue(undefined);
      videoRepo.delete.mockResolvedValue({ affected: 1 });

      await service.abortUpload('user-1', draftVideo.id);

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        draftVideo.storage_key,
        draftVideo.upload_id,
      );
      expect(videoRepo.delete).toHaveBeenCalledWith({ id: draftVideo.id });
    });
  });
});
