import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, signToken, verifyToken, totp, verifyTotp } from '../src/security/crypto.js';
test('password verification accepts the original and rejects a different password', async () => {
  const value=await hashPassword('long-random-test-password');
  assert.equal(await verifyPassword('long-random-test-password',value),true);
  assert.equal(await verifyPassword('different-test-password',value),false);
});
test('signed sessions reject tampering', () => {
  const signed=signToken('random-session','server-secret');
  assert.equal(verifyToken(signed,'server-secret'),'random-session');
  assert.equal(verifyToken(signed+'a','server-secret'),undefined);
});
test('TOTP uses RFC 6238 vector and rejects replay of an accepted time step', () => {
  const secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(secret,1),'287082');
  assert.equal(verifyTotp(secret,'287082',59000),1);
  assert.equal(verifyTotp(secret,'287082',59000,1),undefined);
});
