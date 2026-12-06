import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Video } from './entities/video.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { VideosModule } from './videos.module';

describe('VideosModule', () => {
  it('should compile with TypeOrmModule.forFeature wiring', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [VideosModule],
    })
      .overrideProvider(getRepositoryToken(Video))
      .useValue({})
      .overrideProvider(getRepositoryToken(VideoUpload))
      .useValue({})
      .compile();

    expect(moduleRef.get(getRepositoryToken(Video))).toBeDefined();
    expect(moduleRef.get(getRepositoryToken(VideoUpload))).toBeDefined();
  });
});
