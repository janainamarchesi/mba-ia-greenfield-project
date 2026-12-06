import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import {
  createS3Client,
  createSignedUrlClient,
  S3_CLIENT,
  S3_SIGNER_CLIENT,
} from './s3-client.provider';
import { StorageService } from './storage.service';

@Module({
  imports: [ConfigModule.forFeature(storageConfig)],
  providers: [
    {
      provide: S3_CLIENT,
      inject: [storageConfig.KEY],
      useFactory: (cfg: ConfigType<typeof storageConfig>) =>
        createS3Client(cfg),
    },
    {
      provide: S3_SIGNER_CLIENT,
      inject: [storageConfig.KEY],
      useFactory: (cfg: ConfigType<typeof storageConfig>) =>
        createSignedUrlClient(cfg),
    },
    StorageService,
  ],
  exports: [StorageService],
})
export class StorageModule {}
