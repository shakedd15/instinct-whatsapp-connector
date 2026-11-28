import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

type DeployOptions = {
  hook: string;
  revision?: string;
  serviceUrl?: string;
};
type DeployDependencies = {
  request: typeof fetch;
  wait?: (milliseconds: number) => Promise<void>;
};

const deployModule = pathToFileURL(resolve('scripts/deploy.mjs')).href;
const { deploy }: { deploy: (options: DeployOptions, dependencies: DeployDependencies) => Promise<void> } =
  await import(deployModule);

type Migration = { name: string; sql: string; checksum: string };
type MigrationClient = { query: (sql: string, parameters?: string[]) => Promise<{ rows: Array<{ checksum: string }> }> };
type DatabaseOptions = { connectionString: string; ssl: { rejectUnauthorized: boolean; ca?: string } };
const migrateModule = pathToFileURL(resolve('scripts/migrate.mjs')).href;
const { applyMigrations, databaseOptions }: {
  applyMigrations: (client: MigrationClient, migrations: Migration[]) => Promise<string[]>;
  databaseOptions: (databaseUrl?: string, caBase64?: string) => DatabaseOptions;
} = await import(migrateModule);

const hook = 'https://api.render.com/deploy/srv-test?key=hook-secret-test';
const revision = 'a1b2c3d4'.repeat(5);

test('rejects unsafe deployment hook URLs before making a request', async () => {
  const requests: string[] = [];
  const request: typeof fetch = async (input) => {
    requests.push(String(input));
    return new Response(null, { status: 202 });
  };
  const invalidUrls = [
    '',
    'http://api.render.com/deploy/srv-test?key=hook-secret-test',
    'https://api.render.com.evil.example/deploy/srv-test?key=hook-secret-test',
    'https://api.render.com:9999/deploy/srv-test?key=hook-secret-test',
    'https://person:password@api.render.com/deploy/srv-test?key=hook-secret-test',
    'https://api.render.com/not-a-hook?key=hook-secret-test',
    'https://api.render.com/deploy/srv-test',
  ];

  for (const invalidHook of invalidUrls) {
    await assert.rejects(deploy({ hook: invalidHook, revision }, { request }), /^Error: Invalid Render deploy hook\.$/);
  }
  assert.deepEqual(requests, []);
});

test('validates the health URL before triggering a production deploy', async () => {
  let requested = false;
  const request: typeof fetch = async () => {
    requested = true;
    return new Response(null, { status: 202 });
  };

  await assert.rejects(deploy({ hook, revision, serviceUrl: 'http://service.example' }, { request }), /Invalid Render service URL/);
  assert.equal(requested, false);
});

test('posts the exact tested revision with redirects blocked and a request deadline', async () => {
  const requests: Array<{ url: string; options?: RequestInit }> = [];
  const request: typeof fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(null, { status: 202 });
  };

  await deploy({ hook, revision }, { request });

  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, `${hook}&ref=${revision}`);
  assert.equal(requests[0]?.options?.method, 'POST');
  assert.equal(requests[0]?.options?.redirect, 'error');
  assert.ok(requests[0]?.options?.signal instanceof AbortSignal);
});

test('skips health verification and hides network details when the trigger fails', async () => {
  let requests = 0;
  const request: typeof fetch = async () => {
    requests += 1;
    throw new Error(`Network error from ${hook}`);
  };

  await assert.rejects(deploy({ hook, revision, serviceUrl: 'https://service.example' }, { request }), (error) => {
    assert.match(String(error), /Render deploy hook request failed/);
    assert.doesNotMatch(String(error), /hook-secret-test/);
    assert.equal((error as Error).cause, undefined);
    return true;
  });
  assert.equal(requests, 1);
});

test('hides the response body from a rejected Render trigger', async () => {
  const request: typeof fetch = async () => new Response(hook, { status: 403 });

  await assert.rejects(deploy({ hook, revision }, { request }), /^Error: Render deploy hook rejected the request \(HTTP 403\)\.$/);
});

test('retries the public health check separately from the deployment trigger', async () => {
  const requests: string[] = [];
  let waits = 0;
  const request: typeof fetch = async (url, options) => {
    requests.push(`${options?.method} ${String(url)}`);
    return new Response(null, { status: requests.length === 2 ? 503 : 200 });
  };

  await deploy({ hook, revision, serviceUrl: 'https://service.example/' }, { request, wait: async () => { waits += 1; } });

  assert.deepEqual(requests, [
    `POST ${hook}&ref=${revision}`,
    'GET https://service.example/healthz',
    'GET https://service.example/healthz',
  ]);
  assert.equal(waits, 1);
});

test('gives up after a bounded number of failed health probes', async () => {
  let probes = 0;
  let waits = 0;
  const request: typeof fetch = async (_url, options) => {
    if (options?.method === 'POST') return new Response(null, { status: 202 });
    probes += 1;
    throw new Error('temporary request failure');
  };

  await assert.rejects(deploy({ hook, revision, serviceUrl: 'https://service.example' }, {
    request,
    wait: async () => { waits += 1; },
  }), /did not return a successful response/);

  assert.equal(probes, 24);
  assert.equal(waits, 23);
});

const firstMigration = {
  name: '001_initial.sql',
  sql: 'CREATE TABLE example (value text);',
  checksum: 'e44920db9ea1dc005457074d01ad59fe44f3eddbfa9d395685a2e369464ad501c',
};

test('database options preserve credentials and prevent URL parameters from weakening TLS', () => {
  const options = databaseOptions('postgresql://postgres:abc%40def@db.example/postgres?sslmode=disable&sslrootcert=/tmp/example');
  assert.equal(options.connectionString, 'postgresql://postgres:abc%40def@db.example/postgres');
  assert.deepEqual(options.ssl, { rejectUnauthorized: true });
});

test('migration applies the SQL and records its checksum in the same advisory-locked transaction', async () => {
  const queries: Array<{ sql: string; parameters?: string[] }> = [];
  const client: MigrationClient = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      return { rows: [] };
    },
  };

  assert.deepEqual(await applyMigrations(client, [firstMigration]), ['001_initial.sql']);

  const statements = queries.map(({ sql }) => sql);
  const lock = statements.findIndex((sql) => sql.includes('pg_advisory_xact_lock'));
  const migration = statements.indexOf(firstMigration.sql);
  const insert = statements.findIndex((sql) => sql.startsWith('INSERT INTO'));
  assert.equal(statements[0], 'BEGIN');
  assert.ok(lock > 0 && migration > lock && insert > migration);
  assert.deepEqual(queries[insert]?.parameters, ['001_initial.sql', firstMigration.checksum]);
  assert.equal(statements.at(-1), 'COMMIT');
});

test('migration rolls back and skips altered SQL when its saved checksum differs', async () => {
  const statements: string[] = [];
  const client: MigrationClient = {
    async query(sql) {
      statements.push(sql);
      return { rows: sql.startsWith('SELECT checksum') ? [{ checksum: 'older-checksum' }] : [] };
    },
  };

  await assert.rejects(applyMigrations(client, [firstMigration]), /Checksum mismatch for 001_initial\.sql/);

  assert.ok(!statements.includes(firstMigration.sql));
  assert.equal(statements.at(-1), 'ROLLBACK');
});
