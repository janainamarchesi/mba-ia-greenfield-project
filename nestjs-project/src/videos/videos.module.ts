import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from './entities/video.entity';
import { VideoUpload } from './entities/video-upload.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Video, VideoUpload])],
  exports: [TypeOrmModule],
})
export class VideosModule {}
