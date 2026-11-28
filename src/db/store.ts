import pg from 'pg';
import { encryptJson, decryptJson } from '../security/crypto.js';
import type { Document, ListOptions, RecordKind, Store, Transaction } from '../shared/types.js';

const clone = <T>(value: T): T => structuredClone(value);
function select<T>(records: Map<string, Document>, kind: RecordKind, options: ListOptions = {}): Document<T>[] {
  const documents = [...records.values()].filter(document => document.kind === kind &&
    (options.scope === undefined || document.scope === options.scope) &&
    (options.status === undefined || document.status === options.status) &&
    (options.before === undefined || (document.sortKey ?? 0) < options.before || (options.beforeId !== undefined && document.sortKey === options.before && document.id < options.beforeId)) &&
    (options.after === undefined || (document.sortKey ?? 0) > options.after || (options.afterId!==undefined && document.sortKey===options.after && document.id>options.afterId)));
  documents.sort((a,b) => ((a.sortKey ?? 0) - (b.sortKey ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) * (options.ascending ? 1 : -1));
  return documents.slice(0, options.limit ?? 100).map(document => clone(document as Document<T>));
}
export function createMemoryStore(): Store {
  let records = new Map<string, Document>();
  let pending = Promise.resolve();
  const reader = (current: Map<string, Document>) => ({
    async get<T>(kind: RecordKind, id: string): Promise<T | undefined> { const document = current.get(`${kind}:${id}`); return document ? clone(document.value as T) : undefined; },
    async getMany<T>(kind:RecordKind,ids:string[]):Promise<T[]> { return ids.flatMap(id=>{const value=current.get(`${kind}:${id}`);return value?[clone(value.value as T)]:[];}); },
    async list<T>(kind: RecordKind, options?: ListOptions): Promise<T[]> { return select<T>(current, kind, options).map(document => document.value); },
    async count(kind: RecordKind, options?: ListOptions): Promise<number> { return select(current, kind, {...options, limit: Number.MAX_SAFE_INTEGER}).length; },
  });
  return {
    get: (...args) => reader(records).get(...args),
    getMany: (...args) => reader(records).getMany(...args),
    list: (...args) => reader(records).list(...args),
    count: (...args) => reader(records).count(...args),
    async transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
      const predecessor = pending; let release!: () => void;
      pending = new Promise<void>(resolve => { release = resolve; });
      await predecessor;
      const staged = new Map([...records].map(([id, document]) => [id, clone(document)]));
      try {
        const result = await work({...reader(staged), async put(document) { staged.set(`${document.kind}:${document.id}`, clone(document)); }, async putMany(documents){for(const document of documents)staged.set(`${document.kind}:${document.id}`,clone(document));}, async remove(kind, id) { staged.delete(`${kind}:${id}`); }});
        records = staged; return result;
      } finally { release(); }
    },
    async health() { return true; }, async close() {},
    async usage() { return {databaseBytes: Buffer.byteLength(JSON.stringify([...records.values()])), mediaBytes: [...records.values()].filter(row=>row.kind==='media').reduce((sum,row)=>sum+(row.sortKey??0),0)}; },
  };
}
interface Queryable { query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{rows: T[]}> }
interface Row { id: string; value: string }
function filters(kind: RecordKind, options: ListOptions) {
  const values: unknown[] = [kind]; const where = ['kind = $1'];
  const parameter = (value: unknown) => { values.push(value); return `$${values.length}`; };
  if (options.scope !== undefined) where.push(`scope = ${parameter(options.scope)}`);
  if (options.status !== undefined) where.push(`status = ${parameter(options.status)}`);
  if (options.before !== undefined) {
    const sort = parameter(options.before);
    where.push(options.beforeId === undefined ? `sort_key < ${sort}` : `(sort_key < ${sort} OR (sort_key = ${sort} AND id < ${parameter(options.beforeId)}))`);
  }
  if (options.after !== undefined) { const sort=parameter(options.after);where.push(options.afterId===undefined?`sort_key > ${sort}`:`(sort_key > ${sort} OR (sort_key = ${sort} AND id > ${parameter(options.afterId)}))`); }
  return {values, where: where.join(' AND ')};
}
export function databaseOptions(databaseUrl: string, caBase64?: string): Record<string, unknown> {
  const url = new URL(databaseUrl);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  for (const name of ['ssl','sslmode','sslcert','sslkey','sslrootcert']) url.searchParams.delete(name);
  return {connectionString: url.toString(), max: 4, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000, query_timeout:15_000, statement_timeout:12_000, lock_timeout:5_000,
    ssl: isLoopback ? false : {rejectUnauthorized: true, ...(caBase64 ? {ca: Buffer.from(caBase64, 'base64').toString('utf8')} : {})}};
}
export function createPostgresStore(databaseUrl: string, key: Buffer, caBase64?: string): Store {
  const pool = new pg.Pool(databaseOptions(databaseUrl, caBase64));
  const reader = (client: Queryable) => ({
    async get<T>(kind: RecordKind, id: string): Promise<T | undefined> {
      const result = await client.query<Row>('SELECT id,value FROM app_records WHERE kind=$1 AND id=$2', [kind,id]);
      return result.rows[0] ? decryptJson<T>(result.rows[0].value, key, `${kind}:${id}`) : undefined;
    },
    async getMany<T>(kind:RecordKind,ids:string[]):Promise<T[]> {
      if(ids.length>500)throw new Error('BATCH_LIMIT');if(!ids.length)return[];
      const result=await client.query<Row>('SELECT id,value FROM app_records WHERE kind=$1 AND id=ANY($2::text[])',[kind,ids]);
      return result.rows.map(row=>decryptJson<T>(row.value,key,`${kind}:${row.id}`));
    },
    async list<T>(kind: RecordKind, options: ListOptions = {}): Promise<T[]> {
      const {values,where} = filters(kind,options); values.push(Math.min(Math.max(options.limit ?? 100,1),2000));
      const direction = options.ascending ? 'ASC' : 'DESC';
      const result = await client.query<Row>(`SELECT id,value FROM app_records WHERE ${where} ORDER BY sort_key ${direction}, id ${direction} LIMIT $${values.length}`, values);
      return result.rows.map(row => decryptJson<T>(row.value,key,`${kind}:${row.id}`));
    },
    async count(kind: RecordKind, options: ListOptions = {}): Promise<number> {
      const {values,where} = filters(kind,options);
      const result = await client.query<{count:string}>(`SELECT count(*)::text AS count FROM app_records WHERE ${where}`, values);
      return Number(result.rows[0]?.count ?? 0);
    },
  });
  return {...reader(pool),
    async transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [14589022]);
        const result = await work({...reader(client),
          async put(document) {
            const value = encryptJson(document.value,key,`${document.kind}:${document.id}`);
            await client.query('INSERT INTO app_records(kind,id,scope,status,sort_key,value) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(kind,id) DO UPDATE SET scope=EXCLUDED.scope,status=EXCLUDED.status,sort_key=EXCLUDED.sort_key,value=EXCLUDED.value,version=app_records.version+1,updated_at=now()', [document.kind,document.id,document.scope ?? null,document.status ?? null,document.sortKey ?? 0,value]);
          },
          async putMany(documents){
            if(documents.length>500)throw new Error('BATCH_LIMIT');if(!documents.length)return;
            const values:unknown[]=[];
            const tuples=documents.map(document=>{const start=values.length;values.push(document.kind,document.id,document.scope??null,document.status??null,document.sortKey??0,encryptJson(document.value,key,`${document.kind}:${document.id}`));return '('+Array.from({length:6},(_,index)=>`$${start+index+1}`).join(',')+')';});
            await client.query('INSERT INTO app_records(kind,id,scope,status,sort_key,value) VALUES '+tuples.join(',')+' ON CONFLICT(kind,id) DO UPDATE SET scope=EXCLUDED.scope,status=EXCLUDED.status,sort_key=EXCLUDED.sort_key,value=EXCLUDED.value,version=app_records.version+1,updated_at=now()',values);
          },
          async remove(kind,id) { await client.query('DELETE FROM app_records WHERE kind=$1 AND id=$2',[kind,id]); },
        });
        await client.query('COMMIT'); return result;
      } catch(error) { await client.query('ROLLBACK').catch(() => undefined); throw error; } finally { client.release(); }
    },
    async health() { try { await pool.query('SELECT 1'); return true; } catch { return false; } },
    close: () => pool.end(),
    async usage() {
      const result = await pool.query<{bytes:string}>("SELECT pg_total_relation_size('app_records')::text AS bytes");
      const media = await pool.query<{bytes:string}>("SELECT coalesce(sum(sort_key),0)::text AS bytes FROM app_records WHERE kind='media'");
      return {databaseBytes: Number(result.rows[0]?.bytes ?? 0), mediaBytes: Number(media.rows[0]?.bytes??0)};
    },
  };
}
