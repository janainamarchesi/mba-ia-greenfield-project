import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { AbortUploadDto } from './dto/abort-upload.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateUploadDto } from './dto/create-upload.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import type { Video } from './entities/video.entity';
import { VideosService } from './videos.service';

function toResponse(video: Video): VideoResponseDto {
  return {
    id: video.id,
    public_id: video.public_id,
    channel_id: video.channel_id,
    title: video.title,
    description: video.description,
    status: video.status,
    duration_seconds: video.duration_seconds,
    width: video.width,
    height: video.height,
    thumbnail_key: video.thumbnail_key,
    processing_error: video.processing_error,
    created_at: video.created_at,
  };
}

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post('uploads')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Open a video upload session',
    description:
      'Pre-registers a draft video and creates a multipart upload session, returning one presigned URL per part.',
  })
  @ApiResponse({
    status: 201,
    description: 'Upload session created',
    schema: {
      properties: {
        video: {
          properties: {
            id: { type: 'string', format: 'uuid' },
            public_id: { type: 'string' },
            status: { type: 'string', enum: ['draft'] },
            storage_key: { type: 'string' },
          },
        },
        upload: {
          properties: {
            upload_id: { type: 'string' },
            object_key: { type: 'string' },
            part_size: { type: 'number' },
            part_count: { type: 'number' },
            expires_at: { type: 'string', format: 'date-time' },
          },
        },
        parts: {
          type: 'array',
          items: {
            properties: {
              part_number: { type: 'number' },
              url: { type: 'string' },
            },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description: 'Declared size exceeds 10 GiB',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'Invalid multipart part plan',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  createUploadSession(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateUploadDto,
  ) {
    return this.videosService.createUploadSession(user, dto);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Verifies the stored object size and finalizes the multipart upload, moving the video to processing.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed, video moved to processing',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        public_id: { type: 'string' },
        status: { type: 'string', enum: ['processing'] },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Session already closed or expired',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'Stored object size does not match the declared size',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ) {
    return this.videosService.completeUpload(
      user,
      publicId,
      dto.upload_id,
      dto.parts,
    );
  }

  @Post(':publicId/upload/abort')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Abort a video upload',
    description: 'Aborts the multipart upload and closes the session.',
  })
  @ApiResponse({ status: 204, description: 'Upload aborted' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Session can no longer be aborted',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async abortUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: AbortUploadDto,
  ): Promise<void> {
    await this.videosService.abortUpload(user, publicId, dto.upload_id);
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get a video owned by the caller',
    description:
      'Returns the video with its processing status and extracted metadata. Owner-only.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video detail',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    const { video } = await this.videosService.findOwnedByPublicId(
      user,
      publicId,
    );
    return toResponse(video);
  }

  @Get(':publicId/stream')
  @ApiOperation({
    summary: 'Get a streaming URL for a video',
    description:
      'Returns a short-lived presigned URL the caller can load in a video element. Owner-only in this phase.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned streaming URL',
    schema: {
      properties: {
        url: { type: 'string' },
        expires_at: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready for playback',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getStreamUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<{ url: string; expires_at: Date }> {
    return this.videosService.getStreamUrl(user, publicId);
  }

  @Get(':publicId/download')
  @ApiOperation({
    summary: 'Get a download URL for a video',
    description:
      'Returns a presigned URL that responds with Content-Disposition: attachment. Owner-only in this phase.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned download URL',
    schema: {
      properties: {
        url: { type: 'string' },
        expires_at: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready for download',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<{ url: string; expires_at: Date }> {
    return this.videosService.getDownloadUrl(user, publicId);
  }
}
