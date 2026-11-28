import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { Message } from '../src/shared/types.js';
import { exportLine, parseArchive } from '../src/conversations/archive.js';

const options = { conversationId: 'chat-123', selfNames: ['שקד', 'My Name'] };

test('imports both archive headers while retaining mixed direction and multiline message content', () => {
  const messages = parseArchive([
    '\u200e[05/01/2025, 09:01:05] \u202aשקד\u202c: \u200fבוקר טוב 👋',
    '  זה החלק השני של ההודעה',
    '',
    'English too',
    '05/01/2025, 09:02 - Roni בן: OK!',
    '05/01/2025, 09:03 - My Name: תודה',
  ].join('\r\n') + '\r\n', options);
  assert.deepEqual(messages.map(message => ({ sender: message.senderName, text: message.text, fromMe: message.fromMe, at: new Date(message.at).toISOString() })), [
    { sender: 'שקד', text: '\u200fבוקר טוב 👋\n  זה החלק השני של ההודעה\n\nEnglish too', fromMe: true, at: '2025-01-05T07:01:05.000Z' },
    { sender: 'Roni בן', text: 'OK!', fromMe: false, at: '2025-01-05T07:02:00.000Z' },
    { sender: 'My Name', text: 'תודה', fromMe: true, at: '2025-01-05T07:03:00.000Z' },
  ]);
  assert.ok(messages.every(message => message.source === 'import' && message.type === 'text' && message.conversationId === 'chat-123'));
});

test('omits timestamped notices without a sender and preserves the surrounding message boundaries', () => {
  const messages = parseArchive([
    '[05/01/2025, 09:00] Messages and calls are end-to-end encrypted',
    'Continuation of notice',
    '[05/01/2025, 09:01] Roni: hey',
    '05/01/2025, 09:02 - someone changed the group name',
    '[05/01/2025, 09:03] אני: חזרתי',
  ].join('\n'), options);
  assert.deepEqual(messages.map(message => [message.text, message.fromMe]), [['hey', false], ['חזרתי', false]]);
});

test('assigns equal repeated messages distinct deterministic occurrence IDs', () => {
  const archive = '[05/01/2025, 09:01] Roni: hi\n[05/01/2025, 09:01] Roni: hi';
  const original = parseArchive(archive, options);
  const importedAgain = parseArchive(archive, { ...options, selfNames: ['Roni'] });
  const expected = [0, 1].map(index => createHash('sha256').update(`import:chat-123:1736060460000:Roni:hi:${index}`).digest('hex'));
  assert.deepEqual(original.map(message => message.id), expected);
  assert.deepEqual(importedAgain.map(message => message.id), expected);
  assert.ok(importedAgain.every(message => message.fromMe));
});

test('uses Jerusalem summer time and chooses the earlier valid instant when a fall-back time repeats', () => {
  const [summer, repeated] = parseArchive('[01/07/2024, 10:00] Roni: summer\n[27/10/2024, 01:30] Roni: repeated', options);
  assert.equal(new Date(summer!.at).toISOString(), '2024-07-01T07:00:00.000Z');
  assert.equal(new Date(repeated!.at).toISOString(), '2024-10-26T22:30:00.000Z');
});

test('rejects bad calendar values, spring-forward gaps, and text without a message header', () => {
  for (const archive of ['[29/02/2023, 10:00] Ron: a', '[29/03/2024, 02:30] Ron: b', '[01/01/2025, 25:00] Ron: c', 'unstructured message content']) {
    assert.throws(() => parseArchive(archive, options), { code: 'INVALID_ARCHIVE' });
  }
});

test('limits archive bytes and the number of actual messages', () => {
  assert.throws(() => parseArchive('א'.repeat(524289), options), { code: 'ARCHIVE_TOO_LARGE', status: 413 });
  const tooManyMessages = `${'[05/01/2025, 09:01] Roni: hi\n'.repeat(5001)}`;
  assert.throws(() => parseArchive(tooManyMessages, options), { code: 'ARCHIVE_TOO_LARGE', status: 413 });
});

test('exports a Jerusalem timestamp, sender, multiline body, and media placeholders', () => {
  const base: Message = {
    id: 'one', conversationId: 'chat-123', waId: 'wa-1', senderName: 'שקד', fromMe: true,
    at: Date.parse('2025-07-01T07:25:45Z'), type: 'text', source: 'whatsapp', text: 'היי\nمرحبا',
  };
  assert.equal(exportLine(base), '[01/07/2025, 10:25] שקד: היי\nمرحبا');
  assert.equal(exportLine({ ...base, type: 'image', text: '' }), '[01/07/2025, 10:25] שקד: [תמונה]');
  assert.equal(exportLine({ ...base, type: 'notice', senderName: '', text: '' }), '[01/07/2025, 10:25] מערכת: [הודעת מערכת]');
});
