import { DataSource, EntitySchema, MigrationInterface } from 'typeorm';

interface TestDataSourceOptions {
  synchronize?: boolean;
  migrations?: (new () => MigrationInterface)[];
}

type EntityClass = new (...args: unknown[]) => unknown;

export function createTestDataSource(
  entities: (EntityClass | string | EntitySchema)[],
  options: TestDataSourceOptions = {},
): DataSource {
  const { synchronize = true, migrations } = options;
  return new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST ?? 'db',
    port: Number(process.env.DB_PORT ?? 5432),
    username: process.env.DB_USERNAME ?? 'streamtube',
    password: process.env.DB_PASSWORD ?? 'streamtube',
    database: process.env.DB_DATABASE ?? 'streamtube',
    entities,
    synchronize,
    ...(migrations !== undefined && { migrations, migrationsRun: false }),
  });
}

async function deleteIfTableExists(
  dataSource: DataSource,
  table: string,
): Promise<void> {
  const [{ exists }] = (await dataSource.query<{ exists: boolean }[]>(
    `SELECT to_regclass($1) IS NOT NULL AS exists`,
    [`public."${table}"`],
  )) as [{ exists: boolean }];
  if (exists) {
    await dataSource.query(`DELETE FROM "${table}"`);
  }
}

export async function cleanAllTables(dataSource: DataSource): Promise<void> {
  // Phase 03 tables reference channels, so they must be cleared first.
  // deleteIfTableExists keeps the helper usable from suites that only have
  // the Phase 02 schema (no videos/video_uploads tables yet).
  await deleteIfTableExists(dataSource, 'video_uploads');
  await deleteIfTableExists(dataSource, 'videos');
  await dataSource.query('DELETE FROM "refresh_tokens"');
  await dataSource.query('DELETE FROM "verification_tokens"');
  await dataSource.query('DELETE FROM "channels"');
  await dataSource.query('DELETE FROM "users"');
}
