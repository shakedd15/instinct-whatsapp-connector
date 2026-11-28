import assert from 'node:assert/strict';
import test from 'node:test';
import type { ContactPolicy, Conversation, Draft, Message, OutboxItem, PageView, ViewCommon, Viewer } from '../src/shared/types.js';
import { renderPage } from '../src/web/render.js';

const owner: Viewer = { id: 'owner-id', username: 'shaked', role: 'owner' };
const agent: Viewer = { id: 'agent-id', username: 'helper', role: 'agent' };
const common: ViewCommon = {
  viewer: owner,
  csrfToken: 'ui-csrf-token',
  requestId: 'ui-request-id',
  path: '/inbox',
  connection: { state: 'connected', provider: 'demo' },
  demo: true,
};
const conversation: Conversation = {
  id: 'chat-id', waId: 'chat-wa-id', title: 'רוני Levi', isGroup: false,
  preview: 'אפשר לדבר היום?', lastMessageAt: 1700000000000,
  lastIncomingAt: 1700000000000, lastOutgoingAt: 0,
  pending: true, contextVersion: 3, historyComplete: false,
};
const policy: ContactPolicy = { id: 'chat-id', readAllowed: true, autoReply: false, maxPerDay: 5, style: '' };
const draft: Draft = {
  id: 'draft-id', conversationId: conversation.id, text: 'נדבר מחר', status: 'draft',
  revision: 2, contextVersion: 3, createdAt: 1700000000000, updatedAt: 1700000000000, createdBy: owner.id,
};
const message: Message = {
  id: 'message-id', conversationId: conversation.id, waId: 'wa-message-id', senderName: 'רוני',
  fromMe: false, text: 'הנה תמונה', at: 1700000000000, type: 'image', mediaId: 'media-id', source: 'whatsapp',
};
const chat: PageView = {
  ...common, page: 'chat', path: '/chats/chat-id', conversation, policy,
  draft, messages: [message], olderCursor: '1700000000000:older_id', outbox: [],
};

function postForm(html: string, action: string): string {
  const form = [...html.matchAll(/<form\b([^>]*)>[^]*?<\/form>/gu)].find(([, attributes]) =>
    attributes?.includes(`action="${action}"`) && /\bmethod="post"/iu.test(attributes),
  );
  assert.ok(form, `Expected a POST form for ${action}`);
  assert.match(form[0], /name="_csrf"[^>]*value="ui-csrf-token"/u);
  assert.match(form[0], /name="requestId"[^>]*value="ui-request-id"/u);
  assert.match(form[0], /<button\b[^>]*type="submit"/u);
  return form[0];
}

test('the Hebrew login form accepts credentials and an authenticator code without script', () => {
  const html = renderPage({ ...common, viewer: undefined, path: '/login', page: 'login' });
  assert.match(html, /^<!doctype html><html lang="he" dir="rtl">/u);
  for (const field of ['username', 'password', 'code']) {
    const form = postForm(html, '/login');
    assert.match(form, new RegExp(`<label[^>]*for="${field}"`, 'u'));
    assert.match(form, new RegExp(`name="${field}"`, 'u'));
  }
  assert.match(html, /type="password"/u);
  assert.doesNotMatch(html, /name="password"[^>]*value=/u);
});

test('inbox browsing exposes the waiting filter and opens a conversation', () => {
  const html = renderPage({ ...common, page: 'inbox', conversations: [conversation], query: 'רוני' });
  assert.match(html, /href="\/chats\?pending=1/u);
  assert.match(html, /href="\/chats\/chat-id"/u);
  assert.match(html, /רוני Levi/u);
  assert.match(html, /אפשר לדבר היום/u);
  assert.match(html, /ממתינה למענה/u);
});

test('the conversation renders authenticated media, older messages, and distinct draft actions', () => {
  const html = renderPage(chat);
  assert.match(html, /<img\b[^>]*src="\/media\/media-id"/u);
  assert.match(html, /href="\/chats\/chat-id\?before=1700000000000%3Aolder_id"/u);
  assert.match(html, /href="\/chats\/chat-id\/export"/u);
  assert.match(html, /href="\/chats\/chat-id\/import"/u);
  const editForm = postForm(html, '/chats/chat-id/drafts');
  assert.match(editForm, /name="draftId"[^>]*value="draft-id"/u);
  assert.match(editForm, /name="revision"[^>]*value="2"/u);
  assert.match(editForm, /name="contextVersion"[^>]*value="3"/u);
  assert.match(editForm, /<textarea\b[^>]*name="text"/u);
  const approvalForm = postForm(html, '/drafts/draft-id/approve');
  assert.match(approvalForm, /name="revision"[^>]*value="2"/u);
  assert.match(approvalForm, /name="contextVersion"[^>]*value="3"/u);
  const sendForm = postForm(renderPage({ ...chat, draft: { ...draft, status: 'approved' } }), '/drafts/draft-id/send');
  assert.match(sendForm, /name="revision"[^>]*value="2"/u);
  assert.match(sendForm, /name="contextVersion"[^>]*value="3"/u);
  const resolveForm = postForm(html, '/chats/chat-id/resolve');
  assert.match(resolveForm, /name="contextVersion"[^>]*value="3"/u);
});

test('an agent cannot access owner approval controls, including in an owner view model', () => {
  const html = renderPage({ ...chat, viewer: agent, draft: { ...draft, status: 'approved' } });
  assert.doesNotMatch(html, /\/drafts\/draft-id\/approve|href="\/approvals"|href="\/chats\/chat-id\/import"/u);
  postForm(html, '/drafts/draft-id/send');
  const approvalPage = renderPage({ ...common, viewer: agent, page: 'approvals', items: [{ draft, conversation }] });
  assert.doesNotMatch(approvalPage, /נדבר מחר|\/drafts\/draft-id\/approve/u);
});

test('stale draft text is read-only and can be used to start a fresh draft', () => {
  const html = renderPage({ ...chat, conversation: { ...conversation, contextVersion: 4 }, draft: { ...draft, status: 'stale' } });
  assert.doesNotMatch(html, /\/drafts\/draft-id\/(?:approve|send)/u);
  const freshForm = postForm(html, '/chats/chat-id/drafts');
  assert.doesNotMatch(freshForm, /name="(?:draftId|revision)"/u);
  assert.match(freshForm, /name="contextVersion"[^>]*value="4"/u);
  assert.match(html, /readonly/iu);
});

test('message and contact text are escaped in the browser response', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const html = renderPage({ ...chat, conversation: { ...conversation, title: hostile }, messages: [{ ...message, text: hostile }] });
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/u);
  assert.doesNotMatch(html, /<img src=x/u);
});

test('settings expose pairing, access policy, TOTP, and backup forms only to an owner', () => {
  const settings: PageView = {
    ...common, page: 'settings', path: '/settings', users: [owner, agent],
    policies: [{ policy, conversation }], usage: { databaseBytes: 2048, mediaBytes: 1024 },
    qrDataUrl: 'data:image/png;base64,AAAA', totpEnabled: false,
    totpSetup: { secret: 'TESTSECRET', uri: 'otpauth://totp/Test' }, nextCursor: '1700000000000:next/policy',
  };
  const forms = ['/settings/users', '/settings/users/agent-id/revoke', '/settings/policies/chat-id', '/settings/whatsapp/connect', '/settings/whatsapp/disconnect', '/settings/whatsapp/logout', '/settings/totp/setup', '/settings/totp/enable', '/settings/backup', '/settings/restore'];
  const html = renderPage(settings);
  for (const action of forms) postForm(html, action);
  assert.match(html, /<img\b[^>]*src="data:image\/png;base64,AAAA"/u);
  assert.match(html, /TESTSECRET/u);
  assert.match(html, /href="\/settings\?before=1700000000000%3Anext%2Fpolicy"[^>]*>[^]*?טען עוד/u);
  const restricted = renderPage({ ...settings, viewer: agent });
  for (const action of forms) assert.ok(!restricted.includes(`action="${action}"`));
  assert.doesNotMatch(restricted, /AAAA|TESTSECRET/u);
});

test('outbox distinguishes unknown delivery and failure without offering a resend', () => {
  const item: OutboxItem = {
    id: 'item-id', draftId: draft.id, conversationId: conversation.id, text: draft.text,
    recipient: conversation.waId, requestId: 'send-id', status: 'unknown', createdAt: 1700000000000,
    updatedAt: 1700000000000, requestedBy: owner.id, contextVersion: 3,
  };
  const html = renderPage({ ...common, page: 'outbox', items: [{ item, conversation }, { item: { ...item, id: 'failed-id', status: 'failed' } }] });
  assert.match(html, /סטטוס לא ודאי/u);
  assert.match(html, /השליחה נכשלה/u);
  assert.doesNotMatch(html, /action="\/[^" ]*(?:send|dispatch)"/u);
});

test('import needs an explicit preview and confirmation before applying an archive', () => {
  const view: PageView = { ...common, page: 'import', conversation };
  const start = renderPage(view);
  const previewForm = postForm(start, '/chats/chat-id/import/preview');
  assert.match(previewForm, /<input\b[^>]*name="selfNames"/u);
  assert.match(previewForm, /<textarea\b[^>]*name="archive"/u);
  assert.doesNotMatch(start, /action="\/chats\/chat-id\/import\/confirm"/u);
  const confirm = renderPage({ ...view, preview: [message], importToken: 'token-from-preview', importCount: 123 });
  assert.match(confirm, /בארכיון נמצאו 123 הודעות/u);
  assert.match(postForm(confirm, '/chats/chat-id/import/confirm'), /name="importToken"[^>]*value="token-from-preview"/u);
});

test('sync status has a manual refresh and a separate sync action', () => {
  const html = renderPage({ ...common, page: 'sync', path: '/sync', runs: [] });
  postForm(html, '/sync');
  assert.match(html, /href="\/sync"[^>]*>[^]*?רענון/u);
});

test('approval queue submits the displayed draft revision and conversation version', () => {
  const html = renderPage({ ...common, page: 'approvals', items: [{ draft, conversation }] });
  assert.match(html, /נדבר מחר/u);
  const form = postForm(html, '/drafts/draft-id/approve');
  assert.match(form, /name="revision"[^>]*value="2"/u);
  assert.match(form, /name="contextVersion"[^>]*value="3"/u);
});

test('a group chat never offers a send form', () => {
  const html = renderPage({ ...chat, conversation: { ...conversation, isGroup: true }, draft: { ...draft, status: 'approved' } });
  assert.doesNotMatch(html, /action="\/drafts\/draft-id\/send"/u);
});


test('outbox shows the preparing phase before contacting WhatsApp', () => {
  const item: OutboxItem = {
    id: 'item-id', draftId: draft.id, conversationId: conversation.id, text: draft.text,
    recipient: conversation.waId, requestId: 'send-id', status: 'preparing', createdAt: 1700000000000,
    updatedAt: 1700000000000, requestedBy: owner.id, contextVersion: 3,
  };
  const html = renderPage({ ...common, page: 'outbox', items: [{ item, conversation }] });
  assert.match(html, /בהכנה לשליחה/u);
});


test('conversation pagination preserves the current search and pending filter', () => {
  const view = { ...common, conversations: [conversation], query: 'Roni & Levi', nextCursor: '1700000000000:older/cursor' };
  const chats = renderPage({ ...view, page: 'chats', path: '/chats?q=Roni%20%26%20Levi&pending=1&before=old' });
  assert.match(chats, /href="\/chats\?before=1700000000000%3Aolder%2Fcursor&amp;q=Roni%20%26%20Levi&amp;pending=1"[^>]*>[^]*?טען עוד/u);
  const inbox = renderPage({ ...view, page: 'inbox', path: '/inbox' });
  assert.match(inbox, /href="\/inbox\?before=1700000000000%3Aolder%2Fcursor&amp;q=Roni%20%26%20Levi"/u);
});

test('the outbox offers continuation for queued requests by their requester', () => {
  const item: OutboxItem = {
    id: 'queued-id', draftId: draft.id, conversationId: conversation.id, text: draft.text,
    recipient: conversation.waId, requestId: 'send-id', status: 'queued', createdAt: 1700000000000,
    updatedAt: 1700000000000, requestedBy: agent.id, contextVersion: 3,
  };
  const view = { ...common, viewer: agent, page: 'outbox' as const, items: [{ item, conversation }], nextCursor: '1700000000000:next/outbox' };
  const html = renderPage(view);
  assert.match(postForm(html, '/outbox/queued-id/dispatch'), /המשך שליחה/u);
  assert.match(html, /href="\/outbox\?before=1700000000000%3Anext%2Foutbox"/u);
  const differentRequester = renderPage({ ...view, items: [{ item: { ...item, requestedBy: owner.id }, conversation }] });
  assert.doesNotMatch(differentRequester, /action="\/outbox\/queued-id\/dispatch"/u);
});
