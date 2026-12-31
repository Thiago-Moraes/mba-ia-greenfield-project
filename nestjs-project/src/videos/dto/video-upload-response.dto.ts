import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class InitiateUploadResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty({ example: 'My Video' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ example: 'upload-id-from-s3' })
  uploadId: string;

  @ApiProperty({ example: 'videos/uuid/original.mp4' })
  storageKey: string;

  @ApiProperty({ example: 16777216 })
  partSize: number;

  @ApiProperty({ example: 1 })
  totalParts: number;

  @ApiProperty({ example: '2026-12-30T18:00:00.000Z' })
  createdAt: Date;
}

export class PresignedPartDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({ example: 'http://localhost:9000/streamtube/videos/...' })
  url: string;
}

export class PresignPartsResponseDto {
  @ApiProperty({ format: 'uuid' })
  videoId: string;

  @ApiProperty({ example: 'upload-id-from-s3' })
  uploadId: string;

  @ApiProperty({ example: 900 })
  expiresIn: number;

  @ApiProperty({ type: [PresignedPartDto] })
  parts: PresignedPartDto[];
}

export class CompleteUploadResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.PROCESSING })
  status: VideoStatus;

  @ApiProperty({ example: 10485760 })
  fileSize: number;
}
