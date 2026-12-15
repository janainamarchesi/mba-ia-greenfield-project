import { randomBytes } from 'crypto';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import type { JwtPayload } from '../auth/auth.types';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import {
  createTestDataSource,
  cleanAllTables,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import {
  S3_SIGNER_CLIENT,
  createSignedUrlClient,
} from '../storage/s3-client.provider';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  FileTooLargeException,
  InvalidPartPlanException,
  UploadAlreadyCompletedException,
  UploadIncompleteException,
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
    })
      // Signed URLs target the browser-facing endpoint, which is unreachable
      // from inside the API container. Bind the signer to the internal
      // endpoint so the tests exercise real signatures end-to-end.
      .overrideProvider(S3_SIGNER_CLIENT)
      .useFactory({
        inject: [storageConfig.KEY],
        factory: (cfg: ConfigType<typeof storageConfig>) =>
          createSignedUrlClient({ ...cfg, publicEndpoint: cfg.endpoint }),
      })
      .compile();

    storage = moduleRef.get(StorageService);
    await storage.ensureBucket();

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
    await cleanAllTables(dataSource);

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
    async function sessionWithPart(
      declaredSize = 1024,
      uploadedSize = declaredSize,
    ) {
      const created = await service.createUploadSession(user, {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        declared_size: declaredSize,
        part_count: 1,
      });

      const part = created.parts[0];
      const payload = randomBytes(uploadedSize);
      const put = await fetch(part.url, { method: 'PUT', body: payload });
      expect(put.ok).toBe(true);
      const etag = put.headers.get('etag');
      expect(etag).toBeTruthy();

      return {
        created,
        payloadLength: payload.length,
        parts: [{ part_number: part.part_number, etag: etag as string }],
      };
    }

    it('should enqueue exactly one job keyed by the video id', async () => {
      const { created, payloadLength, parts } = await sessionWithPart();

      await service.completeUpload(
        user,
        created.video.public_id,
        created.upload.upload_id,
        parts,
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

      const upload = await dataSource
        .getRepository(VideoUpload)
        .findOneByOrFail({ video_id: created.video.id });
      expect(upload.completed_at).toBeInstanceOf(Date);
      expect(upload.aborted_at).toBeNull();

      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: created.video.id });
      expect(video.status).toBe('processing');

      await expect(storage.headObject(created.video.storage_key)).resolves.toBe(
        payloadLength,
      );
    });

    it('should not enqueue a second job for an already-closed session', async () => {
      const { created, parts } = await sessionWithPart();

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

    it('should close the session and delete the object when the size differs', async () => {
      const { created, parts } = await sessionWithPart(1024, 512);

      await expect(
        service.completeUpload(
          user,
          created.video.public_id,
          created.upload.upload_id,
          parts,
        ),
      ).rejects.toBeInstanceOf(UploadIncompleteException);

      const upload = await dataSource
        .getRepository(VideoUpload)
        .findOneByOrFail({ video_id: created.video.id });
      expect(upload.aborted_at).toBeInstanceOf(Date);
      expect(upload.completed_at).toBeNull();

      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: created.video.id });
      expect(video.status).toBe('draft');

      expect(queue.add).not.toHaveBeenCalled();
      await expect(
        storage.headObject(created.video.storage_key),
      ).rejects.toThrow();
    });
  });
});
