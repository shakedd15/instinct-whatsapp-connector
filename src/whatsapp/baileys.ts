import {createHash} from 'node:crypto';
import type {DeliveryEvent, IncomingEvent, Message, Store, WhatsAppAdapter} from '../shared/types.js';
import {createAuthStore, type Fence} from './auth-store.js';
import {providerMessageId} from './message-id.js';

type Callbacks = Parameters<WhatsAppAdapter['connect']>[0] & {fence?: Fence};
type Load = (name: string) => Promise<any>;
const noop = () => {};
const logger = {trace: noop, debug: noop, info: noop, warn: noop, error: noop, fatal: noop, level: 'silent', child: () => logger};
const privateFormats = ['ephemeralMessage','viewOnceMessage','viewOnceMessageV2','viewOnceMessageV2Extension'];
const maxImageBytes = 5 * 1024 * 1024;
function chatId(id: unknown): id is string {
  return typeof id === 'string' && /@(g\.us|s\.whatsapp\.net|lid)$/.test(id);
}
function eventOf(row: any, names: Map<string, string>, sdk: any): IncomingEvent | undefined {
  const key = row?.key;
  const id = key?.remoteJid;
  const msg = row?.message;
  if (!chatId(id) || !key.id || !msg || privateFormats.some(format => msg[format])) return;
  const mediaKind = ['audioMessage', 'videoMessage', 'documentMessage', 'stickerMessage'].find(kind => msg[kind]);
  const body = msg.extendedTextMessage ?? msg.imageMessage ?? (mediaKind && msg[mediaKind]);
  if (body?.viewOnce || Number(body?.contextInfo?.expiration) > 0 || Number(msg.messageContextInfo?.expiration) > 0) return;
  const isGroup = id.endsWith('@g.us');
  const fromMe = key.fromMe === true;
  const senderName = fromMe ? 'אני' : row.pushName || names.get(key.participant ?? id) || key.participant || id;
  const conversationTitle = names.get(id) ?? (!fromMe && !isGroup ? senderName : id);
  const seconds = Number(row.messageTimestamp);
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const base = {conversationWaId: id, conversationTitle, isGroup, messageWaId: String(key.id),
    senderName, fromMe, at: Math.trunc(seconds * 1000)};
  const text = msg.conversation ?? msg.extendedTextMessage?.text;
  if (typeof text === 'string') return {...base, type: 'text', text};
  const pic = msg.imageMessage;
  if (!pic) {
    if (mediaKind) return {...base, type: 'notice', text: '[הודעת מדיה]'};
    return;
  }
  const event: IncomingEvent = {...base, type: 'image', text: String(pic.caption ?? '')};
  if (Number(pic.fileLength || 0) <= maxImageBytes && ['image/jpeg','image/png','image/webp'].includes(pic.mimetype)) {
    event.media = {mime: pic.mimetype, async download() {
      try {
        const stream = await sdk.downloadContentFromMessage(pic, 'image');
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of stream) {
          bytes += chunk.length;
          if (bytes > maxImageBytes) throw new Error();
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      } catch {throw new Error('WHATSAPP_MEDIA_UNAVAILABLE');}
    }};
  }
  return event;
}

interface Link {
  options: Callbacks; socket?: any; detached: () => void; stopped: boolean; opened: boolean;
  pending: Promise<void>; authWrites: Promise<void>; error?: string; qrRevision: number; closingForLogout: boolean;
  resolve: () => void; reject: (error: Error) => void;
}

export function createBaileysAdapter({store, loadModule = name => import(name)}: {store: Store; loadModule?: Load}): WhatsAppAdapter {
  let active: Link | undefined;
  function fail(link: Link, code: string) {
    if (link.error) return;
    link.error = code;
    link.reject(new Error(code));
    if (link.opened && !link.stopped) link.options.onState('unavailable');
  }
  function enqueue(link: Link, work: () => Promise<void>, code: string) {
    link.pending = link.pending.then(async () => {
      if (!link.error) await work();
    }).catch(() => fail(link, code));
  }
  async function launch(link: Link) {
    let sdk: any, renderer: any;
    try {
      [sdk, renderer] = await Promise.all([loadModule('@whiskeysockets/baileys'), loadModule('qrcode')]);
    } catch {throw new Error('WHATSAPP_DEPENDENCY_MISSING');}
    if (link.stopped) return;
    const makeSocket = sdk.makeWASocket ?? sdk.default?.default ?? sdk.default;
    const toDataURL = renderer.toDataURL ?? renderer.default?.toDataURL;
    if (typeof makeSocket !== 'function' || typeof toDataURL !== 'function') throw new Error('WHATSAPP_DEPENDENCY_MISSING');
    const auth = await createAuthStore(store, sdk, link.options.fence);
    const names = new Map<string, string>();
    let restarted = false;
    function remember(id: unknown, title: unknown) {
      if (!chatId(id) || typeof title !== 'string' || !title) return;
      if (names.size >= 10_000 && !names.has(id)) names.delete(names.keys().next().value!);
      names.set(id, title);
    }
    function rememberChats(rows: any[] = []) {
      for (const row of rows) remember(row.id, row.name ?? row.subject);
    }
    function rememberContacts(rows: any[] = []) {
      for (const row of rows) remember(row.id, row.name ?? row.notify ?? row.verifiedName);
    }
    async function ingest(rows: any[]) {
      for (const row of rows) {
        const event = eventOf(row, names, sdk);
        if (event) await link.options.onMessage(event);
      }
    }
    function openSocket() {
      if (link.stopped || link.error || active !== link) return;
      const socket = makeSocket({auth: auth.state, logger, markOnlineOnConnect: false, syncFullHistory: true,
        ...(sdk.Browsers?.macOS ? {browser: sdk.Browsers.macOS('Desktop')} : {}),
        printQRInTerminal: false, connectTimeoutMs: 30_000, defaultQueryTimeoutMs: 30_000,
        getMessage: async (key: {remoteJid?: string; id?: string; fromMe?: boolean}) => {
          if (!key.fromMe || !key.id || !chatId(key.remoteJid)) return undefined;
          const id = createHash('sha256').update('message:' + key.remoteJid + ':' + key.id).digest('hex');
          const row = await store.get<Message>('message', id);
          if (row?.waId === key.id && row.fromMe && row.source === 'whatsapp' && row.type === 'text')
            return {conversation: row.text};
          return undefined;
        }});
      link.socket = socket;
      let attached = true;
      const listeners: Array<[string, (...args: any[]) => void]> = [];
      function on(name: string, listener: (...args: any[]) => void) {
        const guarded = (...args: any[]) => {if (attached && !link.stopped) listener(...args);};
        listeners.push([name, guarded]);
        socket.ev.on(name, guarded);
      }
      link.detached = () => {
        attached = false;
        for (const [name, listener] of listeners) socket.ev.off(name, listener);
      };
      on('creds.update', patch => {
        Object.assign(auth.state.creds, patch);
        link.authWrites = link.authWrites.then(auth.saveCreds).catch(() => fail(link, 'WHATSAPP_AUTH_FAILED'));
      });
      on('chats.upsert', rememberChats);
      on('chats.update', rememberChats);
      on('contacts.upsert', rememberContacts);
      on('contacts.update', rememberContacts);
      on('groups.update', rememberChats);
      on('messaging-history.set', ({chats, contacts, messages}) => {
        rememberChats(chats); rememberContacts(contacts);
        enqueue(link, () => ingest(messages ?? []), 'WHATSAPP_EVENT_FAILED');
      });
      on('messages.upsert', ({messages}) => enqueue(link, () => ingest(messages ?? []), 'WHATSAPP_EVENT_FAILED'));
      on('messages.update', updates => enqueue(link, async () => {
        for (const {key, update} of updates) {
          if (!key?.fromMe || !key.id || !chatId(key.remoteJid)) continue;
          const status: DeliveryEvent['status'] | undefined =
            ({2:'accepted',3:'delivered',4:'read',5:'read'} as const)[Number(update?.status) as 2|3|4|5];
          if (status) await link.options.onDelivery({messageWaId: key.id, conversationWaId: key.remoteJid, status});
        }
      }, 'WHATSAPP_EVENT_FAILED'));
      on('connection.update', update => {
        if (update.qr) {
          const revision = ++link.qrRevision;
          void Promise.resolve().then(() => toDataURL(update.qr, {width: 280, margin: 2})).then((url: string) => {
            if (attached && !link.stopped && !link.opened && revision === link.qrRevision) link.options.onQr(url);
          }).catch(() => fail(link, 'WHATSAPP_CONNECTION_FAILED'));
        }
        if (update.connection === 'open') {
          link.opened = true;
          ++link.qrRevision;
          link.options.onState('connected');
          link.resolve();
        }
        if (update.connection !== 'close' || link.closingForLogout) return;
        const status = update.lastDisconnect?.error?.output?.statusCode;
        link.detached();
        ++link.qrRevision;
        if (!link.opened && !restarted && status === (sdk.DisconnectReason?.restartRequired ?? 515)) {
          restarted = true;
          link.options.onState('connecting');
          void Promise.all([link.pending, link.authWrites]).then(openSocket).catch(() => fail(link, 'WHATSAPP_CONNECTION_FAILED'));
        } else {
          fail(link, status === (sdk.DisconnectReason?.loggedOut ?? 401) ? 'WHATSAPP_LOGGED_OUT' : 'WHATSAPP_OFFLINE');
        }
      });
    }
    openSocket();
  }
  async function disconnect() {
    const link = active;
    if (!link) return;
    link.stopped = true;
    try {
      link.reject(new Error('BRIDGE_STOPPED'));
      link.detached();
      try {
        if (link.socket) await link.socket.end(undefined);
      } finally {await Promise.all([link.pending, link.authWrites]);}
      if (link.error && link.error !== 'WHATSAPP_LOGGED_OUT') throw new Error(link.error);
    } finally {if (active === link) active = undefined;}
  }
  return {
    provider: 'baileys',
    async connect(options) {
      if (active) throw new Error('BRIDGE_BUSY');
      let resolve!: () => void, reject!: (error: Error) => void;
      const ready = new Promise<void>((yes, no) => {resolve = yes; reject = no;});
      const link: Link = {options, detached: noop, stopped: false, opened: false, pending: Promise.resolve(),
        qrRevision: 0, closingForLogout: false, authWrites: Promise.resolve(), resolve, reject};
      active = link;
      void launch(link).catch(error => fail(link, error?.message === 'WHATSAPP_DEPENDENCY_MISSING' ? error.message : 'WHATSAPP_CONNECTION_FAILED'));
      await ready;
    },
    async flushIncoming() {
      const link = active;
      if (!link) throw new Error('WHATSAPP_OFFLINE');
      let snapshot: Promise<void>;
      do {
        snapshot = link.pending;
        await snapshot;
        if (link.error || link.stopped) throw new Error(link.error ?? 'WHATSAPP_OFFLINE');
      } while (snapshot !== link.pending);
    },
    async sendText(recipient, text, operationId) {
      const link = active;
      if (!link?.opened || link.stopped || link.error || !link.socket) throw new Error('WHATSAPP_OFFLINE');
      try {
        const messageId = providerMessageId('baileys', operationId);
        const result = await link.socket.sendMessage(recipient, {text, linkPreview: null}, {messageId});
        if (!result?.key?.id) throw new Error();
        return {messageId: result.key.id};
      } catch {throw new Error('WHATSAPP_SEND_FAILED');}
    },
    async logout() {
      const link = active;
      if (!link?.opened || link.stopped || !link.socket) throw new Error('WHATSAPP_OFFLINE');
      link.closingForLogout = true;
      try {
        await link.socket.logout();
        link.detached();
        await Promise.all([link.pending, link.authWrites]);
        if (link.error) throw new Error();
      } catch {throw new Error('WHATSAPP_LOGOUT_FAILED');}
    },
    disconnect
  };
}
