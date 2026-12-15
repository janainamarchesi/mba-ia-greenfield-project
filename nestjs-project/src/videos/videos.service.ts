import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import type { JwtPayload } from '../auth/auth.types';
import {
  FileTooLargeException,
  InvalidPartPlanException,
  UploadAlreadyCompletedException,
  UploadExpiredException,
  UploadIncompleteException,
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.module';
import { StorageService } from '../storage/storage.service';
import {
  DEFAULT_PART_SIZE,
  MAX_DECLARED_SIZE,
  MAX_PART_COUNT,
} from './dto/create-upload.dto';
import type { CreateUploadDto } from './dto/create-upload.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { generatePublicId } from './public-id.util';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_PUBLIC_ID_ATTEMPTS = 3;
const PART_URL_TTL_SECONDS = 86_400;
const SESSION_TTL_SECONDS = 86_400;
const DELIVERY_TTL_SECONDS = 3_600;

export interface UploadPartUrlDto {
  part_number: number;
  url: string;
}

export interface CreateUploadSessionResult {
  video: {
    id: string;
    public_id: string;
    status: VideoStatus;
    storage_key: string;
  };
  upload: {
    upload_id: string;
    object_key: string;
    part_size: number;
    part_count: number;
    expires_at: Date;
  };
  parts: UploadPartUrlDto[];
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channelRepository: Repository<Channel>,
    @InjectRepository(VideoUpload)
    private readonly videoUploadRepository: Repository<VideoUpload>,
    private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue,
  ) {}

  async createUploadSession(
    user: JwtPayload,
    dto: CreateUploadDto,
  ): Promise<CreateUploadSessionResult> {
    const partSize = dto.part_size ?? DEFAULT_PART_SIZE;
    this.assertSizeAndPartPlan(dto.declared_size, partSize, dto.part_count);

    const channel = await this.channelRepository.findOneByOrFail({
      user_id: user.sub,
    });

    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);

    const { video, upload } = await this.persistSession(
      channel.id,
      dto,
      partSize,
      expiresAt,
    );

    const multipart = await this.storage.createMultipartUpload(
      video.storage_key,
      dto.content_type,
    );
    const uploadId = multipart.UploadId;
    if (!uploadId) {
      throw new Error('storage did not return an UploadId');
    }

    upload.upload_id = uploadId;
    await this.dataSource.manager.save(VideoUpload, upload);

    const parts = await Promise.all(
      Array.from({ length: dto.part_count }, (_, i) =>
        this.storage.signUploadPart(
          video.storage_key,
          uploadId,
          i + 1,
          PART_URL_TTL_SECONDS,
        ),
      ),
    );

    return {
      video: {
        id: video.id,
        public_id: video.public_id,
        status: video.status,
        storage_key: video.storage_key,
      },
      upload: {
        upload_id: uploadId,
        object_key: upload.object_key,
        part_size: partSize,
        part_count: upload.part_count,
        expires_at: upload.expires_at,
      },
      parts: parts.map((p) => ({ part_number: p.partNumber, url: p.url })),
    };
  }

  /** Validates the size cap and part plan; throws before any persistence. */
  assertSizeAndPartPlan(
    declaredSize: number,
    partSize: number,
    partCount: number,
  ): void {
    if (declaredSize > MAX_DECLARED_SIZE) {
      throw new FileTooLargeException();
    }
    if (partCount > MAX_PART_COUNT || partCount < 1) {
      throw new InvalidPartPlanException();
    }
    const covered = partSize * partCount;
    const uncovered = partSize * (partCount - 1);
    const consistent = declaredSize > uncovered && declaredSize <= covered;
    if (!consistent) {
      throw new InvalidPartPlanException();
    }
  }

  /**
   * Returns the caller's video by public id, or throws VIDEO_NOT_FOUND.
   * Used by every owner-scoped video endpoint.
   */
  async findOwnedByPublicId(
    user: JwtPayload,
    publicId: string,
  ): Promise<{ video: Video; channel: Channel }> {
    const channel = await this.channelRepository.findOneBy({
      user_id: user.sub,
    });
    if (!channel) {
      throw new VideoNotFoundException();
    }
    const video = await this.videoRepository.findOneBy({
      public_id: publicId,
      channel_id: channel.id,
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return { video, channel };
  }

  /**
   * Finalizes a multipart upload. The object only exists after
   * `CompleteMultipartUpload`, so completion runs first and the stored size is
   * verified afterwards against the declared size. A mismatch closes the
   * session, discards the object and fails with `UPLOAD_INCOMPLETE`; a match
   * marks the session completed, moves the video to `processing` and enqueues
   * the processing job.
   */
  async completeUpload(
    user: JwtPayload,
    publicId: string,
    uploadId: string,
    parts: { part_number: number; etag: string }[],
  ): Promise<{ id: string; public_id: string; status: VideoStatus }> {
    const { video } = await this.findOwnedByPublicId(user, publicId);
    const upload = await this.requireOpenSession(video.id, uploadId);

    await this.storage.completeMultipartUpload(
      video.storage_key,
      uploadId,
      parts.map((p) => ({ PartNumber: p.part_number, ETag: p.etag })),
    );

    const storedSize = await this.storage.headObject(video.storage_key);
    if (storedSize !== Number(upload.declared_size)) {
      upload.aborted_at = new Date();
      await this.videoUploadRepository.save(upload);
      await this.storage.deleteObject(video.storage_key);
      throw new UploadIncompleteException();
    }

    upload.completed_at = new Date();
    video.status = VideoStatus.PROCESSING;
    await this.dataSource.transaction(async (manager) => {
      await manager.save(VideoUpload, upload);
      await manager.save(Video, video);
    });

    await this.processingQueue.add(
      'process',
      {
        videoId: video.id,
        publicId: video.public_id,
        objectKey: video.storage_key,
      },
      { ...VIDEO_JOB_OPTIONS, jobId: video.id },
    );

    return {
      id: video.id,
      public_id: video.public_id,
      status: video.status,
    };
  }

  /** Aborts an open multipart upload and marks the session aborted. */
  async abortUpload(
    user: JwtPayload,
    publicId: string,
    uploadId: string,
  ): Promise<void> {
    const { video } = await this.findOwnedByPublicId(user, publicId);
    const upload = await this.requireOpenSession(video.id, uploadId);

    await this.storage.abortMultipartUpload(video.storage_key, uploadId);

    upload.aborted_at = new Date();
    await this.videoUploadRepository.save(upload);
  }

  /**
   * Issues a presigned URL for streaming. Owner-only in this phase; anonymous
   * playback arrives with the public/unlisted visibility model in Phase 04/05.
   */
  async getStreamUrl(
    user: JwtPayload,
    publicId: string,
  ): Promise<{ url: string; expires_at: Date }> {
    const { video } = await this.findOwnedByPublicId(user, publicId);
    this.assertReady(video);

    const expiresAt = new Date(Date.now() + DELIVERY_TTL_SECONDS * 1000);
    const url = await this.storage.signGetUrl(
      video.storage_key,
      DELIVERY_TTL_SECONDS,
    );
    return { url, expires_at: expiresAt };
  }

  /**
   * Issues a presigned URL that downloads the file as an attachment. The
   * disposition is embedded in the signature, so the browser receives
   * `Content-Disposition: attachment` without any client-side handling.
   */
  async getDownloadUrl(
    user: JwtPayload,
    publicId: string,
  ): Promise<{ url: string; expires_at: Date }> {
    const { video } = await this.findOwnedByPublicId(user, publicId);
    this.assertReady(video);

    const filename = video.title ?? video.public_id;
    const expiresAt = new Date(Date.now() + DELIVERY_TTL_SECONDS * 1000);
    const url = await this.storage.signGetUrl(
      video.storage_key,
      DELIVERY_TTL_SECONDS,
      { disposition: `attachment; filename="${filename}"` },
    );
    return { url, expires_at: expiresAt };
  }

  private assertReady(video: Video): void {
    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException();
    }
  }

  /** Resolves an upload session that is still open, or throws. */
  private async requireOpenSession(
    videoId: string,
    uploadId: string,
  ): Promise<VideoUpload> {
    const upload = await this.videoUploadRepository.findOneBy({
      video_id: videoId,
      upload_id: uploadId,
    });
    if (!upload) {
      throw new VideoNotFoundException();
    }
    if (upload.completed_at !== null || upload.aborted_at !== null) {
      throw new UploadAlreadyCompletedException();
    }
    if (upload.expires_at.getTime() < Date.now()) {
      throw new UploadExpiredException();
    }
    return upload;
  }

  private async persistSession(
    channelId: string,
    dto: CreateUploadDto,
    partSize: number,
    expiresAt: Date,
  ): Promise<{ video: Video; upload: VideoUpload }> {
    for (let attempt = 1; attempt <= MAX_PUBLIC_ID_ATTEMPTS; attempt++) {
      const publicId = generatePublicId();
      const storageKey = `videos/${publicId}/source`;
      try {
        return await this.dataSource.transaction(async (manager) => {
          const video = await manager.save(
            manager.create(Video, {
              public_id: publicId,
              channel_id: channelId,
              status: VideoStatus.DRAFT,
              storage_key: storageKey,
            }),
          );
          const upload = await manager.save(
            manager.create(VideoUpload, {
              video_id: video.id,
              upload_id: '',
              object_key: storageKey,
              declared_size: String(dto.declared_size),
              part_size: partSize,
              part_count: dto.part_count,
              expires_at: expiresAt,
            }),
          );
          return { video, upload };
        });
      } catch (err) {
        if (
          err instanceof QueryFailedError &&
          (err as QueryFailedError & { code?: string }).code ===
            PG_UNIQUE_VIOLATION &&
          attempt < MAX_PUBLIC_ID_ATTEMPTS
        ) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Could not allocate a unique public_id');
  }
}
