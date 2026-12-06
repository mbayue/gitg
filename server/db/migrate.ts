import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from './client';

export interface RunMigrationsOptions {
  readonly migrationsFolder?: string;
}

const DEFAULT_MIGRATIONS_FOLDER = join(import.meta.dir, 'migrations');

export async function runMigrations(
  databaseUrl: string,
  options: RunMigrationsOptions = {},
): Promise<void> {
  const database = createDatabase(databaseUrl);

  try {
    await migrate(database.db, {
      migrationsFolder: options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER,
    });
  } finally {
    await database.close();
  }
}
