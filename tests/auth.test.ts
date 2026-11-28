import assert from 'node:assert/strict';
import test from 'node:test';
import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '../src/config.js';
import { createMemoryStore } from '../src/db/store.js';
import { createAuth } from '../src/security/auth.js';
import { hash, totp, verifyToken } from '../src/security/crypto.js';
import type { Session, User } from '../src/shared/types.js';

const origin = 'https://inbox.example';
const ownerPassword = 'owner-fixture-secret';
const agentPassword = 'agent-fixture-secret';
const configuredSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const minute = 60_000;

type Browser = ReturnType<typeof browser>;
function browser(originHeader = origin, ip = '192.0.2.1') {
  const cookies = new Map<string, string>();
  const options = new Map<string, CookieOptions>();
  const res = {
    cookie(name: string, value: string, flags: CookieOptions) {
      cookies.set(name, value);
      options.set(name, flags);
      return this;
    },
    clearCookie(name: string) {
      cookies.delete(name);
      return this;
    },
  } as unknown as Response;
  function request() {
    const cookie = [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    const headers={cookie,origin:originHeader};
    return {
      ip, headers, body: {},
      get(name: string) { return headers[name.toLowerCase() as 'cookie' | 'origin']; },
    } as unknown as Request;
  }
  return { request, res, cookies, options };
}

function fixture(overrides: Partial<AppConfig> = {}) {
  let time = 1_800_000_000_000;
  const config: AppConfig = {
    mode: 'demo', production: false, origin, port: 3000,
    encryptionKey: Buffer.alloc(32, 1),
    sessionSecret: 'fixture-cookie-signing-key-with-enough-length',
    storageBucket: 'fixture', initialOwnerUsername: 'Owner',
    allowOwnerWithoutTotp: true, demoOwnerPassword: ownerPassword, demoAgentPassword: agentPassword,
    enableWhatsApp: false, ...overrides,
  };
  const store = createMemoryStore();
  const auth = createAuth({ store, config, now: () => time });
  function advance(ms: number) { time += ms; }
  function code(secret = configuredSecret) { return totp(secret, Math.floor(time / 30_000)); }
  function load(client: Browser): Promise<Request> {
    const req = client.request();
    return new Promise((resolve, reject) => auth.load(req, client.res, (error?: unknown) => error ? reject(error) : resolve(req)));
  }
  async function submit(client: Browser, username: string, password: string, codeValue?: string) {
    const req = await load(client);
    req.body = { _csrf: auth.context(req).csrfToken };
    await auth.login(req, client.res, { username, password, code: codeValue });
    return load(client);
  }
  return { auth, store, config, load, submit, advance, code };
}

test('login enforces the pre-authentication token and configured origin', async () => {
  const { auth, load } = fixture();
  const client = browser();
  const req = await load(client);
  await assert.rejects(auth.login(req, client.res, { username: 'owner', password: ownerPassword }), { code: 'CSRF_INVALID' });
  const crossSite = browser('https://other.example');
  const crossRequest = await load(crossSite);
  crossRequest.body = { _csrf: auth.context(crossRequest).csrfToken };
  await assert.rejects(auth.login(crossRequest, crossSite.res, { username: 'owner', password: ownerPassword }), { code: 'CSRF_INVALID' });
});

test('a submitted token requires a fresh signed login cookie', async () => {
  const { auth, load, advance } = fixture();
  const client = browser();
  const first = await load(client);
  const staleToken = auth.context(first).csrfToken;
  advance(16 * minute);
  const req = await load(client);
  req.body = { _csrf: staleToken };
  await assert.rejects(auth.login(req, client.res, { username: 'owner', password: ownerPassword }), { code: 'CSRF_INVALID' });
});

test('an agent receives a protected session with an opaque cookie and no owner permissions', async () => {
  const { auth, store, config, load, submit } = fixture();
  await auth.bootstrap();
  const client = browser();
  const req = await submit(client, ' AGENT ', agentPassword);
  assert.equal(auth.requireViewer(req).role, 'agent');
  assert.throws(() => auth.requireOwner(req), { code: 'OWNER_REQUIRED' });
  await assert.rejects(auth.createUser(auth.requireViewer(req), { username: 'other', password: agentPassword, role: 'agent' }), { code: 'OWNER_REQUIRED' });
  const sessionCookie = client.cookies.get('__Host-session')!;
  const { sessionId } = auth.context(req);
  assert.equal(hash(verifyToken(sessionCookie, config.sessionSecret)!), sessionId);
  assert.equal((await store.get<Session>('session', sessionId!))?.id, sessionId);
  assert.equal(client.options.get('__Host-session')?.secure, true);
  assert.equal(client.options.get('__Host-session')?.httpOnly, true);
  assert.equal(client.options.get('__Host-session')?.sameSite, 'lax');
  assert.equal(client.cookies.has('__Host-login'), false);
  client.cookies.set('__Host-session', sessionCookie + 'x');
  const tampered = await load(client);
  assert.throws(() => auth.requireViewer(tampered), { code: 'AUTH_REQUIRED' });
});

test('authenticated mutations require the session token and logout revokes its session', async () => {
  const { auth, load, submit } = fixture();
  await auth.bootstrap();
  const client = browser();
  const req = await submit(client, 'agent', agentPassword);
  const cookie = client.cookies.get('__Host-session')!;
  req.body = { _csrf: 'fabricated' };
  await assert.rejects(auth.logout(req, client.res), { code: 'CSRF_INVALID' });
  req.body = { _csrf: auth.context(req).csrfToken };
  await auth.logout(req, client.res);
  client.cookies.set('__Host-session', cookie);
  const replay = await load(client);
  assert.throws(() => auth.requireViewer(replay), { code: 'AUTH_REQUIRED' });
});

test('owner revocation immediately cuts off the agent’s existing session', async () => {
  const { auth, store, load, submit } = fixture();
  await auth.bootstrap();
  const owner = auth.requireOwner(await submit(browser(), 'owner', ownerPassword));
  const agentBrowser = browser();
  const req = await submit(agentBrowser, 'agent', agentPassword);
  const agent = auth.requireViewer(req);
  await auth.revokeUser(owner, agent.id);
  const blocked = await load(agentBrowser);
  assert.throws(() => auth.requireViewer(blocked), { code: 'AUTH_REQUIRED' });
  assert.equal(await store.get('session', auth.context(req).sessionId!), undefined);
  assert.equal((await store.get<User>('user', agent.id))?.disabled, true);
  await assert.rejects(auth.revokeUser(owner, owner.id), { code: 'CANNOT_REVOKE_SELF' });
});

test('sessions expire after 48 hours idle or seven days of continued use', async () => {
  const { auth, load, submit, advance } = fixture();
  await auth.bootstrap();
  const active = browser();
  const idle = browser();
  await submit(active, 'agent', agentPassword);
  await submit(idle, 'agent', agentPassword);
  for (let day = 1; day < 7; day += 1) {
    advance(24 * 60 * minute);
    assert.equal(auth.requireViewer(await load(active)).username, 'agent');
  }
  const expiredIdle = await load(idle);
  assert.throws(() => auth.requireViewer(expiredIdle), { code: 'AUTH_REQUIRED' });
  advance(24 * 60 * minute);
  const expiredAbsolute = await load(active);
  assert.throws(() => auth.requireViewer(expiredAbsolute), { code: 'AUTH_REQUIRED' });
});

test('a live deployment requires an initial owner TOTP secret', async () => {
  const { auth, store } = fixture({
    mode: 'live', production: true, allowOwnerWithoutTotp: false, initialOwnerPassword: ownerPassword,
  });
  await assert.rejects(auth.bootstrap(), { code: 'OWNER_TOTP_REQUIRED' });
  assert.equal(await store.count('user'), 0);
});

test('an empty live deployment cannot silently skip initial owner creation',async()=>{
  const {auth}=fixture({mode:'live',production:true,initialOwnerPassword:undefined,initialOwnerTotpSecret:configuredSecret,allowOwnerWithoutTotp:false});
  await assert.rejects(auth.bootstrap(),{code:'INITIAL_OWNER_PASSWORD_REQUIRED'});
});

test('live owners must prove TOTP and only one concurrent login can consume a time step', async () => {
  const { auth, submit, code, advance } = fixture({
    mode: 'live', production: true, allowOwnerWithoutTotp: false,
    initialOwnerPassword: ownerPassword, initialOwnerTotpSecret: configuredSecret,
  });
  await auth.bootstrap();
  await assert.rejects(submit(browser(), 'owner', ownerPassword), { code: 'INVALID_CREDENTIALS' });
  const acceptedCode = code();
  const results = await Promise.allSettled([
    submit(browser(origin, '192.0.2.2'), 'owner', ownerPassword, acceptedCode),
    submit(browser(origin, '192.0.2.3'), 'owner', ownerPassword, acceptedCode),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const failure = results.find(result => result.status === 'rejected');
  assert.equal(failure?.reason.code, 'INVALID_CREDENTIALS');
  advance(30_000);
  assert.equal(auth.requireOwner(await submit(browser(), 'owner', ownerPassword, code())).role, 'owner');
});

test('enrolling TOTP revokes current sessions and consumes the enrollment time step', async () => {
  const { auth, load, submit, code, advance } = fixture();
  await auth.bootstrap();
  const client = browser();
  const owner = auth.requireOwner(await submit(client, 'owner', ownerPassword));
  const setup = await auth.startTotpSetup(owner);
  assert.match(setup.uri, /^otpauth:\/\/totp\//);
  await assert.rejects(auth.enableTotp(owner, 'wrong'), { code: 'INVALID_TOTP' });
  await auth.enableTotp(owner, code(setup.secret));
  const revoked = await load(client);
  assert.throws(() => auth.requireViewer(revoked), { code: 'AUTH_REQUIRED' });
  await assert.rejects(submit(client, 'owner', ownerPassword, code(setup.secret)), { code: 'INVALID_CREDENTIALS' });
  advance(30_000);
  assert.equal(auth.requireOwner(await submit(client, 'owner', ownerPassword, code(setup.secret))).id, owner.id);
  await assert.rejects(auth.startTotpSetup(owner), { code: 'TOTP_ALREADY_ENABLED' });
});

test('five failures lock a username and IP pair for 15 minutes with a generic error', async () => {
  const { auth, submit, advance } = fixture();
  await auth.bootstrap();
  const client = browser();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(submit(client, 'agent', 'incorrect-password'), { code: 'INVALID_CREDENTIALS' });
  }
  await assert.rejects(submit(client, ' AGENT ', agentPassword), { code: 'LOGIN_THROTTLED', status: 429 });
  assert.equal(auth.requireViewer(await submit(browser(origin, '192.0.2.2'), 'agent', agentPassword)).role, 'agent');
  advance(15 * minute);
  assert.equal(auth.requireViewer(await submit(client, 'agent', agentPassword)).role, 'agent');
});

test('owner-only user creation permits an agent and rejects privilege escalation', async () => {
  const { auth, submit } = fixture();
  await auth.bootstrap();
  const owner = auth.requireOwner(await submit(browser(), 'owner', ownerPassword));
  await assert.rejects(auth.createUser(owner, { username: 'second-owner', password: agentPassword, role: 'owner' }), { code: 'OWNER_TOTP_REQUIRED' });
  const created = await auth.createUser(owner, { username: 'Second-Agent', password: agentPassword, role: 'agent' });
  assert.deepEqual(auth.requireViewer(await submit(browser(), 'second-agent', agentPassword)), created);
  await assert.rejects(auth.createUser(owner, { username: 'second-agent', password: agentPassword, role: 'agent' }), { code: 'USERNAME_UNAVAILABLE' });
});
