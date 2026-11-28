import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createMemoryStore } from '../src/db/store.js';
import type { Bridge, Store, SyncRun, WhatsAppAdapter } from '../src/shared/types.js';
import { createBridge } from '../src/whatsapp/bridge.js';
import { createBaileysAdapter } from '../src/whatsapp/baileys.js';
import { createDemoAdapter } from '../src/whatsapp/demo.js';

function bridge(store: Store, adapter: WhatsAppAdapter): Bridge {
  return createBridge({store, adapter, settleMs: 3, maxSyncMs: 500,
    onMessage: async () => {}, onDelivery: async () => {}});
}

async function finished(store: Store, id: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const run = await store.get<SyncRun>('sync-run', id);
    if (run?.finishedAt) return run;
    await delay(5);
  }
  throw new Error('Run still active');
}

test('concurrent syncs join a persisted run and competing sends cannot open a second socket', async () => {
  const store = createMemoryStore();
  const first = bridge(store, createDemoAdapter());
  const second = bridge(store, createDemoAdapter());
  const [a, b, c] = await Promise.all([first.sync('one'), first.sync('two'), second.sync('three')]);
  assert.equal(a.id, b.id);
  assert.equal(a.id, c.id);
  await assert.rejects(second.send('123@s.whatsapp.net', 'text', 'op'), /BRIDGE_BUSY/);
  const completed = await finished(store, a.id);
  assert.equal(completed.state, 'ready');
  assert.ok(completed.messageCount > 0);
  assert.equal(first.qr(), undefined);
  await first.disconnect();
  await second.disconnect();
});

test('ownership lost while a socket connects prevents provider send and closes the socket', async () => {
  const store = createMemoryStore();
  let sends = 0, closes = 0;
  const adapter: WhatsAppAdapter = {
    ...createDemoAdapter(),
    async connect() {
      await store.transaction(async tx => {
        const row = await tx.get<object>('connection-lease', 'whatsapp');
        await tx.put({kind: 'connection-lease', id: 'whatsapp', value: {...row, generation: 9999}});
      });
    },
    async sendText() { sends++; return {messageId: 'unsafe'}; },
    async disconnect() { closes++; }
  };
  await assert.rejects(bridge(store, adapter).send('recipient', 'text', 'id'), /LEASE_LOST/);
  assert.equal(sends, 0);
  assert.ok(closes > 0);
});

test('missing optional client packages produce a safe failure and release ownership', async () => {
  const store = createMemoryStore();
  const adapter = createBaileysAdapter({store, loadModule: async () => { throw new Error('private package path'); }});
  const real = bridge(store, adapter);
  const run = await finished(store, (await real.sync('owner')).id);
  assert.equal(run.state, 'failed');
  assert.equal(run.errorCode, 'WHATSAPP_DEPENDENCY_MISSING');
  assert.equal(real.qr(), undefined);
  assert.equal((await finished(store, (await bridge(store, createDemoAdapter()).sync('owner')).id)).state, 'ready');
});

test('a confirmed logout at the provider permits a fresh pairing after explicit logout', async () => {
  const store = createMemoryStore();
  await store.transaction(tx => tx.put({kind: 'wa-auth', id: 'creds', value: {id: 'creds', data: '{}'}}));
  const adapter: WhatsAppAdapter = {...createDemoAdapter(), provider: 'baileys',
    connect: async () => {throw new Error('WHATSAPP_LOGGED_OUT');}};
  const connection = bridge(store, adapter);
  await connection.logout();
  assert.equal(await store.count('wa-auth'), 0);
});

test('transient connection failures retain the stored session on logout', async () => {
  const store = createMemoryStore();
  await store.transaction(tx => tx.put({kind: 'wa-auth', id: 'creds', value: {id: 'creds', data: '{}'}}));
  const adapter: WhatsAppAdapter = {...createDemoAdapter(), provider: 'baileys',
    connect: async () => {throw new Error('WHATSAPP_OFFLINE');}};
  await assert.rejects(bridge(store, adapter).logout(), /WHATSAPP_OFFLINE/);
  assert.equal(await store.count('wa-auth'), 1);
});

test('a storage failure during sync acquisition is reported without provider or database details', async () => {
  const store = createMemoryStore();
  store.transaction = async () => {throw new Error('private infrastructure details');};
  await assert.rejects(bridge(store, createDemoAdapter()).sync('owner'), /^Error: WHATSAPP_CONNECTION_FAILED$/);
});

test('client ingests supported history, live replies and receipts, skips protected messages and flushes credentials', async () => {
  const {EventEmitter} = await import('node:events');
  const {createHash} = await import('node:crypto');
  const store = createMemoryStore();
  const remoteJid = '12345@s.whatsapp.net';
  const outgoingId = 'phone-message';
  const dbId = createHash('sha256').update('message:' + remoteJid + ':' + outgoingId).digest('hex');
  await store.transaction(tx => tx.put({kind: 'message', id: dbId, value: {id: dbId, waId: outgoingId,
    fromMe: true, source: 'whatsapp', type: 'text', text: 'stored outgoing'}}));
  const ev = new EventEmitter();
  let resolveOptions!: (value: any) => void;
  const readyOptions = new Promise<any>(resolve => {resolveOptions = resolve;});
  const sdk = {initAuthCreds: () => ({}), BufferJSON: {}, makeWASocket: (options: any) => {
    resolveOptions(options);
    return {ev, end() {}};
  }};
  const adapter = createBaileysAdapter({store, loadModule: async name => name === 'qrcode'
    ? {toDataURL: async () => 'data:image/png;base64,local'} : sdk});
  const msgs: Array<{messageWaId: string; fromMe: boolean; text: string}> = [];
  const receipts: string[] = [];
  const connecting = adapter.connect({onMessage: async evt => {msgs.push(evt);},
    onDelivery: async evt => {receipts.push(evt.status);}, onState() {}, onQr() {}});
  const options = await readyOptions;
  const row = (id: string, message: any, fromMe = false) => ({message, key: {remoteJid,id,fromMe}, messageTimestamp: 1_800_000_000});
  ev.emit('connection.update', {connection: 'open'});
  await connecting;
  assert.deepEqual(await options.getMessage({remoteJid, id: outgoingId, fromMe: true}), {conversation: 'stored outgoing'});
  ev.emit('messaging-history.set', {chats: [{id: remoteJid, name: 'דנה'}], messages: [
    row('first', {conversation: 'שלום'}),
    row('private', {ephemeralMessage: {message: {conversation: 'private'}}}),
    row('private-image', {viewOnceMessageV2: {message: {imageMessage: {caption: 'private'}}}}),
    row('temporary', {extendedTextMessage: {text: 'temporary', contextInfo: {expiration: 100}}})
  ]});
  ev.emit('messages.upsert', {messages: [row(outgoingId, {imageMessage: {caption: 'תמונה'}}, true)]});
  ev.emit('messages.update', [{key: {id: outgoingId, remoteJid, fromMe: true}, update: {status: 4}}]);
  ev.emit('creds.update', {registered: true});
  await adapter.disconnect();
  assert.deepEqual(msgs.map(m => [m.messageWaId,m.fromMe,m.text]), [['first',false,'שלום'],[outgoingId,true,'תמונה']]);
  assert.deepEqual(receipts, ['read']);
  assert.ok(await store.get('wa-auth', 'creds'));
});

test('failed renewal closes a pairing socket and prevents late callbacks', async t => {
  t.mock.timers.enable({apis: ['setInterval']});
  const store = createMemoryStore();
  let events = 0;
  let callbacks!: Parameters<WhatsAppAdapter['connect']>[0];
  let opened!: () => void;
  const waiting = new Promise<void>(resolve => {opened = resolve;});
  let closed!: () => void;
  const stopped = new Promise<void>(resolve => {closed = resolve;});
  const adapter: WhatsAppAdapter = {...createDemoAdapter(), async connect(options) {
    callbacks = options;
    options.onQr('sensitive');
    opened();
    await stopped;
  }, async disconnect() {closed();}};
  const conn = createBridge({store, adapter, settleMs: 1, maxSyncMs: 2_000,
    onMessage: async () => {events++;}, onDelivery: async () => {events++;}});
  const run = await conn.sync('owner');
  await waiting;
  assert.equal(conn.qr(), 'sensitive');
  const orig = store.transaction.bind(store);
  store.transaction = async () => {
    store.transaction = orig;
    throw new Error('private connection error');
  };
  t.mock.timers.tick(15_000);
  await stopped;
  assert.equal(conn.qr(), undefined);
  assert.equal((await finished(store, run.id)).errorCode, 'LEASE_LOST');
  await assert.rejects(callbacks.onDelivery({messageWaId:'1',conversationWaId:'2',status:'read'}));
  assert.equal(events, 0);
});

test('disconnect during pairing closes the active run and removes the in-memory QR', async () => {
  const store = createMemoryStore();
  let opened!: () => void, release!: () => void;
  const pairing = new Promise<void>(resolve => {opened = resolve;});
  const stopped = new Promise<void>(resolve => {release = resolve;});
  const adapter: WhatsAppAdapter = {...createDemoAdapter(), async connect(options) {
    options.onQr('sensitive');
    opened();
    await stopped;
  }, async disconnect() {release();}};
  const conn = bridge(store, adapter);
  const run = await conn.sync('owner');
  await pairing;
  await conn.disconnect();
  assert.equal((await finished(store, run.id)).errorCode, 'BRIDGE_STOPPED');
  assert.equal(conn.qr(), undefined);
});

test('an ingestion failure cannot discard an already received credential rotation', async () => {
  const {EventEmitter} = await import('node:events');
  const ev = new EventEmitter();
  const store = createMemoryStore();
  let ready!: () => void;
  const socketCreated = new Promise<void>(resolve => {ready = resolve;});
  const sdk = {initAuthCreds: () => ({}), BufferJSON: {}, makeWASocket: () => {
    ready(); return {ev, end() {}};
  }};
  const adapter = createBaileysAdapter({store, loadModule: async name => name === 'qrcode'
    ? {toDataURL() {}} : sdk});
  const connecting = adapter.connect({async onMessage() {throw new Error('ingest failed');}, async onDelivery() {}, onState() {}, onQr() {}});
  await socketCreated;
  ev.emit('connection.update', {connection:'open'});
  await connecting;
  ev.emit('messages.upsert', {messages: [{key:{remoteJid:'123@s.whatsapp.net',id:'1'},messageTimestamp:42,message:{conversation:'event'}}]});
  ev.emit('creds.update', {registered:true, rotated:42});
  await assert.rejects(adapter.disconnect(), /WHATSAPP_EVENT_FAILED/);
  const record = await store.get<{data: string}>('wa-auth', 'creds');
  assert.equal(JSON.parse(record!.data).rotated, 42);
});

test('live adapter sends once, suppresses URL previews and keeps provider errors out of responses', async () => {
  const {EventEmitter} = await import('node:events');
  const ev = new EventEmitter();
  const store = createMemoryStore();
  const sent: Array<{recipient:string; content:unknown; messageId:string}> = [];
  let ready!: () => void;
  const initialized = new Promise<void>(resolve => {ready = resolve;});
  const sdk = {initAuthCreds: () => ({}), BufferJSON: {}, makeWASocket: () => {
    ready();
    return {ev, end() {}, async sendMessage(recipient: string, content: unknown, options:{messageId:string}) {
      sent.push({recipient,content,...options});
      if (sent.length > 1) throw new Error('private reply metadata');
      return {key:{id:options.messageId}};
    }};
  }};
  const adapter = createBaileysAdapter({store, loadModule: async name => name === 'qrcode' ? {toDataURL() {}} : sdk});
  const connecting = adapter.connect({async onMessage() {}, async onDelivery() {}, onState() {}, onQr() {}});
  await initialized;
  ev.emit('connection.update', {connection:'open'});
  await connecting;
  const result = await adapter.sendText('123@s.whatsapp.net', 'שלום', 'first');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {recipient:'123@s.whatsapp.net',content:{text:'שלום',linkPreview:null},messageId:result.messageId});
  assert.match(result.messageId, /^[A-F0-9]{32}$/);
  await assert.rejects(adapter.sendText('123@s.whatsapp.net', 'שלום', 'second'), /^Error: WHATSAPP_SEND_FAILED$/);
  assert.equal(sent.length, 2);
  await adapter.disconnect();
});

test('a phone reply received during reconnect settles before dispatch validation and blocks the provider send', async () => {
  const store = createMemoryStore();
  let received = false, attempts = 0, checks = 0;
  const adapter: WhatsAppAdapter = {...createDemoAdapter(), async connect(options) {
    const event = options.onMessage({conversationWaId:'123@s.whatsapp.net', conversationTitle:'Contact', isGroup:false,
      messageWaId:'from-phone',senderName:'Me',fromMe:true,text:'Already answered',at:42,type:'text'});
    void event.catch(() => {});
    options.onState('connected');
  }, async sendText() {attempts++; return {messageId:'unexpected'};}};
  const conn = createBridge({store, adapter, onMessage:async () => {await delay(10); received=true;}, onDelivery:async () => {}});
  await assert.rejects(conn.send('123@s.whatsapp.net','stale','id',async () => {
    checks++;
    if (received) throw new Error('CONTEXT_CHANGED');
  }), (error: any) => error.notSent === true && error.code === 'CONTEXT_CHANGED');
  assert.equal(checks, 1);
  assert.equal(attempts, 0);
});

test('an error after the provider send starts can never be tagged definitely unsent', async () => {
  const store = createMemoryStore();
  const adapter: WhatsAppAdapter = {...createDemoAdapter(), async sendText() {throw new Error('WHATSAPP_SEND_FAILED');}};
  await assert.rejects(bridge(store, adapter).send('123@s.whatsapp.net','text','op',async () => {}),
    (err:any) => !err.notSent && err.message === 'WHATSAPP_SEND_FAILED');
});

test('voice, video, document and sticker replies update context while protected media and system events are skipped', async () => {
  const {EventEmitter} = await import('node:events');
  const ev = new EventEmitter();
  let ready!: () => void;
  const initialized = new Promise<void>(resolve => {ready = resolve;});
  const sdk = {initAuthCreds:()=>({}),BufferJSON:{},makeWASocket:()=>{ready();return {ev,end(){}};}};
  const adapter = createBaileysAdapter({store:createMemoryStore(), loadModule: async name => name === 'qrcode' ? {toDataURL(){}} : sdk});
  const events: Array<{id:string;type:string;fromMe:boolean}> = [];
  const connecting = adapter.connect({async onMessage(e){events.push({id:e.messageWaId,type:e.type,fromMe:e.fromMe});},
    async onDelivery(){},onState(){},onQr(){}});
  await initialized;
  ev.emit('connection.update',{connection:'open'});
  await connecting;
  const messages = [
    {audioMessage:{ptt:true}},{videoMessage:{}},{documentMessage:{}},{stickerMessage:{}},
    {audioMessage:{viewOnce:true}},{videoMessage:{contextInfo:{expiration:30}}},
    {protocolMessage:{type:0}}, {viewOnceMessageV2Extension:{message:{audioMessage:{}}}}
  ].map((message,i) => ({key:{remoteJid:'123@s.whatsapp.net',id:String(i),fromMe:true},messageTimestamp:42,message}));
  ev.emit('messages.upsert',{messages});
  await adapter.flushIncoming?.();
  assert.deepEqual(events.map(e => e.id),['0','1','2','3']);
  assert.ok(events.every(e => e.fromMe && e.type==='notice'));
  await adapter.disconnect();
});

test('bridge and provider use the same predictable ID for a demo outbox operation', async () => {
  const conn = bridge(createMemoryStore(),createDemoAdapter());
  const result = await conn.send('123@s.whatsapp.net','reply','op');
  assert.equal(conn.messageIdFor('op'),result.messageId);
});

test('a receipt that can reconcile a prior reply settles before authorization', async () => {
  const store = createMemoryStore();
  let reconciled = false, attempts = 0;
  const adapter: WhatsAppAdapter = {...createDemoAdapter(), async connect(options) {
    void options.onDelivery({conversationWaId:'123@s.whatsapp.net',messageWaId:'prior',status:'read'}).catch(() => {});
  }, async sendText() {attempts++;return {messageId:'unexpected'};}};
  const conn=createBridge({store,adapter,onMessage:async()=>{},onDelivery:async()=>{await delay(10);reconciled=true;}});
  await assert.rejects(conn.send('123@s.whatsapp.net','reply','op',async()=>{
    if(reconciled) throw new Error('CONTEXT_CHANGED');
  }), (err:any)=>err.notSent===true && err.code==='CONTEXT_CHANGED');
  assert.equal(attempts,0);
});
