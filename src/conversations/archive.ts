import { hash } from '../security/crypto.js';
import type { Message } from '../shared/types.js';
import { AppError } from './service.js';

const maxBytes = 1024 * 1024;
const maxMessages = 5000;
const hourMs = 60 * 60 * 1000;
const directionMark = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const directionMarks = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const bracketHeader = /^\[(\d{1,2})\/(\d{1,2})\/(\d{4}),[\t \u00a0\u202f]+(\d{1,2}):(\d{2})(?::(\d{2}))?\][\t \u00a0\u202f]+(.*)$/su;
const dashHeader = /^(\d{1,2})\/(\d{1,2})\/(\d{4}),[\t \u00a0\u202f]+(\d{1,2}):(\d{2})(?::(\d{2}))?[\t \u00a0\u202f]+-[\t \u00a0\u202f]+(.*)$/su;
const senderAndBody = /^(.*?):[\t \u00a0\u202f](.*)$/su;
const jerusalem = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem', calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

type CivilTime = [year: number, month: number, day: number, hour: number, minute: number, second: number];
type PendingMessage = { at: number; sender: string; lines: string[] };

function normalizedName(name: string): string {
  return name.replace(directionMarks, '').trim().normalize('NFC');
}

function localParts(at: number): CivilTime {
  const parts = new Map(jerusalem.formatToParts(at).map(part => [part.type, Number(part.value)]));
  return [Number(parts.get('year')), Number(parts.get('month')), Number(parts.get('day')), Number(parts.get('hour')), Number(parts.get('minute')), Number(parts.get('second'))];
}

function utcParts(date: Date): CivilTime {
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
}

function utcDate([year, month, day, hour, minute, second]: CivilTime): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second);
  return date;
}

function sameTime(a: CivilTime, b: CivilTime): boolean {
  return a.every((value, index) => value === b[index]);
}

function jerusalemInstant(civil: CivilTime): number {
  const utc = utcDate(civil);
  if (civil[0] < 1 || !sameTime(civil, utcParts(utc))) throw new AppError('INVALID_ARCHIVE');
  const nominal = utc.valueOf();
  // Sample both sides so a clock change can contribute both possible UTC offsets.
  const offsets = new Set([-36, 0, 36].map(hours => {
    const probe = nominal + hours * hourMs;
    return utcDate(localParts(probe)).valueOf() - probe;
  }));
  const candidates = [...offsets].map(offset => nominal - offset).filter(at => sameTime(civil, localParts(at)));
  if (!candidates.length) throw new AppError('INVALID_ARCHIVE');
  return Math.min(...candidates);
}

function originalBody(line: string, headerLength: number): string {
  let index = 0;
  let visible = 0;
  while (visible < headerLength && index < line.length) {
    if (!directionMark.test(line.charAt(index))) visible++;
    index++;
  }
  return line.slice(index);
}

export function parseArchive(text: string, { conversationId, selfNames }: { conversationId: string; selfNames: string[] }): Message[] {
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new AppError('ARCHIVE_TOO_LARGE', 413);
  const names = new Set(selfNames.map(normalizedName).filter(Boolean));
  if (!names.size) throw new AppError('INVALID_ARCHIVE');
  const messages: Message[] = [];
  const stamps = new Map<string, number>();
  const occurrences = new Map<string, number>();
  const lines = text.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u);
  if (lines.at(-1) === '') lines.pop();
  let current: PendingMessage | undefined;
  let sawHeader = false;

  function finishMessage(): void {
    if (!current) return;
    if (messages.length >= maxMessages) throw new AppError('ARCHIVE_TOO_LARGE', 413);
    const { at, sender } = current;
    const body = current.lines.join('\n');
    const identity = `import:${conversationId}:${at}:${sender}:${body}`;
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    const id = hash(`${identity}:${occurrence}`);
    messages.push({
      id, conversationId, waId: id, senderName: sender, text: body, at,
      fromMe: names.has(sender), type: 'text', source: 'import',
    });
    current = undefined;
  }

  for (const line of lines) {
    const clean = line.replace(directionMarks, '');
    const header = bracketHeader.exec(clean) ?? dashHeader.exec(clean);
    if (!header) {
      if (current) current.lines.push(line);
      else if (!sawHeader && clean.trim()) throw new AppError('INVALID_ARCHIVE');
      continue;
    }

    finishMessage();
    sawHeader = true;
    const key = header.slice(1, 7).join('/');
    let at = stamps.get(key);
    if (at === undefined) {
      at = jerusalemInstant([Number(header[3]), Number(header[2]), Number(header[1]), Number(header[4]), Number(header[5]), Number(header[6] ?? 0)]);
      stamps.set(key, at);
    }
    const match = senderAndBody.exec(header[7] ?? '');
    const sender = match?.[1] ? normalizedName(match[1]) : '';
    if (!sender || !match) continue;
    current = { at, sender, lines: [originalBody(line, clean.length - (match[2]?.length ?? 0))] };
  }
  finishMessage();
  if (!messages.length) throw new AppError('INVALID_ARCHIVE');
  return messages;
}

export function exportLine(message: Message): string {
  const [year, month, day, hour, minute] = localParts(message.at);
  const two = (value: number) => String(value).padStart(2, '0');
  const sender = message.senderName.replace(/[\r\n]+/gu, ' ').trim() || (message.type === 'notice' ? 'מערכת' : 'איש קשר');
  const placeholder = message.type === 'image' ? '[תמונה]' : message.type === 'notice' ? '[הודעת מערכת]' : '';
  const body = placeholder && message.text ? `${placeholder} ${message.text}` : placeholder || message.text;
  return `[${two(day)}/${two(month)}/${String(year).padStart(4, '0')}, ${two(hour)}:${two(minute)}] ${sender}: ${body}`;
}
