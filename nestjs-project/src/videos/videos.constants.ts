export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const VIDEO_PROCESSING_JOB = 'process-video';

export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
] as const;

export type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];

export const MIME_TYPE_EXTENSIONS: Record<AllowedVideoMimeType, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
};

export const MAX_VIDEO_FILE_SIZE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
export const MIN_PART_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB (S3 minimum)
export const MAX_MULTIPART_PARTS = 10000;
export const MAX_PRESIGN_BATCH_SIZE = 50;

export const VIDEO_PROCESSING_ATTEMPTS = 3;
export const VIDEO_PROCESSING_BACKOFF_DELAY_MS = 5000;
export const VIDEO_PROCESSING_REMOVE_ON_COMPLETE = 100;
export const VIDEO_PROCESSING_REMOVE_ON_FAIL = 500;

export function buildVideoStorageKey(
  videoId: string,
  extension: string,
): string {
  const cleanExt = extension.replace(/^\.+/, '').toLowerCase() || 'mp4';
  return `videos/${videoId}/original.${cleanExt}`;
}

export function buildThumbnailStorageKey(videoId: string): string {
  return `thumbnails/${videoId}/thumb.jpg`;
}

export function buildProcessVideoJobId(videoId: string): string {
  // BullMQ v5 rejects ':' in custom job IDs
  return `process-video-${videoId}`;
}

export function resolveVideoExtension(
  mimeType: string,
  originalFilename?: string,
): string {
  if (mimeType in MIME_TYPE_EXTENSIONS) {
    return MIME_TYPE_EXTENSIONS[mimeType as AllowedVideoMimeType];
  }
  if (originalFilename && originalFilename.includes('.')) {
    const ext = originalFilename.split('.').pop();
    if (ext && /^[a-zA-Z0-9]+$/.test(ext)) {
      return ext.toLowerCase();
    }
  }
  return 'mp4';
}

export function calculateMultipartLayout(
  fileSize: number,
  preferredPartSize: number,
): { partSize: number; totalParts: number } {
  const minRequiredForLimit = Math.ceil(fileSize / MAX_MULTIPART_PARTS);
  const partSize = Math.max(
    MIN_PART_SIZE_BYTES,
    preferredPartSize,
    minRequiredForLimit,
  );
  const totalParts = Math.ceil(fileSize / partSize);
  return { partSize, totalParts };
}
