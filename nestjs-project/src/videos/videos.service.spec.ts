import { QueryFailedError, type DataSource } from 'typeorm';
import type { JwtPayload } from '../auth/auth.types';
import {
  FileTooLargeException,
  InvalidPartPlanException,
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import type { StorageService } from '../storage/storage.service';
import { CreateUploadDto, MAX_DECLARED_SIZE } from './dto/create-upload.dto';
import { VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideosService } from './videos.service';

jest.mock('./public-id.util', () => ({
  generatePublicId: jest.fn(),
}));

const mockedGenerate = generatePublicId as jest.MockedFunction<
  typeof generatePublicId
>;

function makeManager() {
  return {
    create: jest.fn((_entity: unknown, plain: object) => plain),
    save: jest.fn(async (entity: object) => ({
      id: 'generated-id',
      ...entity,
    })),
  };
}

function makeDataSource(manager: ReturnType<typeof makeManager>) {
  return {
    transaction: jest.fn((cb: (m: unknown) => Promise<unknown>) => cb(manager)),
    manager: { save: jest.fn(async (_e: unknown, plain: object) => plain) },
  };
}

function makeStorage() {
  return {
    createMultipartUpload: jest
      .fn()
      .mockResolvedValue({ UploadId: 'upload-1' }),
    signUploadPart: jest
      .fn()
      .mockImplementation((_k: string, _u: string, n: number) =>
        Promise.resolve({ partNumber: n, url: `https://signed/${n}` }),
      ),
  } as unknown as StorageService;
}

const user: JwtPayload = { sub: 'user-1', email: 'a@example.com' };

function baseDto(overrides: Partial<CreateUploadDto> = {}): CreateUploadDto {
  return {
    filename: 'clip.mp4',
    content_type: 'video/mp4',
    declared_size: 1000,
    part_count: 1,
    ...overrides,
  };
}

describe('VideosService', () => {
  let manager: ReturnType<typeof makeManager>;
  let dataSource: ReturnType<typeof makeDataSource>;
  let storage: StorageService;
  let service: VideosService;

  beforeEach(() => {
    mockedGenerate.mockReset().mockReturnValue('abcdefghijk');
    manager = makeManager();
    dataSource = makeDataSource(manager);
    storage = makeStorage();
    const channelRepo = {
      findOneByOrFail: jest.fn().mockResolvedValue({ id: 'channel-1' }),
    };
    service = new VideosService(
      {} as never,
      channelRepo as never,
      { findOneBy: jest.fn() } as never,
      dataSource as unknown as DataSource,
      storage,
      { add: jest.fn() } as never,
    );
  });

  describe('size and part-plan validation', () => {
    it('should throw FILE_TOO_LARGE above 10 GiB without touching the DB', async () => {
      await expect(
        service.createUploadSession(
          user,
          baseDto({ declared_size: MAX_DECLARED_SIZE + 1 }),
        ),
      ).rejects.toBeInstanceOf(FileTooLargeException);

      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should throw INVALID_PART_PLAN when part_count exceeds 10,000', async () => {
      await expect(
        service.createUploadSession(user, baseDto({ part_count: 10_001 })),
      ).rejects.toBeInstanceOf(InvalidPartPlanException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('should throw INVALID_PART_PLAN when the plan does not cover the size', async () => {
      await expect(
        service.createUploadSession(
          user,
          baseDto({ declared_size: 10_000, part_size: 500, part_count: 1 }),
        ),
      ).rejects.toBeInstanceOf(InvalidPartPlanException);
    });

    it('should accept a plan where declared_size sits inside the last part', async () => {
      const result = await service.createUploadSession(
        user,
        baseDto({ declared_size: 1000, part_count: 1 }),
      );
      expect(result.parts).toHaveLength(1);
    });
  });

  describe('findOwnedByPublicId', () => {
    let channelFindOneBy: jest.Mock;
    let videoFindOneBy: jest.Mock;

    beforeEach(() => {
      channelFindOneBy = jest.fn().mockResolvedValue({ id: 'channel-1' });
      videoFindOneBy = jest.fn();
      service = new VideosService(
        { findOneBy: videoFindOneBy } as never,
        { findOneBy: channelFindOneBy } as never,
        { findOneBy: jest.fn() } as never,
        dataSource as unknown as DataSource,
        storage,
        { add: jest.fn() } as never,
      );
    });

    it('should return the video when it belongs to the caller', async () => {
      const video = { id: 'v1', public_id: 'abc', status: 'ready' };
      videoFindOneBy.mockResolvedValue(video);

      const result = await service.findOwnedByPublicId(user, 'abc');

      expect(videoFindOneBy).toHaveBeenCalledWith({
        public_id: 'abc',
        channel_id: 'channel-1',
      });
      expect(result.video).toBe(video);
    });

    it('should throw VIDEO_NOT_FOUND when the channel is absent', async () => {
      channelFindOneBy.mockResolvedValue(null);

      await expect(
        service.findOwnedByPublicId(user, 'abc'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should throw VIDEO_NOT_FOUND when the video belongs to someone else', async () => {
      videoFindOneBy.mockResolvedValue(null);

      await expect(
        service.findOwnedByPublicId(user, 'abc'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('delivery URLs', () => {
    let videoFindOneBy: jest.Mock;
    let channelFindOneBy: jest.Mock;
    let signGetUrl: jest.Mock;

    beforeEach(() => {
      channelFindOneBy = jest.fn().mockResolvedValue({ id: 'channel-1' });
      videoFindOneBy = jest.fn();
      signGetUrl = jest.fn().mockResolvedValue('https://signed');
      service = new VideosService(
        { findOneBy: videoFindOneBy } as never,
        { findOneBy: channelFindOneBy } as never,
        { findOneBy: jest.fn() } as never,
        dataSource as unknown as DataSource,
        { signGetUrl } as never,
        { add: jest.fn() } as never,
      );
    });

    const readyVideo = {
      id: 'v1',
      public_id: 'abc',
      storage_key: 'videos/abc/source',
      status: 'ready',
      title: 'My Clip',
    };

    it('should return a signed stream URL with a 3600s TTL', async () => {
      videoFindOneBy.mockResolvedValue(readyVideo);

      const result = await service.getStreamUrl(user, 'abc');

      expect(signGetUrl).toHaveBeenCalledWith('videos/abc/source', 3600);
      expect(result.url).toBe('https://signed');
      expect(result.expires_at.getTime()).toBeGreaterThan(Date.now());
    });

    it('should embed an attachment disposition for download', async () => {
      videoFindOneBy.mockResolvedValue(readyVideo);

      await service.getDownloadUrl(user, 'abc');

      expect(signGetUrl).toHaveBeenCalledWith('videos/abc/source', 3600, {
        disposition: 'attachment; filename="My Clip"',
      });
    });

    it('should fall back to the public id when the video has no title', async () => {
      videoFindOneBy.mockResolvedValue({ ...readyVideo, title: null });

      await service.getDownloadUrl(user, 'abc');

      expect(signGetUrl).toHaveBeenCalledWith('videos/abc/source', 3600, {
        disposition: 'attachment; filename="abc"',
      });
    });

    it('should throw VIDEO_NOT_READY for a draft video', async () => {
      videoFindOneBy.mockResolvedValue({ ...readyVideo, status: 'draft' });

      await expect(service.getStreamUrl(user, 'abc')).rejects.toBeInstanceOf(
        VideoNotReadyException,
      );
      expect(signGetUrl).not.toHaveBeenCalled();
    });

    it('should throw VIDEO_NOT_READY for a failed video', async () => {
      videoFindOneBy.mockResolvedValue({ ...readyVideo, status: 'failed' });

      await expect(service.getDownloadUrl(user, 'abc')).rejects.toBeInstanceOf(
        VideoNotReadyException,
      );
    });

    it('should throw VIDEO_NOT_FOUND when the owner check fails', async () => {
      videoFindOneBy.mockResolvedValue(null);

      await expect(service.getStreamUrl(user, 'abc')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
    });
  });

  describe('session creation', () => {
    it('should persist a draft video with storage_key derived from public_id', async () => {
      const result = await service.createUploadSession(user, baseDto());

      expect(result.video.public_id).toBe('abcdefghijk');
      expect(result.video.status).toBe(VideoStatus.DRAFT);
      expect(result.video.storage_key).toBe('videos/abcdefghijk/source');
      expect(result.upload.object_key).toBe('videos/abcdefghijk/source');
    });

    it('should create the multipart upload with the storage key', async () => {
      await service.createUploadSession(user, baseDto());

      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        'videos/abcdefghijk/source',
        'video/mp4',
      );
    });

    it('should sign one part URL per declared part', async () => {
      const result = await service.createUploadSession(
        user,
        baseDto({ declared_size: 10_000, part_count: 3, part_size: 4_000 }),
      );

      expect(result.parts).toEqual([
        { part_number: 1, url: 'https://signed/1' },
        { part_number: 2, url: 'https://signed/2' },
        { part_number: 3, url: 'https://signed/3' },
      ]);
    });

    it('should retry public_id generation after a unique violation', async () => {
      mockedGenerate
        .mockReturnValueOnce('duplicateid')
        .mockReturnValueOnce('freshid0000');
      manager.save.mockImplementationOnce(async () => {
        const err = new QueryFailedError(
          'INSERT',
          [],
          new Error(),
        ) as QueryFailedError & { code?: string };
        err.code = '23505';
        throw err;
      });

      const result = await service.createUploadSession(user, baseDto());

      expect(result.video.public_id).toBe('freshid0000');
      expect(dataSource.transaction).toHaveBeenCalledTimes(2);
    });

    it('should give up after 3 failed public_id attempts', async () => {
      manager.save.mockRejectedValue(
        Object.assign(new QueryFailedError('INSERT', [], new Error()), {
          code: '23505',
        }),
      );

      await expect(
        service.createUploadSession(user, baseDto()),
      ).rejects.toBeInstanceOf(QueryFailedError);
      expect(dataSource.transaction).toHaveBeenCalledTimes(3);
    });

    it('should rethrow a non-unique database error', async () => {
      manager.save.mockRejectedValueOnce(new Error('boom'));

      await expect(
        service.createUploadSession(user, baseDto()),
      ).rejects.toThrow('boom');
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });
  });
});
