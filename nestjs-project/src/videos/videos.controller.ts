import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { PresignPartsDto } from './dto/presign-parts.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import {
  CompleteUploadResponseDto,
  InitiateUploadResponseDto,
  PresignPartsResponseDto,
} from './dto/video-upload-response.dto';
import { VideoUploadService } from './video-upload.service';
import { VideosService } from './videos.service';

@ApiTags('videos')
@ApiExtraModels(ApiErrorEnvelope)
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadService: VideoUploadService,
    private readonly videosService: VideosService,
  ) {}

  @Post('uploads')
  @HttpCode(201)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Initiate a multipart video upload',
    description:
      'Pre-registers the video as DRAFT with a unique publicId and starts an S3/MinIO multipart upload for files up to 10GB.',
  })
  @ApiResponse({
    status: 201,
    description: 'Multipart upload initiated and video pre-registered as DRAFT',
    type: InitiateUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Unsupported video format, file too large, or validation error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Channel not found for current user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    description: 'Object storage error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  initiateUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    return this.videoUploadService.initiateUpload(user.sub, dto);
  }

  @Post(':id/uploads/parts')
  @HttpCode(200)
  @ApiBearerAuth('access-token')
  @ApiParam({ name: 'id', format: 'uuid', description: 'Video ID' })
  @ApiOperation({
    summary: 'Generate presigned URLs for multipart upload parts',
    description:
      'Signs up to 50 UploadPart URLs per request so clients can upload chunks directly to S3/MinIO.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned part URLs generated',
    type: PresignPartsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid or out-of-range part numbers',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Caller does not own this video',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in DRAFT status',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    description: 'Object storage error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  presignParts(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PresignPartsDto,
  ): Promise<PresignPartsResponseDto> {
    return this.videoUploadService.presignParts(user.sub, id, dto);
  }

  @Post(':id/complete')
  @HttpCode(202)
  @ApiBearerAuth('access-token')
  @ApiParam({ name: 'id', format: 'uuid', description: 'Video ID' })
  @ApiOperation({
    summary: 'Complete a multipart video upload',
    description:
      'Finalizes the multipart upload in S3/MinIO, verifies real size via HeadObject, transitions the video to PROCESSING, and enqueues the processing job.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed and video queued for background processing',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid parts, oversized object, or validation error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Caller does not own this video',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in DRAFT status',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    description: 'Object storage error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videoUploadService.completeUpload(user.sub, id, dto);
  }

  @Delete(':id/uploads')
  @HttpCode(204)
  @ApiBearerAuth('access-token')
  @ApiParam({ name: 'id', format: 'uuid', description: 'Video ID' })
  @ApiOperation({
    summary: 'Abort an in-progress multipart video upload',
    description:
      'Cancels the multipart upload in S3/MinIO and deletes the DRAFT video record.',
  })
  @ApiResponse({ status: 204, description: 'Upload aborted and draft deleted' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Caller does not own this video',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in DRAFT status',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    description: 'Object storage error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async abortUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.videoUploadService.abortUpload(user.sub, id);
  }

  @Public()
  @Get(':publicId')
  @ApiParam({
    name: 'publicId',
    example: 'dQw4w9WgXcQ',
    description: 'Unique 11-character video public identifier',
  })
  @ApiOperation({
    summary: 'Get video metadata by public ID',
    description:
      'Returns video metadata and playback/download URLs. READY videos are public; DRAFT/PROCESSING/FAILED videos require the channel owner JWT.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video metadata',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 403,
    description: 'Video is not READY and caller is not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getVideoDetails(
    @Param('publicId') publicId: string,
    @CurrentUser() user?: JwtPayload,
  ): Promise<VideoResponseDto> {
    return this.videosService.getVideoDetails(publicId, user?.sub);
  }

  @Public()
  @Get(':publicId/stream')
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiHeader({
    name: 'Range',
    required: false,
    description: 'Optional HTTP byte range (e.g. bytes=0-1023)',
  })
  @ApiOperation({
    summary: 'Stream a video with HTTP Range support',
    description:
      'Pipes the video stream directly from S3/MinIO. Returns 206 Partial Content when a valid Range header is provided.',
  })
  @ApiResponse({ status: 200, description: 'Full video stream' })
  @ApiResponse({ status: 206, description: 'Partial video stream' })
  @ApiResponse({
    status: 403,
    description: 'Video is not READY and caller is not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not READY for streaming',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 416,
    description: 'Requested byte range is not satisfiable',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    description: 'Object storage error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async streamVideo(
    @Param('publicId') publicId: string,
    @Headers('range') rangeHeader: string | undefined,
    @CurrentUser() user: JwtPayload | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const stream = await this.videosService.getVideoStream(
      publicId,
      rangeHeader,
      user?.sub,
    );

    res.status(stream.statusCode);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', stream.contentType);
    res.setHeader('Content-Length', String(stream.contentLength));
    if (stream.contentRange) {
      res.setHeader('Content-Range', stream.contentRange);
    }

    res.on('close', () => {
      if (!stream.body.destroyed) {
        stream.body.destroy();
      }
    });
    stream.body.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.destroy();
      }
    });
    stream.body.pipe(res);
  }

  @Public()
  @Get(':publicId/download')
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiOperation({
    summary: 'Download the original video file',
    description:
      'Streams the original video with Content-Disposition: attachment.',
  })
  @ApiResponse({ status: 200, description: 'Video binary attachment stream' })
  @ApiResponse({
    status: 403,
    description: 'Video is not READY and caller is not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not READY for download',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    description: 'Object storage error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async downloadVideo(
    @Param('publicId') publicId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.videosService.getVideoDownload(publicId, user?.sub);

    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Length', String(file.contentLength));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );

    res.on('close', () => {
      if (!file.body.destroyed) {
        file.body.destroy();
      }
    });
    file.body.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.destroy();
      }
    });
    file.body.pipe(res);
  }

  @Public()
  @Get(':publicId/thumbnail')
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiOperation({
    summary: 'Fetch the generated video thumbnail',
    description: 'Streams the JPEG thumbnail extracted by the video worker.',
  })
  @ApiResponse({ status: 200, description: 'JPEG thumbnail image stream' })
  @ApiResponse({
    status: 403,
    description: 'Video is not READY and caller is not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video or thumbnail not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    description: 'Object storage error',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getThumbnail(
    @Param('publicId') publicId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const thumb = await this.videosService.getThumbnailStream(
      publicId,
      user?.sub,
    );

    res.status(200);
    res.setHeader('Content-Type', thumb.contentType);
    if (thumb.contentLength !== undefined) {
      res.setHeader('Content-Length', String(thumb.contentLength));
    }

    res.on('close', () => {
      if (!thumb.body.destroyed) {
        thumb.body.destroy();
      }
    });
    thumb.body.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.destroy();
      }
    });
    thumb.body.pipe(res);
  }
}
