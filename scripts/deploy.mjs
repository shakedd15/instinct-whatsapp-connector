import { resolve } from 'node:path';
import { setTimeout as waitBetweenProbes } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const REQUEST_TIMEOUT_MS = 8_000;
const HEALTH_INTERVAL_MS = 10_000;
const HEALTH_ATTEMPTS = 24;

function getHookUrl(hook, revision) {
  const invalidHook = 'Invalid Render deploy hook.';
  let url;
  try {
    url = new URL(hook);
  } catch {
    throw new Error(invalidHook);
  }

  if (
    url.origin !== 'https://api.render.com' || url.username || url.password || url.hash ||
    !/^\/deploy\/srv-[a-z0-9-]+$/.test(url.pathname) ||
    !url.searchParams.get('key') || [...url.searchParams.keys()].join() !== 'key'
  ) {
    throw new Error(invalidHook);
  }

  if (revision) {
    if (!/^[a-f0-9]{40}$/i.test(revision)) throw new Error('Invalid Git revision.');
    url.searchParams.set('ref', revision);
  }
  return url;
}

function getHealthUrl(serviceUrl) {
  let url;
  try {
    url = new URL(serviceUrl);
  } catch {
    throw new Error('Invalid Render service URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Invalid Render service URL.');
  }
  return new URL('/healthz', url);
}

async function requestStatus(request, url, method) {
  const response = await request(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  void response.body?.cancel().catch(() => {});
  return response.status;
}

export async function deploy(
  { hook, revision, serviceUrl },
  { request = globalThis.fetch, wait = waitBetweenProbes } = {},
) {
  const hookUrl = getHookUrl(hook, revision);
  const healthUrl = serviceUrl ? getHealthUrl(serviceUrl) : undefined;
  let triggerStatus;
  try {
    triggerStatus = await requestStatus(request, hookUrl, 'POST');
  } catch {
    throw new Error('Render deploy hook request failed. Check Render Events before retrying.');
  }
  if (triggerStatus < 200 || triggerStatus >= 300) {
    throw new Error(`Render deploy hook rejected the request (HTTP ${triggerStatus}).`);
  }
  if (!healthUrl) return;

  for (let attempt = 0; attempt < HEALTH_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await wait(HEALTH_INTERVAL_MS);
    try {
      const healthStatus = await requestStatus(request, healthUrl, 'GET');
      if (healthStatus >= 200 && healthStatus < 300) return;
    } catch {
      // A sleeping or starting instance can briefly fail to answer.
    }
  }
  throw new Error('Render accepted the deploy request, but /healthz did not return a successful response. Check Render Events.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const serviceUrl = process.env.RENDER_SERVICE_URL;
    await deploy({ hook: process.env.RENDER_DEPLOY_HOOK, revision: process.env.GITHUB_SHA, serviceUrl });
    console.log(serviceUrl ? 'Render accepted the deploy request and /healthz is reachable.' : 'Render accepted the deploy request.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Render deployment failed.');
    process.exitCode = 1;
  }
}
