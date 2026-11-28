export type Role = 'owner' | 'agent';
export interface Viewer { id: string; username: string; role: Role }
export interface User extends Viewer { passwordHash: string; disabled: boolean; createdAt: number; totpSecret?: string; lastTotpStep?: number }
export interface Session { id: string; userId: string; csrfToken: string; createdAt: number; expiresAt: number; lastSeenAt: number }
export interface Conversation {
  id: string; waId: string; title: string; isGroup: boolean; preview: string;
  lastMessageAt: number; lastIncomingAt: number; lastOutgoingAt: number;
  pending: boolean; contextVersion: number; historyStart?: number; historyComplete: boolean; resolvedThroughAt?: number;
}
export interface Message {
  id: string; conversationId: string; waId: string; senderName: string; fromMe: boolean;
  text: string; at: number; type: 'text' | 'image' | 'notice'; mediaId?: string;
  source: 'whatsapp' | 'import'; delivery?: 'accepted' | 'delivered' | 'read';
}
export interface Draft {
  id: string; conversationId: string; text: string; revision: number; contextVersion: number;
  createdAt: number; updatedAt: number; createdBy: string;
  status: 'draft' | 'approved' | 'queued' | 'sent' | 'stale';
}
export interface Approval {
  id: string; draftId: string; revision: number; contextVersion: number; recipient: string;
  textHash: string; approvedBy: string; expiresAt: number; usedAt?: number;
}
export type SendStatus = 'queued' | 'preparing' | 'sending' | 'accepted' | 'delivered' | 'failed' | 'cancelled' | 'unknown';
export interface OutboxItem {
  id: string; draftId: string; conversationId: string; text: string; recipient: string;
  requestId: string; status: SendStatus; createdAt: number; updatedAt: number;
  requestedBy: string; waMessageId?: string; errorCode?: string; contextVersion: number;
}
export interface ContactPolicy {
  id: string; readAllowed: boolean; autoReply: boolean; maxPerDay: number;
  autoUntil?: number; style: string;
}
export type SyncState = 'starting' | 'connecting' | 'catching-up' | 'ready' | 'failed';
export interface SyncRun { id: string; state: SyncState; requestedBy: string; startedAt: number; finishedAt?: number; messageCount: number; errorCode?: string }
export interface ConnectionInfo { state: 'offline' | 'connecting' | 'pairing' | 'connected' | 'unavailable'; lastSyncAt?: number; errorCode?: string; provider: 'demo' | 'baileys' }
export interface MediaRecord { id: string; conversationId: string; mime: string; byteLength: number; objectPath: string; createdAt: number; status: 'available' | 'unavailable' }
export interface AuditEvent { id: string; at: number; actorId: string; action: string; targetId: string; result: string }
export type RecordKind = 'user' | 'session' | 'conversation' | 'message' | 'draft' | 'approval' | 'outbox' | 'policy' | 'wa-auth' | 'sync-run' | 'connection-lease' | 'media' | 'audit' | 'setting' | 'throttle';
export interface Document<T = unknown> { kind: RecordKind; id: string; scope?: string; status?: string; sortKey?: number; value: T }
export interface ListOptions { scope?: string; status?: string; before?: number; beforeId?: string; after?: number; afterId?: string; limit?: number; ascending?: boolean }
export interface Reader {
  get<T>(kind: RecordKind, id: string): Promise<T | undefined>;
  getMany<T>(kind: RecordKind, ids: string[]): Promise<T[]>;
  list<T>(kind: RecordKind, options?: ListOptions): Promise<T[]>;
  count(kind: RecordKind, options?: ListOptions): Promise<number>;
}
export interface Transaction extends Reader {
  put<T>(document: Document<T>): Promise<void>;
  putMany?<T>(documents: Document<T>[]): Promise<void>;
  remove(kind: RecordKind, id: string): Promise<void>;
}
export interface Store extends Reader {
  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
  health(): Promise<boolean>;
  close(): Promise<void>;
  usage(): Promise<{ databaseBytes: number; mediaBytes: number }>;
}
export interface IncomingEvent {
  conversationWaId: string; conversationTitle: string; isGroup: boolean;
  messageWaId: string; senderName: string; fromMe: boolean; text: string;
  at: number; type: 'text' | 'image' | 'notice'; media?: { mime: string; download: () => Promise<Uint8Array> };
}
export interface DeliveryEvent { messageWaId: string; conversationWaId: string; status: 'accepted' | 'delivered' | 'read' }
export interface WhatsAppAdapter {
  readonly provider: 'demo' | 'baileys';
  connect(options: { onMessage: (event: IncomingEvent) => Promise<void>; onDelivery: (event: DeliveryEvent) => Promise<void>; onQr: (dataUrl: string) => void; onState: (state: ConnectionInfo['state']) => void }): Promise<void>;
  sendText(recipient: string, text: string, operationId: string): Promise<{ messageId: string }>;
  disconnect(): Promise<void>;
  logout(): Promise<void>;
  flushIncoming?(): Promise<void>;
}
export interface Bridge {
  info(): ConnectionInfo;
  qr(): string | undefined;
  sync(requestedBy: string): Promise<SyncRun>;
  send(recipient: string, text: string, operationId: string, beforeSend?: () => Promise<void>): Promise<{ messageId: string }>;
  messageIdFor(operationId: string): string;
  disconnect(): Promise<void>;
  logout(): Promise<void>;
}
export interface MediaStorage {
  put(id: string, bytes: Uint8Array, mime: string): Promise<{ objectPath: string }>;
  get(path: string): Promise<Uint8Array>;
  remove(path: string): Promise<void>;
}
export interface ViewCommon { viewer?: Viewer; csrfToken: string; path: string; error?: string; notice?: string; requestId: string; connection: ConnectionInfo; demo: boolean }
export type PageView = ViewCommon & (
  | { page: 'login' }
  | { page: 'inbox' | 'chats'; conversations: Conversation[]; query: string; nextCursor?: string }
  | { page: 'chat'; conversation: Conversation; messages: Message[]; olderCursor?: string; draft?: Draft; policy: ContactPolicy; outbox: OutboxItem[] }
  | { page: 'approvals'; items: Array<{ draft: Draft; conversation: Conversation }> }
  | { page: 'outbox'; items: Array<{ item: OutboxItem; conversation?: Conversation }>; nextCursor?: string }
  | { page: 'sync'; runs: SyncRun[] }
  | { page: 'settings'; users: Viewer[]; policies: Array<{ policy: ContactPolicy; conversation: Conversation }>; qrDataUrl?: string; usage: { databaseBytes: number; mediaBytes: number }; totpEnabled: boolean; totpSetup?: { secret: string; uri: string }; nextCursor?: string }
  | { page: 'import'; conversation: Conversation; preview?: Message[]; importToken?: string; importCount?: number }
  | { page: 'error'; status: number; message: string }
);
