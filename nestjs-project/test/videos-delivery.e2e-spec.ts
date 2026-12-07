import * as crypto from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { StorageService } from '../src/storage/storage.service';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_EMAIL = 'delivery@example.com';
const PUBLIC_ID = 'DLVvideo001';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';

describe('Video delivery endpoints (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let jwt: JwtService;
  let storage: StorageService;
  let ownerToken: string;
  let otherToken: string;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    jwt = moduleFixture.get(JwtService);
    storage = moduleFixture.get(StorageService);
    moduleFixture
      .get<ThrottlerStorageService>(ThrottlerStorage)
      .storage.clear();

    jest
      .spyOn(storage, 'signGetUrl')
      .mockImplementation(
        (_key: string, _ttl: number, options?: { disposition?: string }) =>
          Promise.resolve(
            options?.disposition
              ? `https://signed/download?disposition=${encodeURIComponent(options.disposition)}`
              : 'https://signed/stream',
          ),
      );
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    (storage.signGetUrl as jest.Mock).mockClear();
    await dataSource.query('DELETE FROM "video_uploads"');
    await dataSource.query('DELETE FROM "videos"');
    await dataSource.query('DELETE FROM "refresh_tokens"');
    await dataSource.query('DELETE FROM "verification_tokens"');
    await dataSource.query('DELETE FROM "channels"');
    await dataSource.query('DELETE FROM "users"');

    await dataSource.query(
      `INSERT INTO "users" (id, email, password, is_confirmed) VALUES ($1,$2,$3,true)`,
      [OWNER_ID, OWNER_EMAIL, 'hashed'],
    );
    await dataSource.query(
      `INSERT INTO "channels" (id, name, nickname, user_id) VALUES ($1,$2,$3,$4)`,
      [CHANNEL_ID, 'delivery', 'delivery', OWNER_ID],
    );

    ownerToken = await jwt.signAsync({
      sub: OWNER_ID,
      email: OWNER_EMAIL,
      jti: crypto.randomUUID(),
    });
    otherToken = await jwt.signAsync({
      sub: OTHER_ID,
      email: 'other@example.com',
      jti: crypto.randomUUID(),
    });
  });

  async function seedVideo(overrides: Partial<Video> = {}): Promise<Video> {
    const repo = dataSource.getRepository(Video);
    return repo.save(
      repo.create({
        public_id: PUBLIC_ID,
        channel_id: CHANNEL_ID,
        storage_key: `videos/${PUBLIC_ID}/source`,
        status: VideoStatus.READY,
        ...overrides,
      }),
    );
  }

  it('returns a stream URL for a ready video', async () => {
    await seedVideo();

    const res = await request(app.getHttpServer())
      .get(`/videos/${PUBLIC_ID}/stream`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    expect(res.body.url).toBe('https://signed/stream');
    expect(res.body.expires_at).toBeDefined();
    expect(storage.signGetUrl).toHaveBeenCalledWith(
      `videos/${PUBLIC_ID}/source`,
      3600,
    );
  });

  it('returns a download URL carrying the attachment disposition', async () => {
    await seedVideo({ title: 'My Clip' });

    const res = await request(app.getHttpServer())
      .get(`/videos/${PUBLIC_ID}/download`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    expect(res.body.url).toContain('disposition=');
    expect(res.body.url).toContain('attachment');
    expect(storage.signGetUrl).toHaveBeenCalledWith(
      `videos/${PUBLIC_ID}/source`,
      3600,
      { disposition: 'attachment; filename="My Clip"' },
    );
  });

  it('returns 409 VIDEO_NOT_READY for a video still processing', async () => {
    await seedVideo({ status: VideoStatus.PROCESSING });

    const res = await request(app.getHttpServer())
      .get(`/videos/${PUBLIC_ID}/stream`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(409);
    expect(res.body.error).toBe('VIDEO_NOT_READY');
  });

  it('returns 409 VIDEO_NOT_READY for download of a failed video', async () => {
    await seedVideo({ status: VideoStatus.FAILED });

    const res = await request(app.getHttpServer())
      .get(`/videos/${PUBLIC_ID}/download`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(409);
    expect(res.body.error).toBe('VIDEO_NOT_READY');
  });

  it('returns 404 for another user', async () => {
    await seedVideo();

    const res = await request(app.getHttpServer())
      .get(`/videos/${PUBLIC_ID}/stream`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);
    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });

  it('returns 401 without a token', async () => {
    await seedVideo();

    await request(app.getHttpServer())
      .get(`/videos/${PUBLIC_ID}/stream`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/videos/${PUBLIC_ID}/download`)
      .expect(401);
  });
});
