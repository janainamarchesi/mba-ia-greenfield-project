import { DataSource, Repository } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { User } from '../../users/entities/user.entity';
import {
  createTestDataSource,
  cleanAllTables,
} from '../../test/create-test-data-source';
import { generatePublicId } from '../public-id.util';
import { Video, VideoStatus } from './video.entity';
import { VideoUpload } from './video-upload.entity';

const ALL_ENTITIES = [User, Channel, Video, VideoUpload];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channelRepository: Repository<Channel>;
  let userRepository: Repository<User>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
    channelRepository = dataSource.getRepository(Channel);
    userRepository = dataSource.getRepository(User);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const n = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `vid_${n}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `channel-${n}`,
        nickname: `vid_${n}`,
        user_id: user.id,
      }),
    );
  }

  async function createVideo(channelId: string): Promise<Video> {
    return videoRepository.save(
      videoRepository.create({
        public_id: generatePublicId(),
        channel_id: channelId,
        storage_key: 'videos/x/source',
      }),
    );
  }

  it('should default status to draft and leave processing fields null', async () => {
    const channel = await createChannel();
    const video = await createVideo(channel.id);

    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.duration_seconds).toBeNull();
    expect(video.width).toBeNull();
    expect(video.height).toBeNull();
    expect(video.thumbnail_key).toBeNull();
    expect(video.processing_error).toBeNull();
    expect(video.metadata).toBeNull();
    expect(video.title).toBeNull();
  });

  it('should populate timestamps automatically', async () => {
    const channel = await createChannel();
    const video = await createVideo(channel.id);

    expect(video.created_at).toBeInstanceOf(Date);
    expect(video.updated_at).toBeInstanceOf(Date);
  });

  it('should enforce uniqueness on public_id', async () => {
    const channel = await createChannel();
    const publicId = generatePublicId();

    await videoRepository.save(
      videoRepository.create({
        public_id: publicId,
        channel_id: channel.id,
        storage_key: 'videos/a/source',
      }),
    );

    await expect(
      videoRepository.save(
        videoRepository.create({
          public_id: publicId,
          channel_id: channel.id,
          storage_key: 'videos/b/source',
        }),
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it('should reject a status outside the enum', async () => {
    const channel = await createChannel();

    await expect(
      dataSource.query(
        `INSERT INTO "videos" ("public_id","channel_id","status","storage_key") VALUES ($1,$2,$3,$4)`,
        [generatePublicId(), channel.id, 'archived', 'videos/c/source'],
      ),
    ).rejects.toThrow();
  });

  it('should store and read the metadata jsonb column', async () => {
    const channel = await createChannel();
    const video = await createVideo(channel.id);
    video.metadata = { codec: 'h264', bit_rate: '1200000' };
    video.duration_seconds = 42;
    video.width = 1920;
    video.height = 1080;
    video.thumbnail_key = 'videos/x/thumb.jpg';
    await videoRepository.save(video);

    const reloaded = await videoRepository.findOneByOrFail({ id: video.id });
    expect(reloaded.metadata).toEqual({ codec: 'h264', bit_rate: '1200000' });
    expect(reloaded.duration_seconds).toBe(42);
    expect(reloaded.width).toBe(1920);
    expect(reloaded.height).toBe(1080);
    expect(reloaded.thumbnail_key).toBe('videos/x/thumb.jpg');
  });
});
