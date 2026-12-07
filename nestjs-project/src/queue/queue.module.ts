import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { ConnectionOptions } from 'bullmq';
import queueConfig from '../config/queue.config';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';

export const VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1_000 },
} as const;

@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: (
        cfg: ConfigType<typeof queueConfig>,
      ): {
        connection: ConnectionOptions;
      } => ({
        connection: {
          host: cfg.redisHost,
          port: cfg.redisPort,
          // Workers hold a blocking connection; BullMQ requires this to be
          // null or the client errors out (per library-refs.md).
          maxRetriesPerRequest: null,
        },
      }),
    }),
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
