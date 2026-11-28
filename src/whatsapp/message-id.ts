import {createHash} from 'node:crypto';
import type {WhatsAppAdapter} from '../shared/types.js';

export function providerMessageId(provider: WhatsAppAdapter['provider'], operationId: string) {
  const digest = createHash('sha256').update(operationId).digest('hex');
  return provider === 'demo' ? 'demo-out-' + digest.slice(0, 24) : digest.slice(0, 32).toUpperCase();
}
