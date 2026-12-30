import { DomainException } from '../../common/exceptions/domain.exception';

export class UnsupportedVideoFormatException extends DomainException {
  constructor(mimeType: string) {
    super(
      'UNSUPPORTED_VIDEO_FORMAT',
      400,
      `Video MIME type "${mimeType}" is not supported`,
    );
  }
}

export class VideoTooLargeException extends DomainException {
  constructor(maxBytes: number) {
    super(
      'VIDEO_TOO_LARGE',
      400,
      `Video exceeds maximum allowed size of ${maxBytes} bytes`,
    );
  }
}

export class UploadPartsInvalidException extends DomainException {
  constructor(message = 'Upload parts are invalid or incomplete') {
    super('UPLOAD_PARTS_INVALID', 400, message);
  }
}

export class InvalidRangeException extends DomainException {
  constructor(message = 'Requested byte range is not satisfiable') {
    super('INVALID_RANGE', 416, message);
  }
}

export class VideoAccessDeniedException extends DomainException {
  constructor() {
    super('VIDEO_ACCESS_DENIED', 403, 'You do not have access to this video');
  }
}

export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class ThumbnailNotFoundException extends DomainException {
  constructor() {
    super('THUMBNAIL_NOT_FOUND', 404, 'Video thumbnail not found');
  }
}

export class ChannelNotFoundException extends DomainException {
  constructor() {
    super('CHANNEL_NOT_FOUND', 404, 'Channel not found for current user');
  }
}

export class VideoInvalidStatusException extends DomainException {
  constructor(currentStatus: string, expectedStatus = 'DRAFT') {
    super(
      'VIDEO_INVALID_STATUS',
      409,
      `Video status is "${currentStatus}", expected "${expectedStatus}"`,
    );
  }
}

export class VideoNotReadyException extends DomainException {
  constructor(currentStatus: string) {
    super(
      'VIDEO_NOT_READY',
      409,
      `Video is not ready for playback or download (current status: "${currentStatus}")`,
    );
  }
}

export class StorageOperationException extends DomainException {
  constructor(message = 'Object storage operation failed') {
    super('STORAGE_ERROR', 502, message);
  }
}
