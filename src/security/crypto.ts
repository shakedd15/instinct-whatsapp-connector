import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export function encryptionKey(encoded: string): Buffer {
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) throw new Error('APP_ENCRYPTION_KEY must contain 32 random bytes in base64.');
  return key;
}
export function encryptJson(value: unknown, key: Buffer, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), bytes.toString('base64url')].join('.');
}
export function decryptJson<T>(encoded: string, key: Buffer, context: string): T {
  const parts = encoded.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('INVALID_ENCRYPTED_VALUE');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1]!, 'base64url'));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(parts[2]!, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(parts[3]!, 'base64url')), decipher.final()]).toString('utf8')) as T;
}
export const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
export const token = (): string => randomBytes(32).toString('base64url');
export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function signToken(raw: string, secret: string): string { return `${raw}.${createHmac('sha256', secret).update(raw).digest('base64url')}`; }
export function verifyToken(signed: string, secret: string): string | undefined {
  const dot = signed.lastIndexOf('.');
  if (dot < 0) return undefined;
  const raw = signed.slice(0, dot);
  return safeEqual(signToken(raw, secret), signed) ? raw : undefined;
}
function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 32, {N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024}, (error, result) => error ? reject(error) : resolve(result)));
}
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 14 || password.length > 256) throw new Error('PASSWORD_LENGTH');
  const salt = randomBytes(16);
  const value = await derivePassword(password, salt);
  return `scrypt-v1.${salt.toString('base64url')}.${value.toString('base64url')}`;
}
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [version, salt, expected] = encoded.split('.');
  if (version !== 'scrypt-v1' || !salt || !expected || password.length > 256) return false;
  try { return safeEqual((await derivePassword(password, Buffer.from(salt, 'base64url'))).toString('base64url'), expected); } catch { return false; }
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret(): string {
  let bits = ''; for (const byte of randomBytes(20)) bits += byte.toString(2).padStart(8, '0');
  return bits.match(/.{5}/g)!.map(group => alphabet[parseInt(group, 2)]).join('');
}
export function totp(secret: string, step: number): string {
  let bits = '';
  for (const character of secret.toUpperCase().replace(/=+$/, '')) {
    const index = alphabet.indexOf(character); if (index < 0) throw new Error('INVALID_TOTP_SECRET');
    bits += index.toString(2).padStart(5, '0');
  }
  const bytes = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', bytes).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}
export function verifyTotp(secret: string, code: string, now = Date.now(), lastStep = -1): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const step = Math.floor(now / 30_000);
  for (const candidate of [step, step - 1, step + 1]) if (candidate > lastStep && safeEqual(totp(secret, candidate), code)) return candidate;
  return undefined;
}
