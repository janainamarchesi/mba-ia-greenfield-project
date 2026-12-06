import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import type { JwtPayload } from '../auth/auth.types';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { createTestDataSource } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  FileTooLargeException,
  InvalidPartPlanException,
  UploadAlreadyCompletedException,
} from '../common/exceptions/domain.exception';
import { MAX_DECLARED_SIZE } from './dto/create-upload.dto';
import { Video } from './entities/video.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { VideosService } from './videos.service';

describe('VideosService (integration)', () => {
  let dataSource: DataSource;
  let service: VideosService;
  let storage: StorageService;
  let user: JwtPayload;
  const queue = { add: jest.fn() };

  beforeAll(async () => {
    dataSource = createTestDataSource([User, Channel, Video, VideoUpload]);
    await dataSource.initialize();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();

    storage = moduleRef.get(StorageService);

    service = new VideosService(
      dataSource.getRepository(Video),
      dataSource.getRepository(Channel),
      dataSource.getRepository(VideoUpload),
      dataSource,
      storage,
      queue as never,
    );
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    queue.add.mockReset();
    await dataSource.query('DELETE FROM "video_uploads"');
    await dataSource.query('DELETE FROM "videos"');
    await dataSource.query('DELETE FROM "channels"');
    await dataSource.query('DELETE FROM "users"');

    const userRepo = dataSource.getRepository(User);
    const channelRepo = dataSource.getRepository(Channel);
    const saved = await userRepo.save(
      userRepo.create({ email: 'vidsvc@example.com', password: 'hashed' }),
    );
    const channel = await channelRepo.save(
      channelRepo.create({
        name: 'vidsvc',
        nickname: 'vidsvc',
        user_id: saved.id,
      }),
    );
    user = { sub: saved.id, email: 'vidsvc@example.com' };
    expect(channel.id).toBeDefined();
  });

  it('should persist a draft video and its upload session in one transaction', async () => {
    const result = await service.createUploadSession(user, {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      declared_size: 1024,
      part_count: 1,
    });

    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: result.video.id });
    const upload = await dataSource
      .getRepository(VideoUpload)
      .findOneByOrFail({ video_id: video.id });

    expect(video.status).toBe('draft');
    expect(video.storage_key).toBe(`videos/${video.public_id}/source`);
    expect(upload.object_key).toBe(video.storage_key);
    expect(upload.upload_id).toBe(result.upload.upload_id);
    expect(upload.declared_size).toBe('1024');
    expect(upload.completed_at).toBeNull();
  });

  it('should derive the storage key from the generated public_id', async () => {
    const result = await service.createUploadSession(user, {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      declared_size: 1024,
      part_count: 1,
    });

    expect(result.video.storage_key).toBe(
      `videos/${result.video.public_id}/source`,
    );
    expect(result.video.public_id).toMatch(/^[0-9A-Za-z]{11}$/);
  });

  it('should reject an oversize declaration without persisting anything', async () => {
    await expect(
      service.createUploadSession(user, {
        filename: 'huge.mp4',
        content_type: 'video/mp4',
        declared_size: MAX_DECLARED_SIZE + 1,
        part_count: 1,
      }),
    ).rejects.toBeInstanceOf(FileTooLargeException);

    await expect(dataSource.getRepository(Video).count()).resolves.toBe(0);
    await expect(dataSource.getRepository(VideoUpload).count()).resolves.toBe(
      0,
    );
  });

  it('should reject an inconsistent part plan without persisting anything', async () => {
    await expect(
      service.createUploadSession(user, {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        declared_size: 10_000,
        part_size: 1000,
        part_count: 1,
      }),
    ).rejects.toBeInstanceOf(InvalidPartPlanException);

    await expect(dataSource.getRepository(Video).count()).resolves.toBe(0);
  });

  it('should register the multipart upload against the created object key', async () => {
    const result = await service.createUploadSession(user, {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      declared_size: 2048,
      part_count: 2,
      part_size: 1024,
    });

    expect(result.upload.upload_id).toBeTruthy();
    expect(result.parts).toHaveLength(2);
    expect(result.parts[0].url).toContain('partNumber=1');
    expect(result.parts[1].url).toContain('partNumber=2');
  });

  describe('completeUpload enqueueing', () => {
    async function sessionWithParts() {
      const created = await service.createUploadSession(user, {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        declared_size: 1024,
        part_count: 1,
      });
      jest.spyOn(storage, 'headObject').mockResolvedValue(1024);
      jest
        .spyOn(storage, 'completeMultipartUpload')
        .mockResolvedValue(undefined);
      return created;
    }

    it('should enqueue exactly one job keyed by the video id', async () => {
      const created = await sessionWithParts();

      await service.completeUpload(
        user,
        created.video.public_id,
        created.upload.upload_id,
        [{ part_number: 1, etag: '"etag-1"' }],
      );

      expect(queue.add).toHaveBeenCalledTimes(1);
      const [name, payload, options] = queue.add.mock.calls[0];
      expect(name).toBe('process');
      expect(payload).toEqual({
        videoId: created.video.id,
        publicId: created.video.public_id,
        objectKey: created.video.storage_key,
      });
      expect(options).toMatchObject({
        jobId: created.video.id,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      });
    });

    it('should not enqueue a second job for an already-closed session', async () => {
      const created = await sessionWithParts();
      const parts = [{ part_number: 1, etag: '"etag-1"' }];

      await service.completeUpload(
        user,
        created.video.public_id,
        created.upload.upload_id,
        parts,
      );
      await expect(
        service.completeUpload(
          user,
          created.video.public_id,
          created.upload.upload_id,
          parts,
        ),
      ).rejects.toBeInstanceOf(UploadAlreadyCompletedException);

      expect(queue.add).toHaveBeenCalledTimes(1);
    });
  });
});
