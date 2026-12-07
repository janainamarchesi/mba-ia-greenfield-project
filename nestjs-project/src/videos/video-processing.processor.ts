import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.module';
import { Video, VideoStatus } from './entities/video.entity';
import { FfmpegRunner } from './ffmpeg-runner.service';

export interface VideoProcessingJob {
  videoId: string;
  publicId: string;
  objectKey: string;
}

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly ffmpeg: FfmpegRunner,
  ) {
    super();
  }

  async process(job: Job<VideoProcessingJob>): Promise<void> {
    const { videoId, publicId, objectKey } = job.data;
    try {
      const info = await this.ffmpeg.probeMetadata(objectKey);

      const thumbnailKey = `videos/${publicId}/thumb.jpg`;
      await this.ffmpeg.generateThumbnail(objectKey, thumbnailKey);

      await this.videoRepository.update(
        { id: videoId },
        {
          duration_seconds:
            info.durationSeconds === null
              ? null
              : Math.round(info.durationSeconds),
          width: info.width,
          height: info.height,
          thumbnail_key: thumbnailKey,
          metadata: info.metadata as never,
          status: VideoStatus.READY,
          processing_error: null,
        },
      );
      this.logger.log(`video ${publicId} processed`);
    } catch (error) {
      await this.recordFailure(job, videoId, error);
      throw error;
    }
  }

  /**
   * Records the failure only once the last retry has been exhausted, so a
   * transient FFmpeg error does not mark the video failed mid-retry.
   */
  private async recordFailure(
    job: Job<VideoProcessingJob>,
    videoId: string,
    error: unknown,
  ): Promise<void> {
    const attemptsMade = job.attemptsMade + 1;
    const maxAttempts = job.opts.attempts ?? 1;
    if (attemptsMade < maxAttempts) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    await this.videoRepository.update(
      { id: videoId },
      { status: VideoStatus.FAILED, processing_error: message },
    );
  }
}
