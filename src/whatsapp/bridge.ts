import {randomUUID} from 'node:crypto';
import type {Bridge, ConnectionInfo, Store, SyncRun, Transaction, WhatsAppAdapter} from '../shared/types.js';
import {clearAuth} from './auth-store.js';
import {providerMessageId} from './message-id.js';

type Callbacks = Parameters<WhatsAppAdapter['connect']>[0];
interface Options extends Pick<Callbacks, 'onMessage' | 'onDelivery'> {
  store: Store; adapter: WhatsAppAdapter; maxSyncMs?: number; settleMs?: number;
}
interface Lease {owner: string; generation: number; expiresAt: number; runId?: string}
interface Operation {
  kind: 'sync' | 'send' | 'logout'; controller: AbortController; generation?: number; run?: SyncRun;
  inbound: Set<Promise<void>>; recipient?: string; recipientEvents: number;
  started: Promise<SyncRun | undefined>; done: Promise<void>; shutdown?: Promise<void>;
}
const known = new Set(['BRIDGE_BUSY','BRIDGE_STOPPED','LEASE_LOST','WHATSAPP_TIMEOUT','WHATSAPP_OFFLINE',
  'WHATSAPP_LOGGED_OUT','WHATSAPP_DEPENDENCY_MISSING','WHATSAPP_AUTH_FAILED','WHATSAPP_EVENT_FAILED',
  'WHATSAPP_SEND_FAILED','WHATSAPP_LOGOUT_FAILED','WHATSAPP_CONNECTION_FAILED']);
function safe(error: unknown) {
  return error instanceof Error && known.has(error.message) ? error.message : 'WHATSAPP_CONNECTION_FAILED';
}
const denialCodes = new Set(['AUTHORIZATION_CHANGED', 'APPROVAL_REQUIRED', 'CONTEXT_CHANGED',
  'DRAFT_CHANGED', 'DAILY_LIMIT', 'GROUP_SEND_DISABLED', 'CONVERSATION_FORBIDDEN', 'OUTBOX_CANCELLED']);
export class NotSentError extends Error {
  readonly notSent = true;
  constructor(readonly code: string) {super(code);}
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {resolve = r;});
  return {promise, resolve};
}

function bounded<T>(job: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) abort();
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
const leaseId = 'whatsapp';
const ttl = 60_000;
const renewInterval = 15_000;

export function createBridge({store, adapter, onMessage, onDelivery, maxSyncMs = 300_000, settleMs = 5_000}: Options): Bridge {
  const owner = randomUUID();
  let active: Operation | undefined;
  let qr: string | undefined;
  let info: ConnectionInfo = {state: 'offline', provider: adapter.provider};
  function putRun(tx: Transaction, run: SyncRun) {
    return tx.put({kind: 'sync-run', id: run.id, status: run.state, sortKey: run.startedAt, value: run});
  }
  async function guard(tx: Transaction, op: Operation) {
    const row = await tx.get<Lease>('connection-lease', leaseId);
    if (active !== op || !row || row.owner !== owner || op.generation !== row.generation || row.expiresAt <= Date.now())
      throw new Error('LEASE_LOST');
    return row;
  }
  function stop(op: Operation, code: string) {
    if (active !== op || op.controller.signal.aborted) return;
    qr = undefined;
    op.controller.abort(new Error(code));
  }
  function disconnectSocket(op: Operation) {
    return op.shutdown ??= Promise.resolve().then(() => adapter.disconnect());
  }
  async function claim(op: Operation, requestedBy: string) {
    return store.transaction(async tx => {
      const now = Date.now();
      const prior = await tx.get<Lease>('connection-lease', leaseId);
      const priorRun = prior?.runId ? await tx.get<SyncRun>('sync-run', prior.runId) : undefined;
      if (prior && prior.expiresAt > now) {
        if (op.kind === 'sync' && priorRun && !priorRun.finishedAt) return priorRun;
        throw new Error('BRIDGE_BUSY');
      }
      if (priorRun && !priorRun.finishedAt) {
        await putRun(tx, {...priorRun, state: 'failed', errorCode: 'LEASE_LOST', finishedAt: now});
      }
      const generation = (prior?.generation ?? 0) + 1;
      const run: SyncRun | undefined = op.kind === 'sync'
        ? {id: randomUUID(), requestedBy, startedAt: now, state: 'starting', messageCount: 0} : undefined;
      await tx.put<Lease>({kind: 'connection-lease', id: leaseId, value: {owner, generation, expiresAt: now + ttl, runId: run?.id}});
      if (run) await putRun(tx, run);
      op.generation = generation;
      op.run = run;
      return run;
    });
  }
  async function editRun(op: Operation, update: (run: SyncRun) => SyncRun) {
    if (!op.run) return;
    await store.transaction(async tx => {
      await guard(tx, op);
      const current = await tx.get<SyncRun>('sync-run', op.run!.id);
      if (current && !current.finishedAt) await putRun(tx, update(current));
    });
  }
  function begin(kind: Operation['kind'], actor = '') {
    if (active) throw new Error('BRIDGE_BUSY');
    const done = deferred<void>();
    const op: Operation = {kind, controller: new AbortController(), done: done.promise, inbound: new Set(), recipientEvents: 0, started: Promise.resolve(undefined)};
    active = op;
    op.started = claim(op, actor).catch(error => {throw new Error(safe(error));});
    return {op, done};
  }
  async function execute<T>(ctx: ReturnType<typeof begin>, work: (op: Operation) => Promise<T>) {
    const {op, done} = ctx;
    let renewal: ReturnType<typeof setInterval> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let failure: string | undefined;
    try {
      await op.started;
      if (!op.generation) return;
      op.controller.signal.throwIfAborted();
      info = {...info, state: 'connecting', errorCode: undefined};
      timeout = setTimeout(() => stop(op, 'WHATSAPP_TIMEOUT'), maxSyncMs);
      let renewing = false;
      renewal = setInterval(() => {
        if (renewing || op.controller.signal.aborted) return;
        renewing = true;
        void store.transaction(async tx => {
          const row = await guard(tx, op);
          await tx.put({kind: 'connection-lease', id: leaseId, value: {...row, expiresAt: Date.now() + ttl}});
        }).catch(() => stop(op, 'LEASE_LOST')).finally(() => {renewing = false;});
      }, renewInterval);
      return await bounded(work(op), op.controller.signal);
    } catch (err) {
      failure = safe(err);
      throw new Error(failure);
    } finally {
      try {
        if (op.generation) {
          qr = undefined;
          try {await disconnectSocket(op);} catch {failure ??= 'WHATSAPP_AUTH_FAILED';}
          clearInterval(renewal);
          clearTimeout(timeout);
          if (op.controller.signal.aborted) failure ??= safe(op.controller.signal.reason);
          try {
            await store.transaction(async tx => {
              const row = await guard(tx, op);
              if (op.run) {
                const run = await tx.get<SyncRun>('sync-run', op.run.id);
                if (run) await putRun(tx, {...run, state: failure ? 'failed' : 'ready', finishedAt: Date.now(), errorCode: failure});
              }
              await tx.put({kind: 'connection-lease', id: leaseId, value: {...row, expiresAt: 0, runId: undefined}});
            });
          } catch {failure ??= 'LEASE_LOST';}
          info = {provider: adapter.provider, state: failure && failure !== 'BRIDGE_STOPPED' ? 'unavailable' : 'offline',
            lastSyncAt: !failure && op.run ? Date.now() : info.lastSyncAt, errorCode: failure};
        }
      } finally {
        clearInterval(renewal);
        clearTimeout(timeout);
        if (active === op) active = undefined;
        done.resolve();
      }
      if (failure) throw new Error(failure);
    }
  }
  async function checked(op: Operation) {
    op.controller.signal.throwIfAborted();
    try {
      await store.transaction(tx => guard(tx, op));
    } catch {
      stop(op, 'LEASE_LOST');
      throw new Error('LEASE_LOST');
    }
    op.controller.signal.throwIfAborted();
  }
  async function connect(op: Operation) {
    await checked(op);
    const live = () => active === op && !op.controller.signal.aborted && !op.shutdown;
    function trackInput(recipient: string, apply: () => Promise<void>) {
      if (recipient === op.recipient) op.recipientEvents++;
      const work = checked(op).then(apply);
      op.inbound.add(work);
      void work.then(() => op.inbound.delete(work), () => {
        op.inbound.delete(work);
        stop(op, 'WHATSAPP_EVENT_FAILED');
      });
      return work;
    }
    const options = {
      // Auth writes remain fenced while disconnect flushes pending credentials.
      fence: async (tx: Transaction) => {await guard(tx, op);},
      onQr(data: string) {if (live()) {qr = data; info.state = 'pairing';}},
      onState(state: ConnectionInfo['state']) {
        if (!live()) return;
        info.state = state;
        if (state !== 'pairing') qr = undefined;
        if (state === 'offline' || state === 'unavailable') stop(op, 'WHATSAPP_OFFLINE');
      },
      onMessage: (evt: Parameters<Callbacks['onMessage']>[0]) => trackInput(evt.conversationWaId, async () => {
        await bounded(onMessage(evt), op.controller.signal);
        await editRun(op, run => ({...run, messageCount: run.messageCount + 1}));
      }),
      onDelivery: (evt: Parameters<Callbacks['onDelivery']>[0]) => trackInput(evt.conversationWaId, () =>
        bounded(onDelivery(evt), op.controller.signal))
    };
    const pairingTimeout = setTimeout(() => stop(op, 'WHATSAPP_TIMEOUT'), 180_000);
    try {await bounded(adapter.connect(options), op.controller.signal);}
    finally {clearTimeout(pairingTimeout);}
    await checked(op);
    qr = undefined;
    info.state = 'connected';
  }
  async function stopActive() {
    if (!active) return;
    const op = active;
    stop(op, 'BRIDGE_STOPPED');
    await op.done;
  }
  return {
    info: () => ({...info}), qr: () => qr,
    async sync(requestedBy) {
      if (active?.kind === 'sync') return (await active.started)!;
      const ctx = begin('sync', requestedBy);
      void execute(ctx, async op => {
        await editRun(op, run => ({...run, state: 'connecting'}));
        await connect(op);
        await editRun(op, run => ({...run, state: 'catching-up'}));
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {await bounded(new Promise<void>(resolve => {timer = setTimeout(resolve, settleMs);}), op.controller.signal);}
        finally {clearTimeout(timer);}
      }).catch(() => {});
      return (await ctx.op.started)!;
    },
    messageIdFor: operationId => providerMessageId(adapter.provider, operationId),
    async send(recipient, text, operationId, beforeSend) {
      let attempted = false;
      let denial: string | undefined;
      try {
        const ctx = begin('send');
        return (await execute(ctx, async op => {
          op.recipient = recipient;
          await connect(op);
          await adapter.flushIncoming?.();
          while (op.inbound.size) await Promise.all(op.inbound);
          const seen = op.recipientEvents;
          await checked(op);
          if (beforeSend) {
            try {await beforeSend();}
            catch (error) {
              const reason = error instanceof Error ? error.message : '';
              denial = denialCodes.has(reason) ? reason : 'AUTHORIZATION_CHANGED';
              throw new Error(denial);
            }
          }
          op.controller.signal.throwIfAborted();
          if (seen !== op.recipientEvents) {
            denial = 'CONTEXT_CHANGED';
            throw new Error(denial);
          }
          attempted = true;
          return adapter.sendText(recipient, text, operationId);
        }))!;
      } catch (error) {
        if (!attempted) throw new NotSentError(denial ?? safe(error));
        throw error;
      }
    },
    disconnect: stopActive,
    async logout() {
      await stopActive();
      await execute(begin('logout'), async op => {
        if (adapter.provider === 'demo' || await store.get('wa-auth','creds')) {
          try {
            await connect(op);
            await checked(op);
            await adapter.logout();
          } catch (error) {
            if (safe(error) !== 'WHATSAPP_LOGGED_OUT') throw error;
          }
        }
        await store.transaction(async tx => {await guard(tx, op); await clearAuth(tx);});
      });
    }
  };
}
