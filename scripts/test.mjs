import { build } from 'esbuild';
import { readdir, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
async function discover(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => entry.isDirectory() ? discover(path.join(directory, entry.name)) : entry.name.endsWith('.test.ts') ? [path.join(directory, entry.name)] : []));
  return nested.flat();
}
const tests = await discover('tests');
if (!tests.length) throw new Error('No tests found.');
await mkdir('.test-build', { recursive: true });
await build({ entryPoints: tests, bundle: true, platform: 'node', target: 'node24', format: 'esm', packages: 'external', outdir: '.test-build', outbase: 'tests', outExtension: { '.js': '.mjs' }, jsx: 'automatic' });
const files = tests.map(file => path.join('.test-build', path.relative('tests', file)).replace(/\.ts$/, '.mjs'));
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test', APP_MODE: 'demo' } });
process.exitCode = result.status ?? 1;
