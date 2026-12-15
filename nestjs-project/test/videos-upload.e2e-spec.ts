import * as crypto from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import storageConfig from '../src/config/storage.config';
import {
  S3_SIGNER_CLIENT,
  createSignedUrlClient,
} from '../src/storage/s3-client.provider';
import { StorageService } from '../src/storage/storage.service';

const TEN_GIB = 10 * 1024 * 1024 * 1024;

function makeUser(): { userId: string; channelId: string; email: string } {
  const id = '11111111-1111-4111-8111-111111111111';
  return {
    userId: id,
    channelId: '22222222-2222-4222-8222-222222222222',
    email: 'uploader@example.com',
  };
}

describe('Videos upload (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let jwt: JwtService;
  let storage: StorageService;
  let accessToken: string;
  const ids = makeUser();

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Signed URLs target the browser-facing endpoint, which is unreachable
      // from inside the API container. Bind the signer to the internal
      // endpoint so the suite uploads parts to the real MinIO.
      .overrideProvider(S3_SIGNER_CLIENT)
      .useFactory({
        inject: [storageConfig.KEY],
        factory: (cfg: ConfigType<typeof storageConfig>) =>
          createSignedUrlClient({ ...cfg, publicEndpoint: cfg.endpoint }),
      })
      .compile();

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

    const throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    throttlerStorage.storage.clear();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_uploads"');
    await dataSource.query('DELETE FROM "videos"');
    await dataSource.query('DELETE FROM "refresh_tokens"');
    await dataSource.query('DELETE FROM "verification_tokens"');
    await dataSource.query('DELETE FROM "channels"');
    await dataSource.query('DELETE FROM "users"');

    await dataSource.query(
      `INSERT INTO "users" (id, email, password, is_confirmed) VALUES ($1,$2,$3,true)`,
      [ids.userId, ids.email, 'hashed'],
    );
    await dataSource.query(
      `INSERT INTO "channels" (id, name, nickname, user_id) VALUES ($1,$2,$3,$4)`,
      [ids.channelId, 'uploader', 'uploader', ids.userId],
    );

    accessToken = await jwt.signAsync({
      sub: ids.userId,
      email: ids.email,
      jti: crypto.randomUUID(),
    });
  });

  const validBody = () => ({
    filename: 'clip.mp4',
    content_type: 'video/mp4',
    declared_size: 1024,
    part_count: 1,
  });

  async function createSession(): Promise<{
    publicId: string;
    uploadId: string;
    parts: { part_number: number; url: string }[];
  }> {
    const res = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(validBody())
      .expect(201);
    return {
      publicId: res.body.video.public_id as string,
      uploadId: res.body.upload.upload_id as string,
      parts: res.body.parts as { part_number: number; url: string }[],
    };
  }

  async function uploadPart(url: string, size = 1024): Promise<string> {
    const put = await fetch(url, { method: 'PUT', body: Buffer.alloc(size) });
    expect(put.ok).toBe(true);
    const etag = put.headers.get('etag');
    expect(etag).toBeTruthy();
    return etag as string;
  }

  it('creates a session with 201 and returns parts', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(validBody())
      .expect(201);

    expect(res.body.video.public_id).toHaveLength(11);
    expect(res.body.video.status).toBe('draft');
    expect(res.body.upload.upload_id).toBeTruthy();
    expect(res.body.parts).toHaveLength(1);
    expect(res.body.parts[0].part_number).toBe(1);
    expect(res.body.parts[0].url).toContain('partNumber=1');
  });

  it('rejects an upload session without a token', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos/uploads')
      .send(validBody())
      .expect(401);
    // The global JwtAuthGuard raises Nest's UnauthorizedException, so the
    // envelope carries the HTTP status name rather than a domain error code.
    expect(res.body.statusCode).toBe(401);
  });

  it('rejects a declared size above 10 GiB', async () => {
    // The DTO's @Max bound fires first, surfacing as a validation error. The
    // FILE_TOO_LARGE domain code is the service-level guard behind it and is
    // covered by the VideosService unit tests.
    const res = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ ...validBody(), declared_size: TEN_GIB + 1 })
      .expect(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  it('accepts a declared size exactly at the 10 GiB ceiling', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        filename: 'big.mp4',
        content_type: 'video/mp4',
        declared_size: TEN_GIB,
        part_size: 64 * 1024 * 1024,
        part_count: 160,
      })
      .expect(201);
    expect(res.body.video.status).toBe('draft');
  });

  it('rejects a part plan that does not cover the declared size with 422', async () => {
    // part_size is at the DTO floor (5 MiB) but one part cannot cover 10 GiB —
    // this passes field validation and fails the service's coverage rule.
    const res = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        declared_size: 10 * 1024 * 1024 * 1024,
        part_size: 5 * 1024 * 1024,
        part_count: 16,
      })
      .expect(422);
    expect(res.body.error).toBe('INVALID_PART_PLAN');
  });

  it('completes an upload with 202 and moves the video to processing', async () => {
    const { publicId, uploadId, parts } = await createSession();
    const etag = await uploadPart(parts[0].url);

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        upload_id: uploadId,
        parts: [{ part_number: 1, etag }],
      })
      .expect(202);

    expect(res.body.status).toBe('processing');
    expect(res.body.public_id).toBe(publicId);
  });

  it('rejects completion with 422 when the stored size differs from the declared size', async () => {
    const { publicId, uploadId, parts } = await createSession();
    const etag = await uploadPart(parts[0].url, 512);

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        upload_id: uploadId,
        parts: [{ part_number: 1, etag }],
      })
      .expect(422);

    expect(res.body.error).toBe('UPLOAD_INCOMPLETE');

    const rows = await dataSource.query(
      'SELECT status FROM "videos" WHERE public_id = $1',
      [publicId],
    );
    expect(rows[0].status).toBe('draft');

    await expect(
      storage.headObject(`videos/${publicId}/source`),
    ).rejects.toThrow();
  });

  it('rejects completion after the session expired with 409', async () => {
    const { publicId, uploadId } = await createSession();
    await dataSource.query(
      `UPDATE "video_uploads" SET expires_at = now() - interval '1 hour'`,
    );

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        upload_id: uploadId,
        parts: [{ part_number: 1, etag: '"etag-1"' }],
      })
      .expect(409);
    expect(res.body.error).toBe('UPLOAD_EXPIRED');
  });

  it('aborts an upload with 204 and refuses later completion', async () => {
    const { publicId, uploadId } = await createSession();

    await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/abort`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ upload_id: uploadId })
      .expect(204);

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        upload_id: uploadId,
        parts: [{ part_number: 1, etag: '"etag-1"' }],
      })
      .expect(409);
    expect(res.body.error).toBe('UPLOAD_ALREADY_COMPLETED');
  });

  it('returns 404 for a video owned by someone else', async () => {
    const { publicId, uploadId } = await createSession();
    const otherToken = await jwt.signAsync({
      sub: '33333333-3333-4333-8333-333333333333',
      email: 'other@example.com',
      jti: crypto.randomUUID(),
    });

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({
        upload_id: uploadId,
        parts: [{ part_number: 1, etag: '"etag-1"' }],
      })
      .expect(404);
    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });
});
