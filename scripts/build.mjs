import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
await mkdir('dist/public', { recursive: true });
await build({ entryPoints: ['src/server.ts'], bundle: true, platform: 'node', target: 'node24', format: 'esm', packages: 'external', outfile: 'dist/server.js', jsx: 'automatic' });
await build({ entryPoints: ['src/web/client.tsx'], bundle: true, platform: 'browser', target: 'es2022', format: 'esm', outfile: 'dist/public/app.js', jsx: 'automatic', minify: true });
await copyFile('src/web/app.css', 'dist/public/app.css');
console.log('Built server and React assets.');
