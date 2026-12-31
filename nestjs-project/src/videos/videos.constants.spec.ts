import {
  buildProcessVideoJobId,
  buildThumbnailStorageKey,
  buildVideoStorageKey,
  calculateMultipartLayout,
  MAX_MULTIPART_PARTS,
  MAX_VIDEO_FILE_SIZE_BYTES,
  MIN_PART_SIZE_BYTES,
  resolveVideoExtension,
} from './videos.constants';

describe('videos.constants', () => {
  it('should build a BullMQ-safe jobId without colons', () => {
    const videoId = '11111111-2222-3333-4444-555555555555';
    const jobId = buildProcessVideoJobId(videoId);
    expect(jobId).toBe(`process-video-${videoId}`);
    expect(jobId).not.toContain(':');
  });

  it('should build S3 keys with expected prefixes', () => {
    expect(buildVideoStorageKey('vid-1', 'MP4')).toBe(
      'videos/vid-1/original.mp4',
    );
    expect(buildThumbnailStorageKey('vid-1')).toBe(
      'thumbnails/vid-1/thumb.jpg',
    );
  });

  it('should resolve extension from known MIME types and fallback cleanly', () => {
    expect(resolveVideoExtension('video/quicktime', 'clip.bin')).toBe('mov');
    expect(resolveVideoExtension('video/x-matroska', 'clip.mkv')).toBe('mkv');
    expect(resolveVideoExtension('video/unknown', 'clip.avi')).toBe('avi');
    expect(resolveVideoExtension('video/unknown', 'noext')).toBe('mp4');
  });

  it('should respect S3 5 MiB min part size and 10,000 max parts for 10GB files', () => {
    const small = calculateMultipartLayout(1024, 1024);
    expect(small.partSize).toBe(MIN_PART_SIZE_BYTES);
    expect(small.totalParts).toBe(1);

    const tenGb = calculateMultipartLayout(
      MAX_VIDEO_FILE_SIZE_BYTES,
      16 * 1024 * 1024,
    );
    expect(tenGb.partSize).toBeGreaterThanOrEqual(MIN_PART_SIZE_BYTES);
    expect(tenGb.totalParts).toBeLessThanOrEqual(MAX_MULTIPART_PARTS);
  });
});
