import { registerAs } from '@nestjs/config';

export default registerAs('video', () => ({
  maxFileSizeBytes: parseInt(
    process.env.VIDEO_MAX_FILE_SIZE_BYTES || '10737418240',
    10,
  ),
  partSizeBytes: parseInt(process.env.VIDEO_PART_SIZE_BYTES || '16777216', 10),
  ffmpegTimeoutMs: parseInt(
    process.env.VIDEO_FFMPEG_TIMEOUT_MS || '120000',
    10,
  ),
}));
