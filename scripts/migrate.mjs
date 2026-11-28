import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIGRATION_DIRECTORY = new URL('../migrations/', import.meta.url);
const MIGRATION_LOCK = 418940265;

class MigrationError extends Error {}

export function databaseOptions(databaseUrl, caBase64) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new MigrationError('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || url.pathname.length < 2) {
    throw new MigrationError('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  // The URL parser in pg can replace the entire TLS options object with these parameters.
  for (const parameter of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert']) {
    url.searchParams.delete(parameter);
  }

  const ssl = { rejectUnauthorized: true };
  if (caBase64) {
    const ca = Buffer.from(caBase64, 'base64').toString('utf8');
    if (!ca.includes('-----BEGIN CERTIFICATE-----') || !ca.includes('-----END CERTIFICATE-----')) {
      throw new MigrationError('DATABASE_CA_BASE64 must contain a base64-encoded PEM certificate.');
    }
    ssl.ca = ca;
  }

  return { connectionString: url.toString(), ssl, connectionTimeoutMillis: 10_000 };
}

async function readMigrations() {
  const filenames = (await readdir(MIGRATION_DIRECTORY)).filter((name) => name.endsWith('.sql')).sort();
  if (filenames.length === 0) throw new MigrationError('No SQL migrations were found.');
  if (filenames.some((name) => !/^\d{3}_[a-z][a-z0-9_]*\.sql$/.test(name))) {
    throw new MigrationError('Migration files must follow the NNN_name.sql naming convention.');
  }

  return Promise.all(filenames.map(async (name) => {
    const contents = await readFile(new URL(name, MIGRATION_DIRECTORY));
    return { name, sql: contents.toString('utf8'), checksum: createHash('sha256').update(contents).digest('hex') };
  }));
}

export async function applyMigrations(client, migrations) {
  const applied = [];
  for (const { name, checksum, sql } of migrations) {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '30s'");
      await client.query("SET LOCAL statement_timeout = '120s'");
      await client.query('SELECT pg_catalog.pg_advisory_xact_lock($1::bigint)', [MIGRATION_LOCK]);
      await client.query('CREATE SCHEMA IF NOT EXISTS instinct_internal');
      await client.query('REVOKE ALL ON SCHEMA instinct_internal FROM PUBLIC');
      await client.query(`CREATE TABLE IF NOT EXISTS instinct_internal.schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

      const result = await client.query('SELECT checksum FROM instinct_internal.schema_migrations WHERE name = $1', [name]);
      const existing = result.rows[0];
      if (existing && existing.checksum !== checksum) throw new MigrationError(`Checksum mismatch for ${name}. Restore the applied file and add a new migration.`);
      if (!existing) {
        await client.query(sql);
        await client.query('INSERT INTO instinct_internal.schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
      }
      await client.query('COMMIT');
      if (!existing) applied.push(name);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error instanceof MigrationError) throw error;
      const sqlState = typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? ` (SQLSTATE ${error.code})` : '';
      throw new MigrationError(`Migration ${name} did not complete${sqlState}.`);
    }
  }
  return applied;
}

async function main() {
  const config = databaseOptions(process.env.DATABASE_URL, process.env.DATABASE_CA_BASE64);
  const migrations = await readMigrations();
  const { default: pg } = await import('pg');
  const client = new pg.Client(config);
  try {
    await client.connect();
    const applied = await applyMigrations(client, migrations);
    for (const name of applied) console.log(`Applied migration ${name}.`);
    if (applied.length === 0) console.log('Database migrations are up to date.');
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof MigrationError ? error.message : 'Database migration failed. Check connectivity, TLS, and privileges.');
    process.exitCode = 1;
  }
}
