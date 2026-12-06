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

async function tableExists(
  dataSource: DataSource,
  table: string,
): Promise<boolean> {
  const [{ exists }] = (await dataSource.query<{ exists: boolean }[]>(
    `SELECT to_regclass($1) IS NOT NULL AS exists`,
    [`public."${table}"`],
  )) as [{ exists: boolean }];
  return exists;
}

export async function cleanAllTables(dataSource: DataSource): Promise<void> {
  // One TRUNCATE ... CASCADE replaces the per-table deletes: it follows the FK
  // graph (videos/video_uploads/refresh_tokens/verification_tokens all depend
  // on users/channels), so the order between phases never matters, and it is a
  // single statement fast enough for beforeEach.
  const roots = ['users', 'channels'];
  const present: string[] = [];
  for (const table of roots) {
    if (await tableExists(dataSource, table)) present.push(`"${table}"`);
  }
  if (present.length > 0) {
    await dataSource.query(
      `TRUNCATE ${present.join(', ')} RESTART IDENTITY CASCADE`,
    );
  }
}
