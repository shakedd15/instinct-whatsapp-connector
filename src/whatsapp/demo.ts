import {providerMessageId} from './message-id.js';
import type {IncomingEvent, WhatsAppAdapter} from '../shared/types.js';

const people = [
  ['972500000001@s.whatsapp.net', 'נועה', 'בוקר טוב, אפשר לתאם פגישה לשבוע הבא?'],
  ['972500000002@s.whatsapp.net', 'דניאל', 'תודה על העדכון. קיבלתי את המסמך.'],
  ['120000000003@g.us', 'צוות הפרויקט', 'מי פנוי לעבור יחד על הסקיצה?']
] as const;

export function createDemoAdapter(): WhatsAppAdapter {
  let active: Parameters<WhatsAppAdapter['connect']>[0] | undefined;
  return {
    provider: 'demo',
    async connect(options) {
      active = options;
      options.onState('connected');
      for (const [index, [id, title, text]] of people.entries()) {
        if (active !== options) throw new Error('BRIDGE_STOPPED');
        const isGroup = id.endsWith('@g.us');
        const event: IncomingEvent = {
          conversationWaId: id, conversationTitle: title, isGroup, senderName: isGroup ? 'אורי' : title,
          messageWaId: 'demo-in-' + index, text, type: 'text', fromMe: false, at: Date.UTC(2026, 9, 19, 8, 12 + index)
        };
        await options.onMessage(event);
      }
    },
    async sendText(recipient, text, operationId) {
      if (!active) throw new Error('WHATSAPP_OFFLINE');
      const id = providerMessageId('demo', operationId);
      await active.onMessage({conversationWaId: recipient, conversationTitle: people.find(p => p[0] === recipient)?.[1] ?? recipient,
        isGroup: recipient.endsWith('@g.us'), messageWaId: id, senderName: 'אני', fromMe: true, text, at: Date.now(), type: 'text'});
      return {messageId: id};
    },
    async disconnect() { active = undefined; },
    async logout() { active = undefined; }
  };
}
