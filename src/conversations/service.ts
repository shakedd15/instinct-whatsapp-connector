import { randomUUID } from 'node:crypto';
import { hash } from '../security/crypto.js';
import type { Approval, AuditEvent, Bridge, ContactPolicy, Conversation, DeliveryEvent, Draft, IncomingEvent, Message, OutboxItem, Store, Transaction, Viewer } from '../shared/types.js';

export class AppError extends Error {
  constructor(public code: string, public status=400) { super(code); }
}
export const conversationIdFor = (waId:string) => hash(`chat:${waId}`);
export const messageIdFor = (chat:string,message:string) => hash(`message:${chat}:${message}`);
export function requireOwner(viewer:Viewer): void { if(viewer.role!=='owner') throw new AppError('OWNER_REQUIRED',403); }
export const defaultPolicy = (id:string):ContactPolicy => ({id,readAllowed:false,autoReply:false,maxPerDay:5,style:''});
export async function recordAudit(tx:Transaction,actorId:string,action:string,targetId:string,result='ok'):Promise<void> {
  const event:AuditEvent={id:randomUUID(),at:Date.now(),actorId,action,targetId,result};
  await tx.put({kind:'audit',id:event.id,scope:actorId,sortKey:event.at,value:event});
}
export function createDomain({store,bridge,now=Date.now}:{store:Store;bridge:Bridge;now?:()=>number}) {
  async function getConversation(viewer:Viewer,id:string,reader:Pick<Store,'get'>=store):Promise<Conversation> {
    const conversation=await reader.get<Conversation>('conversation',id);
    if(!conversation) throw new AppError('CONVERSATION_NOT_FOUND',404);
    const policy=await reader.get<ContactPolicy>('policy',id);
    if(viewer.role==='agent' && policy?.readAllowed!==true) throw new AppError('CONVERSATION_FORBIDDEN',403);
    return conversation;
  }
  const deliveryRank = {accepted:1, delivered:2, read:3};
  type Delivery = DeliveryEvent['status'];
  type ProviderIndex = {outboxId:string; startedAt:number};
  const indexKey = (recipient:string, providerId:string) => 'provider:' + messageIdFor(recipient,providerId);

  async function invalidate(tx:Transaction,conversationId:string) {
    for(const status of ['draft','approved','queued']) {
      for(;;) {
        const drafts=await tx.list<Draft>('draft',{scope:conversationId,status,limit:100});
        for(const draft of drafts) {
          await tx.put({kind:'draft',id:draft.id,scope:conversationId,sortKey:draft.updatedAt,status:'stale',value:{...draft,status:'stale'}});
          await tx.remove('approval',draft.id);
        }
        if(drafts.length<100) break;
      }
    }
    for(const status of ['queued','preparing']) {
      for(;;) {
        const items=await tx.list<OutboxItem>('outbox',{scope:conversationId,status,limit:100});
        for(const item of items) await tx.put({kind:'outbox',id:item.id,scope:conversationId,status:'cancelled',sortKey:item.createdAt,value:{...item,status:'cancelled',updatedAt:now(),errorCode:'CONTEXT_CHANGED'}});
        if(items.length<100) break;
      }
    }
  }

  async function indexOperation(tx:Transaction,item:OutboxItem,providerId:string,startedAt:number) {
    await tx.put<ProviderIndex>({kind:'setting',id:indexKey(item.recipient,providerId),value:{outboxId:item.id,startedAt}});
  }
  async function findOperation(tx:Transaction,recipient:string,providerId:string) {
    const key=indexKey(recipient,providerId);
    let index=await tx.get<ProviderIndex>('setting',key);
    if(!index) {
      // Build the index once for conversations containing outbox rows created before it existed.
      const chatId=conversationIdFor(recipient);
      const indexedChat='provider-indexed:'+chatId;
      if(await tx.get('setting',indexedChat)) return;
      let before:number|undefined, beforeId:string|undefined;
      for(;;) {
        const items:OutboxItem[]=await tx.list<OutboxItem>('outbox',{scope:chatId,before,beforeId,limit:100});
        for(const item of items) if(item.waMessageId && !await tx.get('setting',indexKey(item.recipient,item.waMessageId))) {
          await indexOperation(tx,item,item.waMessageId,item.createdAt);
        }
        if(items.length<100) break;
        const last=items.at(-1)!; before=last.createdAt; beforeId=last.id;
      }
      await tx.put({kind:'setting',id:indexedChat,value:true});
      index=await tx.get<ProviderIndex>('setting',key);
    }
    if(!index) return;
    const item=await tx.get<OutboxItem>('outbox',index.outboxId);
    if(item?.recipient===recipient && item.waMessageId===providerId &&
       ['sending','unknown','accepted','delivered'].includes(item.status)) return {item,startedAt:index.startedAt};
  }
  async function confirmOperation(tx:Transaction,item:OutboxItem,delivery:Delivery) {
    const status=(delivery==='accepted' && item.status!=='delivered')?'accepted':'delivered';
    if(item.status!==status || item.errorCode) {
      await tx.put({kind:'outbox',id:item.id,scope:item.conversationId,status,sortKey:item.createdAt,value:{...item,status,updatedAt:now(),errorCode:undefined}});
      await recordAudit(tx,item.requestedBy,'send.'+status,item.id);
    }
    const draft=await tx.get<Draft>('draft',item.draftId);
    if(draft && draft.status!=='sent') await tx.put({kind:'draft',id:draft.id,scope:draft.conversationId,status:'sent',sortKey:draft.updatedAt,value:{...draft,status:'sent'}});
  }
  async function recordMessage(tx:Transaction,event:IncomingEvent,delivery?:Delivery):Promise<Conversation> {
    const id=conversationIdFor(event.conversationWaId);
    const messageId=messageIdFor(event.conversationWaId,event.messageWaId);
    let conversation=await tx.get<Conversation>('conversation',id);
    const existing=await tx.get<Message>('message',messageId);
    if(existing && conversation) {
      if(delivery && existing.fromMe && deliveryRank[delivery]>(existing.delivery?deliveryRank[existing.delivery]:0))
        await tx.put({kind:'message',id:messageId,scope:id,sortKey:existing.at,value:{...existing,delivery}});
      return conversation;
    }
    conversation ??= {id,waId:event.conversationWaId,title:event.conversationTitle,isGroup:event.isGroup,preview:'',lastMessageAt:0,lastIncomingAt:0,lastOutgoingAt:0,pending:false,contextVersion:0,historyComplete:false};
    const isLatest=event.at>conversation.lastMessageAt || (event.at===conversation.lastMessageAt && (event.fromMe || conversation.lastOutgoingAt!==event.at));
    const lastIncomingAt=event.fromMe?conversation.lastIncomingAt:Math.max(conversation.lastIncomingAt,event.at);
    const lastOutgoingAt=event.fromMe?Math.max(conversation.lastOutgoingAt,event.at):conversation.lastOutgoingAt;
    // Older manually resolved records only have the pending flag.
    const resolvedThroughAt=conversation.resolvedThroughAt ?? (!conversation.pending && conversation.lastIncomingAt>conversation.lastOutgoingAt?conversation.lastIncomingAt:0);
    conversation={...conversation,title:event.conversationTitle || conversation.title,contextVersion:conversation.contextVersion+1,
      historyStart:Math.min(conversation.historyStart ?? event.at,event.at),
      lastMessageAt:Math.max(conversation.lastMessageAt,event.at),
      lastIncomingAt,lastOutgoingAt,resolvedThroughAt,
      preview:isLatest?(event.text || (event.type==='image'?'[תמונה]':'')):conversation.preview,
      pending:lastIncomingAt>Math.max(lastOutgoingAt,resolvedThroughAt)};
    const message:Message={id:messageId,conversationId:id,waId:event.messageWaId,senderName:event.senderName,fromMe:event.fromMe,text:event.text,at:event.at,type:event.type,source:'whatsapp',delivery};
    await tx.put({kind:'message',id:messageId,scope:id,sortKey:event.at,value:message});
    await tx.put({kind:'conversation',id,sortKey:conversation.lastMessageAt,status:conversation.pending?'pending':'resolved',value:conversation});
    await invalidate(tx,id);
    return conversation;
  }
  async function ingest(event:IncomingEvent):Promise<Conversation> {
    return store.transaction(async tx=>{
      const match=event.fromMe?await findOperation(tx,event.conversationWaId,event.messageWaId):undefined;
      const conversation=await recordMessage(tx,event,match?'accepted':undefined);
      if(match) await confirmOperation(tx,match.item,'accepted');
      return conversation;
    });
  }
  async function ingestDelivery(event:DeliveryEvent):Promise<void> {
    await store.transaction(async tx => {
      const chatId=conversationIdFor(event.conversationWaId);
      const match=await findOperation(tx,event.conversationWaId,event.messageWaId);
      if(match) {
        const conversation=await tx.get<Conversation>('conversation',chatId);
        if(!conversation) return;
        await recordMessage(tx,{...event,conversationTitle:conversation.title,isGroup:conversation.isGroup,
          fromMe:true,senderName:'אני',text:match.item.text,type:'text',at:match.startedAt},event.status);
        await confirmOperation(tx,match.item,event.status);
      } else {
        const id=messageIdFor(event.conversationWaId,event.messageWaId);
        const message=await tx.get<Message>('message',id);
        if(message?.fromMe && deliveryRank[event.status]>(message.delivery?deliveryRank[message.delivery]:0))
          await tx.put({kind:'message',id,scope:chatId,sortKey:message.at,value:{...message,delivery:event.status}});
      }
    });
  }
  async function saveDraft(viewer:Viewer,input:{conversationId:string;contextVersion:number;text:string;requestId:string;draftId?:string;revision?:number}):Promise<Draft> {
    const text=input.text.trim();
    if(!text || [...text].length>10_000) throw new AppError('INVALID_MESSAGE_LENGTH');
    return store.transaction(async tx => {
      const conversation=await getConversation(viewer,input.conversationId,tx);
      const id=input.draftId || hash(`draft:${viewer.id}:${input.requestId}`);
      const existing=await tx.get<Draft>('draft',id);
      if(existing && !input.draftId) {
        if(existing.text!==text || existing.conversationId!==conversation.id) throw new AppError('IDEMPOTENCY_CONFLICT',409);
        return existing;
      }
      if(input.contextVersion!==conversation.contextVersion) throw new AppError('CONTEXT_CHANGED',409);
      if(existing && (existing.conversationId!==conversation.id || existing.revision!==input.revision || !['draft','approved'].includes(existing.status))) throw new AppError('DRAFT_CHANGED',409);
      if(input.draftId && !existing) throw new AppError('DRAFT_NOT_FOUND',404);
      const draft:Draft={id,conversationId:conversation.id,text,revision:(existing?.revision ?? 0)+1,contextVersion:conversation.contextVersion,createdAt:existing?.createdAt ?? now(),updatedAt:now(),createdBy:existing?.createdBy ?? viewer.id,status:'draft'};
      await tx.remove('approval',id);
      await tx.put({kind:'draft',id,scope:conversation.id,status:draft.status,sortKey:draft.updatedAt,value:draft});
      await recordAudit(tx,viewer.id,'draft.saved',id);
      return draft;
    });
  }
  async function approveDraft(viewer:Viewer,id:string,expected:{revision:number;contextVersion:number}):Promise<void> {
    requireOwner(viewer);
    await store.transaction(async tx => {
      const draft=await tx.get<Draft>('draft',id);
      if(!draft || !['draft','approved'].includes(draft.status)) throw new AppError('DRAFT_NOT_FOUND',404);
      if(draft.revision!==expected.revision || draft.contextVersion!==expected.contextVersion) throw new AppError('DRAFT_CHANGED',409);
      const conversation=await getConversation(viewer,draft.conversationId,tx);
      if(draft.contextVersion!==conversation.contextVersion) throw new AppError('CONTEXT_CHANGED',409);
      const approval:Approval={id,draftId:id,revision:draft.revision,contextVersion:draft.contextVersion,recipient:conversation.waId,textHash:hash(draft.text),approvedBy:viewer.id,expiresAt:now()+24*60*60*1000};
      await tx.put({kind:'approval',id,scope:conversation.id,sortKey:now(),value:approval});
      await tx.put({kind:'draft',id,scope:conversation.id,status:'approved',sortKey:draft.updatedAt,value:{...draft,status:'approved'}});
      await recordAudit(tx,viewer.id,'draft.approved',id);
    });
  }
  const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'});
  let cachedDay:{key:string;start:number;end:number}|undefined;
  function localDay(at:number) {
    if(cachedDay && at>=cachedDay.start && at<cachedDay.end) return cachedDay;
    const key=dayFormat.format(at);
    // Search for the two actual local midnights; DST days may have 23 or 25 hours.
    const span=36*60*60*1000;
    function boundary(low:number,high:number,entering:boolean) {
      while(high-low>1) {
        const mid=Math.floor((low+high)/2);
        if((dayFormat.format(mid)===key)===entering) high=mid;
        else low=mid;
      }
      return high;
    }
    cachedDay={key,start:boundary(at-span,at,true),end:boundary(at,at+span,false)};
    return cachedDay;
  }
  const quotaKey=(operationId:string)=>'auto-attempt:'+operationId;
  async function checkAutoQuota(tx:Transaction,policy:ContactPolicy,at:number,item?:OutboxItem,reserve=false) {
    const day=localDay(at);
    const scope='auto-day:'+policy.id+':'+day.key;
    const activeStates=['queued','preparing','sending','unknown','accepted','delivered'];
    let usage=0;
    for(const status of activeStates) usage+=await tx.count('outbox',{scope:policy.id,status,after:day.start-1,before:day.end});
    // A send created today is already indexed by its outbox creation time.
    // Earlier queued sends count on the actual transmission day as well.
    usage+=await tx.count('setting',{scope,status:'carryover'});
    const sameDay=!!item && item.createdAt>=day.start && item.createdAt<day.end;
    const prior=item?await tx.get<{day:string}>('setting',quotaKey(item.id)):undefined;
    const counted=sameDay || prior?.day===day.key;
    if(usage+(counted?0:1)>policy.maxPerDay) throw new AppError('DAILY_LIMIT',429);
    if(reserve && item && !prior) await tx.put({kind:'setting',id:quotaKey(item.id),scope,
      status:sameDay?'same-day':'carryover',sortKey:at,value:{day:day.key}});
  }
  async function validateSend(tx:Transaction,viewer:Viewer,draft:Draft,consume:boolean,item?:OutboxItem,reserve=false,at=now()):Promise<Conversation> {
    const conversation=await getConversation(viewer,draft.conversationId,tx);
    if(conversation.isGroup) throw new AppError('GROUP_SEND_DISABLED',403);
    if(item && (draft.status!=='queued' || draft.conversationId!==item.conversationId || conversation.waId!==item.recipient || draft.text!==item.text || draft.contextVersion!==item.contextVersion)) throw new AppError('AUTHORIZATION_CHANGED',409);
    if(draft.contextVersion!==conversation.contextVersion || draft.status==='stale') throw new AppError('CONTEXT_CHANGED',409);
    const policy=await tx.get<ContactPolicy>('policy',conversation.id) ?? defaultPolicy(conversation.id);
    const auto=viewer.role==='agent' && policy.autoReply && Boolean(policy.autoUntil && policy.autoUntil>at);
    const approval=await tx.get<Approval>('approval',draft.id);
    if(!auto && (!approval || approval.expiresAt<=at || approval.revision!==draft.revision || approval.textHash!==hash(draft.text) || approval.contextVersion!==conversation.contextVersion || approval.recipient!==conversation.waId || (consume && approval.usedAt))) throw new AppError('APPROVAL_REQUIRED',403);
    if(auto) await checkAutoQuota(tx,policy,at,item,reserve);
    if(consume && !auto && approval) await tx.put({kind:'approval',id:approval.id,scope:conversation.id,sortKey:now(),value:{...approval,usedAt:now()}});
    return conversation;
  }
  async function enqueueSend(viewer:Viewer,draftId:string,requestId:string,expected:{revision:number;contextVersion:number}):Promise<OutboxItem> {
    if(!requestId || requestId.length>200) throw new AppError('INVALID_REQUEST_ID');
    return store.transaction(async tx => {
      const id=hash(`send:${viewer.id}:${requestId}`);
      const previous=await tx.get<OutboxItem>('outbox',id);
      if(previous) {
        if(previous.draftId!==draftId) throw new AppError('IDEMPOTENCY_CONFLICT',409);
        await getConversation(viewer,previous.conversationId,tx);
        return previous;
      }
      const draft=await tx.get<Draft>('draft',draftId);
      if(!draft || !['draft','approved'].includes(draft.status)) throw new AppError('DRAFT_NOT_FOUND',404);
      if(draft.revision!==expected.revision || draft.contextVersion!==expected.contextVersion) throw new AppError('DRAFT_CHANGED',409);
      const conversation=await validateSend(tx,viewer,draft,true);
      const item:OutboxItem={id,draftId,conversationId:conversation.id,text:draft.text,recipient:conversation.waId,requestId,status:'queued',createdAt:now(),updatedAt:now(),requestedBy:viewer.id,contextVersion:conversation.contextVersion};
      await tx.put({kind:'outbox',id,scope:conversation.id,status:'queued',sortKey:item.createdAt,value:item});
      await tx.put({kind:'draft',id:draft.id,scope:conversation.id,status:'queued',sortKey:draft.updatedAt,value:{...draft,status:'queued'}});
      await recordAudit(tx,viewer.id,'send.queued',id);
      return item;
    });
  }
  async function dispatch(id:string):Promise<void> {
    const item=await store.transaction(async tx => {
      const queued=await tx.get<OutboxItem>('outbox',id);
      if(!queued || queued.status!=='queued') return undefined;
      try {
        const draft=await tx.get<Draft>('draft',queued.draftId);
        const user=await tx.get<Viewer & {disabled?:boolean}>('user',queued.requestedBy);
        if(!draft || !user || user.disabled) throw new AppError('AUTHORIZATION_CHANGED');
        await validateSend(tx,user,draft,false,queued);
      } catch {
        await tx.put({kind:'outbox',id,scope:queued.conversationId,status:'cancelled',sortKey:queued.createdAt,value:{...queued,status:'cancelled',updatedAt:now(),errorCode:'AUTHORIZATION_CHANGED'}});
        await retireQueuedDraft(tx,queued);
        return undefined;
      }
      const sending:OutboxItem={...queued,status:'preparing',updatedAt:now()};
      await tx.put({kind:'outbox',id,scope:queued.conversationId,status:'preparing',sortKey:queued.createdAt,value:sending});
      return sending;
    });
    if(!item) return;
    let transmissionStarted=false;
    try {
      const result=await bridge.send(item.recipient,item.text,item.id,async () => {
        await store.transaction(async tx => {
          const current=await tx.get<OutboxItem>('outbox',id);
          const draft=await tx.get<Draft>('draft',item.draftId);
          const user=await tx.get<Viewer & {disabled?:boolean}>('user',item.requestedBy);
          if(current?.status!=='preparing' || !draft || !user || user.disabled) throw new AppError('AUTHORIZATION_CHANGED',409);
          const startedAt=now();
          await validateSend(tx,user,draft,false,item,true,startedAt);
          const expectedId=bridge.messageIdFor(item.id);
          await indexOperation(tx,item,expectedId,startedAt);
          await tx.put({kind:'outbox',id,scope:item.conversationId,status:'sending',sortKey:item.createdAt,value:{...item,status:'sending',waMessageId:expectedId,updatedAt:startedAt}});
        });
        transmissionStarted=true;
      });
      await store.transaction(async tx => {
        const current=await tx.get<OutboxItem>('outbox',id);
        const conversation=await tx.get<Conversation>('conversation',item.conversationId);
        if(!current || !conversation) throw new AppError('OUTBOX_MISSING');
        const started=await tx.get<ProviderIndex>('setting',indexKey(item.recipient,bridge.messageIdFor(id)));
        const startedAt=started?.startedAt ?? item.createdAt;
        const confirmed={...current,waMessageId:result.messageId};
        if(current.waMessageId!==result.messageId) {
          await indexOperation(tx,item,result.messageId,startedAt);
          await tx.put({kind:'outbox',id,scope:item.conversationId,status:current.status,sortKey:item.createdAt,value:confirmed});
        }
        await recordMessage(tx,{conversationWaId:item.recipient,conversationTitle:conversation.title,isGroup:false,messageWaId:result.messageId,senderName:'אני',fromMe:true,text:item.text,at:startedAt,type:'text'},'accepted');
        await confirmOperation(tx,confirmed,'accepted');
      });
    } catch(error) {
      const rejection=error as {notSent?:boolean;code?:string}|null;
      const knownNotSent=rejection?.notSent===true;
      const reasons=['AUTHORIZATION_CHANGED','APPROVAL_REQUIRED','CONTEXT_CHANGED','DRAFT_CHANGED','DAILY_LIMIT','GROUP_SEND_DISABLED','CONVERSATION_FORBIDDEN','OUTBOX_CANCELLED','BRIDGE_BUSY','BRIDGE_STOPPED','LEASE_LOST','WHATSAPP_TIMEOUT','WHATSAPP_OFFLINE','WHATSAPP_DEPENDENCY_MISSING','WHATSAPP_LOGGED_OUT'];
      await store.transaction(async tx => {
        const current=await tx.get<OutboxItem>('outbox',id);
        if(current && ['accepted','delivered','cancelled'].includes(current.status)) return;
        const status=transmissionStarted&&!knownNotSent?'unknown':'cancelled';
        const errorCode=status==='unknown'?'DELIVERY_UNCERTAIN':knownNotSent&&rejection.code&&reasons.includes(rejection.code)?rejection.code:'NOT_SENT';
        await tx.put({kind:'outbox',id,scope:item.conversationId,status,sortKey:item.createdAt,value:{...(current ?? item),status,updatedAt:now(),errorCode}});
        if(status==='cancelled') {
          await tx.remove('setting',quotaKey(item.id));
          await retireQueuedDraft(tx,item);
        }
        await recordAudit(tx,item.requestedBy,`send.${status}`,id,status);
      });
    }
  }
  async function retireQueuedDraft(tx:Transaction,item:OutboxItem) {
    const draft=await tx.get<Draft>('draft',item.draftId);
    if(draft?.status==='queued') await tx.put({kind:'draft',id:draft.id,scope:item.conversationId,status:'stale',sortKey:draft.updatedAt,value:{...draft,status:'stale'}});
  }
  async function setPolicy(viewer:Viewer,policy:ContactPolicy):Promise<void> {
    requireOwner(viewer);
    if(!Number.isInteger(policy.maxPerDay) || policy.maxPerDay<1 || policy.maxPerDay>20 || policy.style.length>2000 || (policy.autoReply && (!policy.autoUntil || policy.autoUntil<=now() || policy.autoUntil>now()+30*24*60*60*1000))) throw new AppError('INVALID_POLICY');
    await store.transaction(async tx => {
      await getConversation(viewer,policy.id,tx);
      await tx.put({kind:'policy',id:policy.id,value:policy});
      await recordAudit(tx,viewer.id,'policy.changed',policy.id);
    });
  }
  async function resolve(viewer:Viewer,id:string,expectedContextVersion:number):Promise<void> {
    await store.transaction(async tx => {
      const conversation=await getConversation(viewer,id,tx);
      if(conversation.contextVersion!==expectedContextVersion) throw new AppError('CONTEXT_CHANGED',409);
      await tx.put({kind:'conversation',id,sortKey:conversation.lastMessageAt,status:'resolved',value:{...conversation,pending:false,resolvedThroughAt:conversation.lastMessageAt}});
      await recordAudit(tx,viewer.id,'conversation.resolved',id);
    });
  }
  async function recoverInterruptedSends():Promise<void> {
    for(const oldStatus of ['sending','preparing']) {
      let more=true;
      let before:number|undefined;let beforeId:string|undefined;
      while(more) {
        more=await store.transaction(async tx => {
          const lease=await tx.get<{expiresAt:number}>('connection-lease','whatsapp');
          if(lease && lease.expiresAt>now()) return false;
          const items=await tx.list<OutboxItem>('outbox',{status:oldStatus,before,beforeId,limit:100});
          for(const item of items) {
            if(oldStatus==='preparing'&&now()-item.updatedAt<120_000)continue;
            const status=oldStatus==='sending'?'unknown':'cancelled';
            await tx.put({kind:'outbox',id:item.id,scope:item.conversationId,status,sortKey:item.createdAt,value:{...item,status,errorCode:'PROCESS_INTERRUPTED',updatedAt:now()}});
            if(status==='cancelled') await retireQueuedDraft(tx,item);
          }
          const last=items.at(-1);if(last){before=last.createdAt;beforeId=last.id;}
          return items.length===100;
        });
      }
    }
  }
  return {ingest,ingestDelivery,getConversation,saveDraft,approveDraft,enqueueSend,dispatch,setPolicy,resolve,recoverInterruptedSends};
}
