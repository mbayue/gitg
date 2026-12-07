import { defineConfig } from 'drizzle-kit';

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://gitg:gitg@localhost:5432/gitg';

export default defineConfig({
  dialect: 'postgresql',
  schema: './server/db/schema.ts',
  out: './server/db/migrations',
  dbCredentials: {
    url: databaseUrl,
  },
  strict: true,
  verbose: true,
  // pg-boss owns the `pgboss` schema; never diff or drop it from Drizzle.
  schemaFilter: ['public'],
});
