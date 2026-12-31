import { DomainException } from '../../common/exceptions/domain.exception';
import {
  ChannelNotFoundException,
  InvalidRangeException,
  StorageOperationException,
  ThumbnailNotFoundException,
  UnsupportedVideoFormatException,
  UploadPartsInvalidException,
  VideoAccessDeniedException,
  VideoInvalidStatusException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from './video.exceptions';

describe('video.exceptions', () => {
  const cases: Array<[string, DomainException, string, number]> = [
    [
      'UnsupportedVideoFormatException',
      new UnsupportedVideoFormatException('video/avi'),
      'UNSUPPORTED_VIDEO_FORMAT',
      400,
    ],
    [
      'VideoTooLargeException',
      new VideoTooLargeException(100),
      'VIDEO_TOO_LARGE',
      400,
    ],
    [
      'UploadPartsInvalidException',
      new UploadPartsInvalidException(),
      'UPLOAD_PARTS_INVALID',
      400,
    ],
    [
      'InvalidRangeException',
      new InvalidRangeException(),
      'INVALID_RANGE',
      416,
    ],
    [
      'VideoAccessDeniedException',
      new VideoAccessDeniedException(),
      'VIDEO_ACCESS_DENIED',
      403,
    ],
    [
      'VideoNotFoundException',
      new VideoNotFoundException(),
      'VIDEO_NOT_FOUND',
      404,
    ],
    [
      'ThumbnailNotFoundException',
      new ThumbnailNotFoundException(),
      'THUMBNAIL_NOT_FOUND',
      404,
    ],
    [
      'ChannelNotFoundException',
      new ChannelNotFoundException(),
      'CHANNEL_NOT_FOUND',
      404,
    ],
    [
      'VideoInvalidStatusException',
      new VideoInvalidStatusException('READY'),
      'VIDEO_INVALID_STATUS',
      409,
    ],
    [
      'VideoNotReadyException',
      new VideoNotReadyException('PROCESSING'),
      'VIDEO_NOT_READY',
      409,
    ],
    [
      'StorageOperationException',
      new StorageOperationException(),
      'STORAGE_ERROR',
      502,
    ],
  ];

  it.each(cases)(
    '%s should extend DomainException with code %s and HTTP %d',
    (_name, exception, expectedCode, expectedStatus) => {
      expect(exception).toBeInstanceOf(DomainException);
      expect(exception.errorCode).toBe(expectedCode);
      expect(exception.httpStatus).toBe(expectedStatus);
      expect(exception.message.length).toBeGreaterThan(0);
    },
  );
});
