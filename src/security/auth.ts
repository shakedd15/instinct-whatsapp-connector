import type { CookieOptions, NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { AppError, recordAudit } from '../conversations/service.js';
import type { Role, Session, Store, Transaction, User, Viewer } from '../shared/types.js';
import { hash, hashPassword, newTotpSecret, safeEqual, signToken, token, verifyPassword, verifyToken, verifyTotp } from './crypto.js';

const minute = 60_000;
const sessionLifetime = 7 * 24 * 60 * minute;
const idleLifetime = 48 * 60 * minute;
const loginLifetime = 15 * minute;
const setupLifetime = 10 * minute;
const usernamePattern = /^[a-z0-9_-]{3,40}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const dummyPasswordHash = 'scrypt-v1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
let passwordOperations = 0;

interface AuthContext { viewer?: Viewer; csrfToken: string; sessionId?: string }
interface Throttle { id: string; attempts: number; expiresAt: number }
interface PendingTotp { secret: string; expiresAt: number }
interface Credentials { username: string; password: string; code?: string }

function userId(username: string): string {
  return hash(`user:${username.toLowerCase()}`);
}

function toViewer(user: User): Viewer {
  return { id: user.id, username: user.username, role: user.role };
}

function readCookie(req: Request, name: string): string | undefined {
  let value: string | undefined;
  for (const entry of (req.headers.cookie ?? '').split(';')) {
    const separator = entry.indexOf('=');
    if (separator === -1 || entry.slice(0, separator).trim() !== name) continue;
    if (value !== undefined) return undefined;
    value = entry.slice(separator + 1).trim();
  }
  return value;
}

function checkUsername(username: string): string {
  const normalized = username.trim();
  if (!usernamePattern.test(normalized)) throw new AppError('INVALID_USERNAME');
  return normalized;
}

function checkPassword(password: string): void {
  if (password.length < 14 || password.length > 256) throw new AppError('PASSWORD_LENGTH');
}

function normalizeTotpSecret(secret: string): string {
  const normalized = secret.trim().toUpperCase().replace(/=+$/, '');
  if (!/^[A-Z2-7]{16,128}$/.test(normalized)) throw new AppError('INVALID_TOTP_SECRET');
  return normalized;
}

async function withPasswordSlot<T>(work: () => Promise<T>): Promise<T> {
  if (passwordOperations >= 2) throw new AppError('LOGIN_BUSY', 503);
  passwordOperations += 1;
  try {
    return await work();
  } finally {
    passwordOperations -= 1;
  }
}

async function putUser(tx: Transaction, user: User): Promise<void> {
  await tx.put({ kind: 'user', id: user.id, scope: user.role, status: user.disabled ? 'disabled' : 'active', sortKey: user.createdAt, value: user });
}

async function putSession(tx: Transaction, session: Session): Promise<void> {
  await tx.put({ kind: 'session', id: session.id, scope: session.userId, sortKey: session.expiresAt, value: session });
}

async function removeUserSessions(tx: Transaction, id: string): Promise<void> {
  const options = { scope: id, limit: 100 };
  let sessions: Session[];
  do {
    sessions = await tx.list<Session>('session', options);
    for (const session of sessions) await tx.remove('session', session.id);
  } while (sessions.length === options.limit);
}

async function getOwner(reader: Store | Transaction, viewer: Viewer): Promise<User> {
  if (viewer.role !== 'owner') throw new AppError('OWNER_REQUIRED', 403);
  const current = await reader.get<User>('user', viewer.id);
  if (!current || current.disabled || current.role !== 'owner') throw new AppError('OWNER_REQUIRED', 403);
  return current;
}

export function createAuth({ store, config, now = Date.now }: { store: Store; config: AppConfig; now?: () => number }) {
  const contexts = new WeakMap<Request, AuthContext>();
  const secure = new URL(config.origin).protocol === 'https:';
  const sessionCookie = secure ? '__Host-session' : 'session';
  const loginCookie = secure ? '__Host-login' : 'login-csrf';
  const cookieFlags: CookieOptions = { path: '/', httpOnly: true, secure, sameSite: 'lax' };
  const ownerTotpRequired = (config.mode === 'live' && config.production) || !config.allowOwnerWithoutTotp;

  function context(req: Request): AuthContext {
    return contexts.get(req) ?? { csrfToken: '' };
  }

  function requireViewer(req: Request): Viewer {
    const viewer = context(req).viewer;
    if (!viewer) throw new AppError('AUTH_REQUIRED', 401);
    return viewer;
  }

  function requireOwner(req: Request): Viewer {
    const viewer = requireViewer(req);
    if (viewer.role !== 'owner') throw new AppError('OWNER_REQUIRED', 403);
    return viewer;
  }

  function verifyCsrf(req: Request): void {
    const origin = req.get('origin');
    const presented = req.get('x-csrf-token') ?? req.body?._csrf;
    const expected = context(req).csrfToken;
    if ((origin !== undefined && origin !== config.origin) ||
        !expected || typeof presented !== 'string' || !tokenPattern.test(presented) || !safeEqual(expected, presented)) {
      throw new AppError('CSRF_INVALID', 403);
    }
  }

  function hasUsableAccount(user: User | undefined): user is User {
    return !!user && !user.disabled && (user.role !== 'owner' || !ownerTotpRequired || !!user.totpSecret);
  }

  function activeSession(session: Session | undefined, at: number): session is Session {
    return !!session && session.expiresAt > at && session.lastSeenAt + idleLifetime > at;
  }

  async function sessionContext(cookie: string, at: number): Promise<AuthContext | undefined> {
    const raw = verifyToken(cookie, config.sessionSecret);
    if (!raw || !tokenPattern.test(raw)) return undefined;
    const id = hash(raw);
    const session = await store.get<Session>('session', id);
    if (!session) return undefined;
    const user = await store.get<User>('user', session.userId);
    if (activeSession(session, at) && hasUsableAccount(user) && at - session.lastSeenAt < 5 * minute) {
      return { viewer: toViewer(user), csrfToken: session.csrfToken, sessionId: id };
    }
    return store.transaction(async tx => {
      const current = await tx.get<Session>('session', id);
      if (!current) return undefined;
      const account = await tx.get<User>('user', current.userId);
      if (!activeSession(current, at) || !hasUsableAccount(account)) {
        await tx.remove('session', id);
        return undefined;
      }
      if (at - current.lastSeenAt >= 5 * minute) await putSession(tx, { ...current, lastSeenAt: at });
      return { viewer: toViewer(account), csrfToken: current.csrfToken, sessionId: id };
    });
  }

  function loginContext(req: Request, res: Response, at: number): AuthContext {
    const signed = readCookie(req, loginCookie);
    const raw = signed && verifyToken(signed, config.sessionSecret);
    if (raw) {
      const [created, csrfToken, extra] = raw.split('.');
      const timestamp = Number(created);
      if (extra === undefined && csrfToken && tokenPattern.test(csrfToken) &&
          Number.isSafeInteger(timestamp) && timestamp <= at && timestamp + loginLifetime > at) {
        return { csrfToken };
      }
    }
    const csrfToken = token();
    res.cookie(loginCookie, signToken(`${at}.${csrfToken}`, config.sessionSecret), { ...cookieFlags, maxAge: loginLifetime });
    return { csrfToken };
  }

  async function load(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const at = now();
      const cookie = readCookie(req, sessionCookie);
      const authenticated = cookie ? await sessionContext(cookie, at) : undefined;
      if (cookie && !authenticated) res.clearCookie(sessionCookie, cookieFlags);
      contexts.set(req, authenticated ?? loginContext(req, res, at));
    } catch (error) {
      next(error);
      return;
    }
    next();
  }

  async function reserveAttempt(id: string, at: number): Promise<Throttle> {
    return store.transaction(async tx => {
      const current = await tx.get<Throttle>('throttle', id);
      if (current && current.expiresAt > at && current.attempts >= 5) {
        throw new AppError('LOGIN_THROTTLED', 429);
      }
      for (const expired of await tx.list<Throttle>('throttle', { before: at + 1, limit: 32 })) {
        await tx.remove('throttle', expired.id);
      }
      const window = current && current.expiresAt > at ? current : { id, attempts: 0, expiresAt: at + loginLifetime };
      const attempt = { ...window, attempts: window.attempts + 1 };
      await tx.put({ kind: 'throttle', id, sortKey: attempt.expiresAt, value: attempt });
      return attempt;
    });
  }

  async function login(req: Request, res: Response, input: Credentials): Promise<void> {
    verifyCsrf(req);
    const at = now();
    const username = input.username.trim();
    const id = userId(usernamePattern.test(username) ? username : '-');
    const throttleId = hash(`login:${id}:${req.ip ?? req.socket?.remoteAddress ?? ''}`);
    const raw = token();
    const previousSession = context(req).sessionId;
    const signed = signToken(raw, config.sessionSecret);

    const signedIn = await withPasswordSlot(async () => {
      const attempt = await reserveAttempt(throttleId, at);
      const user = await store.get<User>('user', id);
      const validPassword = await verifyPassword(input.password, user?.passwordHash ?? dummyPasswordHash);
      if (!validPassword || !hasUsableAccount(user)) return undefined;

      return store.transaction(async tx => {
        const current = await tx.get<User>('user', id);
        if (!hasUsableAccount(current) || current.passwordHash !== user.passwordHash) return undefined;
        const authenticatedAt = now();
        if (current.totpSecret) {
          const step = verifyTotp(current.totpSecret, input.code?.trim() ?? '', authenticatedAt, current.lastTotpStep);
          if (step === undefined) return undefined;
          await putUser(tx, { ...current, lastTotpStep: step });
        }
        for (const expired of await tx.list<Session>('session', { before: authenticatedAt + 1, limit: 32 })) {
          await tx.remove('session', expired.id);
        }
        if (previousSession) await tx.remove('session', previousSession);
        const session: Session = {
          id: hash(raw), userId: id, csrfToken: token(), createdAt: authenticatedAt,
          expiresAt: authenticatedAt + sessionLifetime, lastSeenAt: authenticatedAt,
        };
        await putSession(tx, session);
        const currentThrottle = await tx.get<Throttle>('throttle', throttleId);
        if (currentThrottle?.expiresAt === attempt.expiresAt) await tx.remove('throttle', throttleId);
        await recordAudit(tx, id, 'session.login', session.id);
        return { viewer: toViewer(current), csrfToken: session.csrfToken, sessionId: session.id };
      });
    });

    if (!signedIn) throw new AppError('INVALID_CREDENTIALS', 401);
    res.cookie(sessionCookie, signed, { ...cookieFlags, maxAge: sessionLifetime });
    res.clearCookie(loginCookie, cookieFlags);
    contexts.set(req, signedIn);
  }

  async function logout(req: Request, res: Response): Promise<void> {
    verifyCsrf(req);
    const { viewer, sessionId } = context(req);
    if (viewer && sessionId) {
      await store.transaction(async tx => {
        await tx.remove('session', sessionId);
        await recordAudit(tx, viewer.id, 'session.logout', sessionId);
      });
    }
    res.clearCookie(sessionCookie, cookieFlags);
    res.clearCookie(loginCookie, cookieFlags);
    contexts.delete(req);
  }

  async function createUser(viewer: Viewer, input: Credentials & { role: Role }): Promise<Viewer> {
    await getOwner(store, viewer);
    if (input.role === 'owner') throw new AppError('OWNER_TOTP_REQUIRED');
    if (input.role !== 'agent') throw new AppError('INVALID_ROLE');
    const username = checkUsername(input.username);
    checkPassword(input.password);
    const id = userId(username);
    const passwordHash = await withPasswordSlot(() => hashPassword(input.password));
    return store.transaction(async tx => {
      await getOwner(tx, viewer);
      if (await tx.get('user', id)) throw new AppError('USERNAME_UNAVAILABLE', 409);
      if (await tx.count('user') >= 10) throw new AppError('USER_LIMIT', 409);
      const user: User = { id, username, role: 'agent', passwordHash, disabled: false, createdAt: now() };
      await putUser(tx, user);
      await recordAudit(tx, viewer.id, 'user.created', id);
      return toViewer(user);
    });
  }

  async function revokeUser(viewer: Viewer, id: string): Promise<void> {
    await store.transaction(async tx => {
      await getOwner(tx, viewer);
      if (viewer.id === id) throw new AppError('CANNOT_REVOKE_SELF', 409);
      const user = await tx.get<User>('user', id);
      if (!user) throw new AppError('USER_NOT_FOUND', 404);
      if (user.disabled) return;
      if (user.role === 'owner' && !(await tx.list<User>('user')).some(account => account.id !== id && account.role === 'owner' && !account.disabled)) {
        throw new AppError('CANNOT_REVOKE_LAST_OWNER', 409);
      }
      await putUser(tx, { ...user, disabled: true });
      await removeUserSessions(tx, id);
      await tx.remove('setting', `totp:${id}`);
      await recordAudit(tx, viewer.id, 'user.revoked', id);
    });
  }

  async function bootstrap(): Promise<void> {
    const demo = config.mode === 'demo';
    const requested: Array<{ username: string; password: string | undefined; role: Role; totpSecret?: string }> = demo
      ? [{ username: 'owner', password: config.demoOwnerPassword, role: 'owner' }, { username: 'agent', password: config.demoAgentPassword, role: 'agent' }]
      : [{ username: config.initialOwnerUsername, password: config.initialOwnerPassword, role: 'owner', totpSecret: config.initialOwnerTotpSecret }];

    const existing = await store.list<User>('user');
    const accounts: User[] = [];
    for (const entry of requested) {
      if (!demo && existing.some(user => user.role === 'owner')) continue;
      if (!demo && !entry.password) throw new AppError('INITIAL_OWNER_PASSWORD_REQUIRED');
      if (!entry.password) throw new AppError('DEMO_PASSWORDS_REQUIRED');
      const username = checkUsername(entry.username);
      const id = userId(username);
      if (existing.some(user => user.id === id)) {
        if (demo) continue;
        throw new AppError('USERNAME_UNAVAILABLE', 409);
      }
      const totpSecret = entry.totpSecret ? normalizeTotpSecret(entry.totpSecret) : undefined;
      if (entry.role === 'owner' && ownerTotpRequired && !totpSecret) throw new AppError('OWNER_TOTP_REQUIRED');
      checkPassword(entry.password);
      const password = entry.password;
      const passwordHash = await withPasswordSlot(() => hashPassword(password));
      accounts.push({ id, username, role: entry.role, passwordHash, disabled: false, createdAt: now(), totpSecret });
    }
    if (!accounts.length) return;
    await store.transaction(async tx => {
      const users = await tx.list<User>('user');
      if (!demo && users.some(user => user.role === 'owner')) return;
      for (const user of accounts) {
        if (await tx.get('user', user.id)) {
          if (demo) continue;
          throw new AppError('USERNAME_UNAVAILABLE', 409);
        }
        if (await tx.count('user') >= 10) throw new AppError('USER_LIMIT', 409);
        await putUser(tx, user);
        await recordAudit(tx, user.id, 'user.bootstrapped', user.id);
      }
    });
  }

  function setupView(username: string, secret: string): { secret: string; uri: string } {
    const issuer = 'Instinct Inbox';
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(username)}`;
    const query = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
    return { secret, uri: `otpauth://totp/${label}?${query}` };
  }

  async function startTotpSetup(viewer: Viewer): Promise<{ secret: string; uri: string }> {
    return store.transaction(async tx => {
      const owner = await getOwner(tx, viewer);
      if (owner.totpSecret) throw new AppError('TOTP_ALREADY_ENABLED', 409);
      const pending = { secret: newTotpSecret(), expiresAt: now() + setupLifetime };
      await tx.put({ kind: 'setting', id: `totp:${owner.id}`, value: pending });
      return setupView(owner.username, pending.secret);
    });
  }

  async function totpSetup(viewer: Viewer): Promise<{ secret: string; uri: string } | undefined> {
    const owner = await getOwner(store, viewer);
    if (owner.totpSecret) return undefined;
    const pending = await store.get<PendingTotp>('setting', `totp:${owner.id}`);
    return pending && pending.expiresAt > now() ? setupView(owner.username, pending.secret) : undefined;
  }

  async function enableTotp(viewer: Viewer, code: string): Promise<void> {
    await store.transaction(async tx => {
      const owner = await getOwner(tx, viewer);
      if (owner.totpSecret) throw new AppError('TOTP_ALREADY_ENABLED', 409);
      const id = `totp:${owner.id}`;
      const pending = await tx.get<PendingTotp>('setting', id);
      const at = now();
      if (!pending || pending.expiresAt <= at) throw new AppError('TOTP_SETUP_EXPIRED', 409);
      const step = verifyTotp(pending.secret, code.trim(), at);
      if (step === undefined) throw new AppError('INVALID_TOTP');
      await putUser(tx, { ...owner, totpSecret: pending.secret, lastTotpStep: step });
      await tx.remove('setting', id);
      await removeUserSessions(tx, owner.id);
      await recordAudit(tx, owner.id, 'user.totp_enabled', owner.id);
    });
  }

  return { load, context, requireViewer, requireOwner, verifyCsrf, login, logout, createUser, revokeUser, bootstrap, startTotpSetup, totpSetup, enableTotp };
}
