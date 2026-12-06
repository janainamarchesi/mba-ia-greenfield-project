import { DataSource, Repository } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { User } from '../../users/entities/user.entity';
import {
  createTestDataSource,
  cleanAllTables,
} from '../../test/create-test-data-source';
import { generatePublicId } from '../public-id.util';
import { Video } from './video.entity';
import { VideoUpload } from './video-upload.entity';

const ALL_ENTITIES = [User, Channel, Video, VideoUpload];

describe('VideoUpload entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let uploadRepository: Repository<VideoUpload>;
  let channelRepository: Repository<Channel>;
  let userRepository: Repository<User>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
    uploadRepository = dataSource.getRepository(VideoUpload);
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
  async function createVideo(): Promise<Video> {
    const n = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `upl_${n}@example.com`,
        password: 'hashed',
      }),
    );
    const channel = await channelRepository.save(
      channelRepository.create({
        name: `channel-${n}`,
        nickname: `upl_${n}`,
        user_id: user.id,
      }),
    );
    return videoRepository.save(
      videoRepository.create({
        public_id: generatePublicId(),
        channel_id: channel.id,
        storage_key: 'videos/x/source',
      }),
    );
  }

  async function createUpload(videoId: string): Promise<VideoUpload> {
    return uploadRepository.save(
      uploadRepository.create({
        video_id: videoId,
        upload_id: 'upload-abc',
        object_key: 'videos/x/source',
        declared_size: '1048576',
        part_size: 67108864,
        part_count: 1,
        expires_at: new Date(Date.now() + 86400_000),
      }),
    );
  }

  it('should link the upload to its video', async () => {
    const video = await createVideo();
    const upload = await createUpload(video.id);

    expect(upload.video_id).toBe(video.id);
    expect(upload.completed_at).toBeNull();
    expect(upload.aborted_at).toBeNull();
    expect(upload.created_at).toBeInstanceOf(Date);
  });

  it('should read bigint declared_size without loss for a 10 GiB value', async () => {
    const video = await createVideo();
    const upload = await uploadRepository.save(
      uploadRepository.create({
        video_id: video.id,
        upload_id: 'upload-big',
        object_key: 'videos/x/source',
        declared_size: '10737418240',
        part_size: 67108864,
        part_count: 160,
        expires_at: new Date(),
      }),
    );

    const reloaded = await uploadRepository.findOneByOrFail({ id: upload.id });
    expect(reloaded.declared_size).toBe('10737418240');
  });

  it('should reject an upload referencing a non-existent video', async () => {
    await expect(
      createUpload('00000000-0000-4000-8000-000000000000'),
    ).rejects.toThrow(/foreign key|violates/i);
  });

  it('should have an index usable for the expired-session sweep', async () => {
    const rows = await dataSource.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'video_uploads'`,
    );
    const names = rows.map((r: { indexname: string }) => r.indexname);

    const defs = await Promise.all(
      names.map(async (name: string) => {
        const [row] = await dataSource.query(
          `SELECT indexdef FROM pg_indexes WHERE indexname = $1`,
          [name],
        );
        return row.indexdef as string;
      }),
    );
    expect(defs.some((d) => d.includes('(expires_at)'))).toBe(true);
    expect(defs.some((d) => d.includes('(video_id)'))).toBe(true);
    expect(defs.some((d) => d.includes('(upload_id)'))).toBe(true);
  });
});
