import { DataSource } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { CreateUsersAndChannels1775687773260 } from './migrations/1775687773260-CreateUsersAndChannels';
import { CreateAuthTokens1777579850478 } from './migrations/1777579850478-CreateAuthTokens';
import { CreateVideos1796558677371 } from './migrations/1796558677371-CreateVideos';
import { Video } from '../videos/entities/video.entity';
import { VideoUpload } from '../videos/entities/video-upload.entity';
import { createTestDataSource } from '../test/create-test-data-source';

const MANAGED_TABLES = [
  'users',
  'channels',
  'refresh_tokens',
  'verification_tokens',
  'videos',
  'video_uploads',
];

describe('Database migrations (integration)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken, Video, VideoUpload],
      {
        synchronize: false,
        migrations: [
          CreateUsersAndChannels1775687773260,
          CreateVideos1796558677371,
          // Listed last so the revert test still targets the token tables.
          CreateAuthTokens1777579850478,
        ],
      },
    );

    await dataSource.initialize();

    // Sequential DDL: concurrent DROP TABLE statements on the same schema
    // deadlock once enough tables depend on each other (Phase 03 added two).
    for (const table of [...MANAGED_TABLES, 'migrations']) {
      await dataSource.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    }

    // DROP TABLE does not remove enum types — they are independent objects.
    // Without this, a prior `migration:run` leaves the type behind and the
    // second migration's CREATE TYPE fails with "type already exists".
    await dataSource.query(
      `DROP TYPE IF EXISTS "public"."verification_tokens_type_enum" CASCADE`,
    );
    await dataSource.query(
      `DROP TYPE IF EXISTS "public"."videos_status_enum" CASCADE`,
    );
  });

  afterAll(async () => {
    // The second test reverts the newest migration, leaving the Phase 03 tables
    // missing. Re-apply so the shared DB is fully migrated when the e2e suites
    // (which rely on migrations, not synchronize) run afterwards.
    await dataSource.runMigrations();
    await dataSource.destroy();
  });

  it('should apply all migrations and create every managed table', async () => {
    const ranMigrations = await dataSource.runMigrations();

    expect(ranMigrations).toHaveLength(3);

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    );
    const tableNames = result.map((r) => r.table_name);
    expect(tableNames).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
      'video_uploads',
      'videos',
    ]);
  });

  it('should revert the last migration and remove the video tables', async () => {
    // TypeORM orders migrations by timestamp, so the newest one is CreateVideos.
    await dataSource.undoLastMigration();

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [['videos', 'video_uploads']],
    );
    expect(result).toHaveLength(0);
  });
});
