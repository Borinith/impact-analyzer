/**
 * Applies pending Drizzle migrations before the service starts.
 *
 * Uses the migrator from drizzle-orm rather than the drizzle-kit CLI: the CLI is a
 * development dependency and would have to stay in the runtime image. Running the same
 * file locally and in the container keeps one migration path instead of two that drift.
 *
 * Loads .env when present so local runs need no exported variables. A missing file is
 * expected in the container, where configuration comes from the environment; any other
 * failure is rethrown rather than swallowed.
 *
 * Idempotent: applied migrations are tracked in the database.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

try {
  process.loadEnvFile('.env');
} catch (err) {
  if (err.code !== 'ENOENT') {
    throw err;
  }
}

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error('DATABASE_URL is not set');
}

const client = postgres(url, { max: 1, password: process.env.POSTGRES_PASSWORD });
await migrate(drizzle(client), { migrationsFolder: 'drizzle' });
await client.end();
