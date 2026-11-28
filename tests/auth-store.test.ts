import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryStore } from '../src/db/store.js';
import { createAuthStore } from '../src/whatsapp/auth-store.js';

test('signal key updates persist binary values, reconstruct app state keys and delete retired keys', async () => {
  const store = createMemoryStore();
  const sdk = {initAuthCreds: () => ({token: Buffer.from([7, 8])}), BufferJSON: {
    replacer: (_key: string, value: any) => value,
    reviver: (_key: string, value: any) => value?.type === 'Buffer' ? Buffer.from(value.data) : value
  }, proto: {Message: {AppStateSyncKeyData: {fromObject: (value: any) => ({...value, reconstructed: true})}}}};
  const auth = await createAuthStore(store, sdk);
  await auth.state.keys.set({'session': {a: Buffer.from([1, 2]), b: Buffer.from([3])}, 'app-state-sync-key': {c: {data: 1}}});
  await auth.saveCreds();
  await auth.state.keys.set({'session': {b: null}});
  const restored = await createAuthStore(store, sdk);
  assert.deepEqual(await restored.state.keys.get('session', ['a', 'b']), {a: Buffer.from([1, 2])});
  assert.deepEqual(await restored.state.keys.get('app-state-sync-key', ['c']), {c: {data: 1, reconstructed: true}});
  assert.deepEqual(restored.state.creds.token, Buffer.from([7, 8]));
});

test('encrypted auth records use opaque database identifiers for device keys', async () => {
  const store = createMemoryStore();
  const sdk = {initAuthCreds: () => ({}), BufferJSON: {}};
  const auth = await createAuthStore(store, sdk);
  await auth.state.keys.set({session: {'123456789.1': {key: 'value'}}});
  const rows = await store.list<{id: string}>('wa-auth');
  assert.equal(rows.length, 1);
  assert.ok(!rows[0]!.id.includes('123456789'));
});
