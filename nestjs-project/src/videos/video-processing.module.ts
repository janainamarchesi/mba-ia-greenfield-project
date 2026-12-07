import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StorageModule } from '../storage/storage.module';
import { Video } from './entities/video.entity';
import { FfmpegRunner } from './ffmpeg-runner.service';
import { VideoProcessingProcessor } from './video-processing.processor';

@Module({
  imports: [TypeOrmModule.forFeature([Video]), StorageModule],
  providers: [FfmpegRunner, VideoProcessingProcessor],
})
export class VideoProcessingModule {}
