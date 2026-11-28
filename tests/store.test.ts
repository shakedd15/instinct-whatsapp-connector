import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../src/db/store.js';
import { encryptJson, decryptJson } from '../src/security/crypto.js';

test('encryption hides message text and rejects changed ciphertext or context', () => {
  const key = Buffer.alloc(32, 7);
  const encrypted = encryptJson({ text: 'שלום 🐈' }, key, 'message:one');
  assert.ok(!encrypted.includes('שלום'));
  assert.deepEqual(decryptJson(encrypted, key, 'message:one'), { text: 'שלום 🐈' });
  assert.throws(() => decryptJson(encrypted, key, 'message:two'));
  assert.throws(() => decryptJson(encrypted.slice(0, -3) + 'AAA', key, 'message:one'));
});

test('memory transactions roll back on failure and serialize competing changes', async () => {
  const store = createMemoryStore();
  await assert.rejects(store.transaction(async tx => { await tx.put({kind: 'setting', id: 'n', value: 1}); throw new Error('rollback'); }));
  assert.equal(await store.get('setting', 'n'), undefined);
  await store.transaction(tx => tx.put({kind: 'setting', id: 'n', value: 0}));
  await Promise.all(Array.from({length: 10}, () => store.transaction(async tx => { const n = await tx.get<number>('setting', 'n'); await tx.put({kind: 'setting', id: 'n', value: n! + 1}); })));
  assert.equal(await store.get('setting', 'n'), 10);
});

test('pagination retains messages that share the same timestamp', async () => {
  const store = createMemoryStore();
  await store.transaction(async tx => { for (const id of ['a','b','c']) await tx.put({kind:'message', id, scope:'chat', sortKey: 10, value:{id}}); });
  assert.deepEqual(await store.list('message', {scope:'chat',limit:2}), [{id:'c'},{id:'b'}]);
  assert.deepEqual(await store.list('message', {scope:'chat',before:10,beforeId:'b',limit:2}), [{id:'a'}]);
});
