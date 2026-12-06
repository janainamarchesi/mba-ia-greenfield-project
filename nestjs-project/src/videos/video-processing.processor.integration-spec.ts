import { execFileSync } from 'child_process';
import { createReadStream, statSync } from 'fs';
import { randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { StorageModule } from '../storage/storage.module';
import { createTestDataSource } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { FfmpegRunner } from './ffmpeg-runner.service';
import { VideoProcessingProcessor } from './video-processing.processor';

const ALL_ENTITIES = [User, Channel, Video, VideoUpload];

describe('VideoProcessingProcessor (integration)', () => {
  let dataSource: DataSource;
  let storage: StorageService;
  let runner: FfmpegRunner;
  let processor: VideoProcessingProcessor;
  let videoId: string;
  let publicId: string;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    storage = moduleRef.get(StorageService);
    await storage.ensureBucket();

    runner = new FfmpegRunner(storage);
    processor = new VideoProcessingProcessor(
      dataSource.getRepository(Video),
      runner,
    );
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_uploads"');
    await dataSource.query('DELETE FROM "videos"');
    await dataSource.query('DELETE FROM "channels"');
    await dataSource.query('DELETE FROM "users"');

    const userRepo = dataSource.getRepository(User);
    const channelRepo = dataSource.getRepository(Channel);
    const user = await userRepo.save(
      userRepo.create({ email: 'worker@example.com', password: 'hashed' }),
    );
    const channel = await channelRepo.save(
      channelRepo.create({
        name: 'worker',
        nickname: 'worker',
        user_id: user.id,
      }),
    );

    publicId = randomUUID().replace(/-/g, '').slice(0, 11);
    const videoRepo = dataSource.getRepository(Video);
    const video = await videoRepo.save(
      videoRepo.create({
        public_id: publicId,
        channel_id: channel.id,
        storage_key: `videos/${publicId}/source`,
        status: VideoStatus.PROCESSING,
      }),
    );
    videoId = video.id;

    // A tiny real MP4 produced with ffmpeg itself, uploaded to storage.
    const tmp = `/tmp/${randomUUID()}.mp4`;
    execFileSync('ffmpeg', [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=320x240:rate=10',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      tmp,
    ]);
    await storage.putObjectFromStream(
      `videos/${publicId}/source`,
      createReadStream(tmp),
      'video/mp4',
      statSync(tmp).size,
    );
  }, 120_000);

  it('should process a real video into ready state with metadata and thumbnail', async () => {
    const job = {
      data: {
        videoId,
        publicId,
        objectKey: `videos/${publicId}/source`,
      },
      attemptsMade: 0,
      opts: { attempts: 3 },
    };

    await processor.process(job as never);

    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: videoId });

    expect(video.status).toBe(VideoStatus.READY);
    expect(video.duration_seconds).toBeGreaterThan(0);
    expect(video.width).toBe(320);
    expect(video.height).toBe(240);
    expect(video.thumbnail_key).toBe(`videos/${publicId}/thumb.jpg`);
    expect(video.processing_error).toBeNull();

    const metadata = video.metadata as {
      streams?: { codec_name?: string }[];
    };
    expect(metadata.streams?.some((s) => s.codec_name === 'h264')).toBe(true);

    // The thumbnail really exists in storage.
    await expect(
      storage.headObject(`videos/${publicId}/thumb.jpg`),
    ).resolves.toBeGreaterThan(0);
  }, 180_000);

  it('should produce the same result when the same job is processed twice', async () => {
    const job = {
      data: { videoId, publicId, objectKey: `videos/${publicId}/source` },
      attemptsMade: 0,
      opts: { attempts: 3 },
    };

    await processor.process(job as never);
    const first = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: videoId });

    await processor.process(job as never);
    const second = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: videoId });

    expect(second.status).toBe(first.status);
    expect(second.duration_seconds).toBe(first.duration_seconds);
    expect(second.thumbnail_key).toBe(first.thumbnail_key);
  }, 240_000);
});
