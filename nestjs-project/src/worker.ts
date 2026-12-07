import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import databaseConfig from './config/database.config';
import queueConfig from './config/queue.config';
import storageConfig from './config/storage.config';
import { Channel } from './channels/entities/channel.entity';
import { User } from './users/entities/user.entity';
import { Video } from './videos/entities/video.entity';
import { VideoUpload } from './videos/entities/video-upload.entity';
import { QueueModule } from './queue/queue.module';
import { VideoProcessingModule } from './videos/video-processing.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, queueConfig, storageConfig],
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: (cfg: ConfigType<typeof databaseConfig>) => ({
        type: 'postgres' as const,
        host: cfg.host,
        port: cfg.port,
        username: cfg.username,
        password: cfg.password,
        database: cfg.name,
        // Video relates to Channel and VideoUpload; Channel relates to User.
        // TypeORM needs the whole relation graph even though the worker only
        // writes Video rows.
        entities: [Video, VideoUpload, Channel, User],
        synchronize: false,
      }),
    }),
    QueueModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule {}

/**
 * Worker-only bootstrap: no HTTP listener, no controllers. It connects to the
 * database and Redis, registers the video-processing consumer, and drains
 * active jobs on shutdown via the lifecycle hooks BullMQ installs.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ['log', 'warn', 'error'],
  });

  app.enableShutdownHooks();

  const configService = app.get(ConfigService);
  const env = configService.get<string>('NODE_ENV') ?? 'development';

  console.log(`video worker started (NODE_ENV=${env})`);
}

void bootstrap();
