import {createHash} from 'node:crypto';
import type { Store, Transaction } from '../shared/types.js';

interface AuthRecord { id: string; data: string }
export type Fence = (tx: Transaction) => Promise<void>;

export async function createAuthStore(store: Store, sdk: any, fence?: Fence) {
  const { reviver, replacer } = sdk.BufferJSON;
  const initial = await store.get<AuthRecord>('wa-auth', 'creds');
  const creds = initial ? JSON.parse(initial.data, reviver) : sdk.initAuthCreds();
  const keyId = (type: string, id: string) => createHash('sha256').update(JSON.stringify([type, id])).digest('hex');

  function write(tx: Transaction, id: string, value: unknown) {
    return tx.put<AuthRecord>({kind: 'wa-auth', id, value: {id, data: JSON.stringify(value, replacer)}});
  }
  const keys = {
    async get(type: string, ids: string[]) {
      const result: Record<string, any> = Object.create(null);
      await store.transaction(async tx => {
        if (fence) await fence(tx);
        for (const id of ids) {
          const row = await tx.get<AuthRecord>('wa-auth', keyId(type, id));
          if (!row) continue;
          const value = JSON.parse(row.data, reviver);
          result[id] = type === 'app-state-sync-key' ? sdk.proto.Message.AppStateSyncKeyData.fromObject(value) : value;
        }
      });
      return {...result};
    },
    async set(updates: Record<string, Record<string, unknown>>) {
      await store.transaction(async tx => {
        if (fence) await fence(tx);
        for (const [type, group] of Object.entries(updates)) {
          for (const [id, value] of Object.entries(group)) {
            if (value == null) await tx.remove('wa-auth', keyId(type, id));
            else await write(tx, keyId(type, id), value);
          }
        }
      });
    }
  };
  return {
    state: {creds, keys},
    async saveCreds() {
      await store.transaction(async tx => {
        if (fence) await fence(tx);
        await write(tx, 'creds', creds);
      });
    }
  };
}

export async function clearAuth(tx: Transaction) {
  while (true) {
    const rows = await tx.list<AuthRecord>('wa-auth', {limit: 100});
    if (!rows.length) return;
    for (const row of rows) await tx.remove('wa-auth', row.id);
  }
}
