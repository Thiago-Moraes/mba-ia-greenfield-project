import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty({ format: 'uuid' })
  channelId: string;

  @ApiProperty({ example: 'My Video' })
  title: string;

  @ApiProperty({ example: 'my-video.mp4' })
  originalFilename: string;

  @ApiProperty({ example: 'video/mp4' })
  mimeType: string;

  @ApiProperty({ example: 1048576 })
  fileSize: number;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.READY })
  status: VideoStatus;

  @ApiProperty({ required: false, nullable: true, example: 42.5 })
  durationSeconds: number | null;

  @ApiProperty({ required: false, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ required: false, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ required: false, nullable: true, example: 'h264' })
  codec: string | null;

  @ApiProperty({ required: false, nullable: true, example: 2500000 })
  bitrate: number | null;

  @ApiProperty({
    required: false,
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  metadata: Record<string, unknown> | null;

  @ApiProperty({ required: false, nullable: true, example: null })
  processingError: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    example: '/videos/dQw4w9WgXcQ/thumbnail',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ example: '/videos/dQw4w9WgXcQ/stream' })
  streamUrl: string;

  @ApiProperty({ example: '/videos/dQw4w9WgXcQ/download' })
  downloadUrl: string;

  @ApiProperty({ example: '2026-12-30T18:00:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: '2026-12-30T18:01:00.000Z' })
  updatedAt: Date;
}
