import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../src/db/store.js';
import { conversationIdFor, createDomain, defaultPolicy, messageIdFor } from '../src/conversations/service.js';
import type { Bridge, ContactPolicy, Draft, Message, OutboxItem, Viewer } from '../src/shared/types.js';

const owner: Viewer = {id:'owner',username:'owner',role:'owner'};
const agent: Viewer = {id:'agent',username:'agent',role:'agent'};
async function setup(send?: Bridge['send'], grantRead=true, now=Date.now) {
  const store = createMemoryStore();
  let sends = 0;
  const bridge:Bridge = {send: async (...args:Parameters<Bridge['send']>) => { await args[3]?.(); if(send) return send(...args); sends++; return {messageId:'sent-1'}; },messageIdFor:()=> 'sent-1',info:()=>({state:'offline',provider:'demo'}),qr:()=>undefined,sync:async()=>({id:'sync',state:'ready',requestedBy:'owner',startedAt:0,messageCount:0}),disconnect:async()=>{},logout:async()=>{}};
  const domain = createDomain({store, bridge, now});
  await store.transaction(async tx => { for(const viewer of [owner,agent]) await tx.put({kind:'user',id:viewer.id,value:{...viewer,disabled:false}}); });
  if (grantRead) {
    const id=conversationIdFor('123@s.whatsapp.net');
    await store.transaction(tx=>tx.put({kind:'policy',id,value:{...defaultPolicy(id),readAllowed:true}}));
  }
  return {store,domain,sends:() => sends};
}
async function incoming(domain: ReturnType<typeof createDomain>, id='in-1', fromMe=false, at=Date.now()) {
  return domain.ingest({conversationWaId:'123@s.whatsapp.net',conversationTitle:'Friend',isGroup:false,messageWaId:id,senderName:'Friend',fromMe,text:'hello',at,type:'text'});
}

test('agent cannot approve a draft and cannot send without an owner approval', async () => {
  const {domain} = await setup(); const conversation = await incoming(domain);
  const draft = await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'reply',requestId:'draft-1'});
  await assert.rejects(domain.approveDraft(agent,draft.id,{revision:draft.revision,contextVersion:draft.contextVersion}), /OWNER_REQUIRED/);
  await assert.rejects(domain.enqueueSend(agent,draft.id,'send-1',draft), /APPROVAL_REQUIRED/);
});
test('approved exact text sends once across repeated submissions', async () => {
  const {domain,sends} = await setup(); const conversation = await incoming(domain);
  const draft = await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'reply',requestId:'draft-1'});
  await domain.approveDraft(owner,draft.id,{revision:draft.revision,contextVersion:draft.contextVersion});
  const first = await domain.enqueueSend(agent,draft.id,'same-operation',draft);
  const again = await domain.enqueueSend(agent,draft.id,'same-operation',draft);
  assert.equal(first.id,again.id);
  await domain.dispatch(first.id); await domain.dispatch(first.id);
  assert.equal(sends(),1);
});
test('editing an approved draft revokes its approval', async () => {
  const {domain} = await setup(); const conversation = await incoming(domain);
  const draft = await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'reply',requestId:'draft-1'});
  await domain.approveDraft(owner,draft.id,{revision:draft.revision,contextVersion:draft.contextVersion});
  const edited=await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'changed',draftId:draft.id,revision:1,requestId:'edit-1'});
  await assert.rejects(domain.enqueueSend(agent,draft.id,'send-1',edited), /APPROVAL_REQUIRED/);
});
test('new messages cancel queued approval and replayed messages do not change context', async () => {
  const {domain,store,sends} = await setup(); const conversation = await incoming(domain);
  const draft = await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'reply',requestId:'draft-1'});
  await domain.approveDraft(owner,draft.id,{revision:draft.revision,contextVersion:draft.contextVersion});
  const item = await domain.enqueueSend(agent,draft.id,'send-1',draft);
  const next = await incoming(domain,'in-2');
  const duplicate = await incoming(domain,'in-2');
  assert.equal(next.contextVersion,duplicate.contextVersion);
  await domain.dispatch(item.id);
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'cancelled');
  assert.equal(sends(),0);
});
test('a send interrupted after dispatch becomes unknown and is never blindly repeated', async () => {
  let calls=0; const {domain,store} = await setup(async () => { calls++; throw new Error('socket lost secret details'); });
  const conversation = await incoming(domain);
  const draft=await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'reply',requestId:'draft-1'});
  await domain.approveDraft(owner,draft.id,{revision:draft.revision,contextVersion:draft.contextVersion});
  const item=await domain.enqueueSend(agent,draft.id,'send-1',draft);
  await domain.dispatch(item.id); await domain.dispatch(item.id);
  assert.equal(calls,1);
  const saved=await store.get<OutboxItem>('outbox',item.id);
  assert.equal(saved?.status,'unknown');
  assert.ok(!JSON.stringify(saved).includes('secret details'));
});
test('manual phone replies clear pending while drafts do not', async () => {
  const {domain}=await setup(); const conversation=await incoming(domain);
  await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'reply',requestId:'draft-1'});
  assert.equal((await domain.getConversation(agent,conversation.id)).pending,true);
  await incoming(domain,'phone-reply',true);
  assert.equal((await domain.getConversation(agent,conversation.id)).pending,false);
});
test('contact auto permission is narrow, expiring and rate limited', async () => {
  const {domain,store}=await setup(); const conversation=await incoming(domain);
  const policy:ContactPolicy={id:conversation.id,readAllowed:true,autoReply:true,maxPerDay:1,autoUntil:Date.now()+60000,style:''};
  await domain.setPolicy(owner,policy);
  const draft=await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'reply',requestId:'draft-1'});
  await domain.enqueueSend(agent,draft.id,'send-1',draft);
  const second=await domain.saveDraft(agent,{conversationId:conversation.id,contextVersion:conversation.contextVersion,text:'second',requestId:'draft-2'});
  await assert.rejects(domain.enqueueSend(agent,second.id,'send-2',second), /DAILY_LIMIT/);
  await domain.setPolicy(owner,{...policy,readAllowed:false});
  await assert.rejects(domain.getConversation(agent,conversation.id), /CONVERSATION_FORBIDDEN/);
  assert.ok(await store.get<Draft>('draft',draft.id));
});

test('new contacts stay private until the owner grants agent access', async () => {
  const {domain}=await setup(undefined,false);
  const chat=await incoming(domain);
  assert.equal(defaultPolicy(chat.id).readAllowed,false);
  await assert.rejects(domain.getConversation(agent,chat.id),/CONVERSATION_FORBIDDEN/);
  assert.equal((await domain.getConversation(owner,chat.id)).id,chat.id);
});

test('approval and auto-send require the revision displayed to the user', async () => {
  const {domain}=await setup(); const chat=await incoming(domain);
  await domain.setPolicy(owner,{...defaultPolicy(chat.id),readAllowed:true,autoReply:true,autoUntil:Date.now()+60000});
  const input={conversationId:chat.id,contextVersion:chat.contextVersion,text:'first',requestId:'one'};
  const first=await domain.saveDraft(agent,input);
  const edited=await domain.saveDraft(agent,{...input,draftId:first.id,revision:first.revision,text:'second'});
  await assert.rejects(domain.approveDraft(owner,first.id,first),/DRAFT_CHANGED/);
  await assert.rejects(domain.enqueueSend(agent,first.id,'send',first),/DRAFT_CHANGED/);
  const queued=await domain.enqueueSend(agent,edited.id,'send',edited);
  assert.equal(queued.text,'second');
});

test('a stale conversation page cannot save a new reply or resolve a newer message', async () => {
  const {domain}=await setup(); const chat=await incoming(domain,'first',false,100);
  const newer=await incoming(domain,'second',false,200);
  await assert.rejects(domain.saveDraft(agent,{conversationId:chat.id,contextVersion:chat.contextVersion,text:'old context',requestId:'old'}),/CONTEXT_CHANGED/);
  await assert.rejects(domain.resolve(agent,chat.id,chat.contextVersion),/CONTEXT_CHANGED/);
  assert.equal((await domain.getConversation(agent,newer.id)).pending,true);
});

test('historical arrivals after manual resolution only reopen for a later incoming message', async () => {
  const {domain}=await setup(); const chat=await incoming(domain,'first',false,200);
  await domain.resolve(agent,chat.id,chat.contextVersion);
  assert.equal((await incoming(domain,'old',false,100)).pending,false);
  assert.equal((await incoming(domain,'old-outgoing',true,150)).pending,false);
  assert.equal((await incoming(domain,'later',false,201)).pending,true);
  assert.equal((await incoming(domain,'manual',true,201)).pending,false);
  assert.equal((await incoming(domain,'tie',false,201)).pending,false);
});

async function queueReply(domain:ReturnType<typeof createDomain>) {
  const chat=await incoming(domain);
  const draft=await domain.saveDraft(agent,{conversationId:chat.id,contextVersion:chat.contextVersion,text:'reply',requestId:'draft'});
  await domain.approveDraft(owner,draft.id,draft);
  const item=await domain.enqueueSend(agent,draft.id,'send',draft);
  return {chat,draft,item};
}

test('synced outgoing history reconciles uncertain delivery exactly once', async () => {
  const {domain,store}=await setup(async()=>{throw Error('uncertain');});
  const {chat,draft,item}=await queueReply(domain);
  await domain.dispatch(item.id);
  await incoming(domain,'unrelated-inbound',false);
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'unknown');
  const actual={conversationWaId:chat.waId,conversationTitle:chat.title,messageWaId:'sent-1',senderName:'me',fromMe:true,text:item.text,at:Date.now(),type:'text' as const,isGroup:false};
  // The receipt must belong to the same conversation.
  await domain.ingestDelivery({conversationWaId:'other@s.whatsapp.net',messageWaId:'sent-1',status:'read'});
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'unknown');
  await domain.ingest(actual); await domain.ingest(actual);
  const reconciled=await store.get<OutboxItem>('outbox',item.id);
  assert.equal(reconciled?.status,'accepted'); assert.equal(reconciled.errorCode,undefined);
  assert.equal((await store.get<Draft>('draft',draft.id))?.status,'sent');
  assert.equal((await store.list<Message>('message',{scope:chat.id})).filter(message=>message.waId==='sent-1' && message.fromMe).length,1);
});

test('an early read receipt survives dispatch completion and a delayed accepted receipt',async()=>{
  let early!:()=>Promise<void>;
  const {domain,store}=await setup(async()=>{await early(); return {messageId:'sent-1'};});
  const {chat,draft,item}=await queueReply(domain);
  const receipt={conversationWaId:chat.waId,messageWaId:'sent-1'};
  early=()=>domain.ingestDelivery({...receipt,status:'read'});
  await domain.dispatch(item.id);
  await domain.ingestDelivery({...receipt,status:'accepted'});
  const message=await store.get<Message>('message',messageIdFor(chat.waId,'sent-1'));
  assert.equal(message?.delivery,'read'); assert.equal(message?.text,item.text);
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'delivered');
  assert.equal((await store.get<Draft>('draft',draft.id))?.status,'sent');
});

test('a definitive pre-relay denial is cancelled even after the preflight has committed', async () => {
  const {domain,store}=await setup(async()=>{throw Object.assign(new Error('context changed'),{notSent:true,code:'CONTEXT_CHANGED'});});
  const {draft,item}=await queueReply(domain);
  await domain.dispatch(item.id);
  const cancelled=await store.get<OutboxItem>('outbox',item.id);
  assert.equal(cancelled?.status,'cancelled'); assert.equal(cancelled.errorCode,'CONTEXT_CHANGED');
  assert.equal((await store.get<Draft>('draft',draft.id))?.status,'stale');
});

test('startup recovery preserves a live lease and recovers interrupted rows once it expires',async()=>{
  const {domain,store}=await setup();const {item}=await queueReply(domain);
  await store.transaction(async tx=>{
    await tx.put({kind:'outbox',id:item.id,scope:item.conversationId,status:'sending',sortKey:item.createdAt,value:{...item,status:'sending'}});
    await tx.put({kind:'connection-lease',id:'whatsapp',value:{expiresAt:Date.now()+60000}});
  });
  await domain.recoverInterruptedSends();
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'sending');
  await store.transaction(tx=>tx.put({kind:'connection-lease',id:'whatsapp',value:{expiresAt:0}}));
  await domain.recoverInterruptedSends();
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'unknown');
});

test('recovery allows a fresh preparation to acquire its lease and cancels an abandoned preparation later',async()=>{
  let clock=Date.now();const {domain,store}=await setup(undefined,true,()=>clock);const {item}=await queueReply(domain);
  await store.transaction(tx=>tx.put({kind:'outbox',id:item.id,scope:item.conversationId,status:'preparing',sortKey:item.createdAt,value:{...item,status:'preparing',updatedAt:clock}}));
  await domain.recoverInterruptedSends();
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'preparing');
  clock+=120001;await domain.recoverInterruptedSends();
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'cancelled');
});

test('cancelled records cannot hide earlier same-day usage from the per-contact cap', async()=>{
  const at=Date.UTC(2026,10,23,12);
  const {domain,store}=await setup(undefined,true,()=>at);
  const chat=await incoming(domain,'current',false,at);
  await domain.setPolicy(owner,{...defaultPolicy(chat.id),readAllowed:true,autoReply:true,autoUntil:at+60000,maxPerDay:1});
  await store.transaction(async tx=>{
    for(let n=0;n<=2000;n++) {
      const status=n===0?'accepted':'cancelled';
      const createdAt=at-3000+n;
      const id='previous-'+n;
      await tx.put({kind:'outbox',id,scope:chat.id,status,sortKey:createdAt,value:{id,status,createdAt}});
    }
  });
  const draft=await domain.saveDraft(agent,{conversationId:chat.id,contextVersion:chat.contextVersion,text:'another',requestId:'next'});
  await assert.rejects(domain.enqueueSend(agent,draft.id,'next',draft),/DAILY_LIMIT/);
});

test('a previous-day queued auto reply uses a slot on its actual Jerusalem sending day',async()=>{
  let at=Date.UTC(2026,10,23,21,59); // Jerusalem is UTC+2 in November.
  const {domain,store}=await setup(undefined,true,()=>at);
  const chat=await incoming(domain,'current',false,at);
  await domain.setPolicy(owner,{...defaultPolicy(chat.id),readAllowed:true,autoReply:true,autoUntil:at+86400000,maxPerDay:1});
  const draft=await domain.saveDraft(agent,{conversationId:chat.id,contextVersion:chat.contextVersion,text:'reply',requestId:'yesterday'});
  const item=await domain.enqueueSend(agent,draft.id,'yesterday',draft);
  at+=2*60000;
  await domain.dispatch(item.id);
  assert.equal((await store.get<OutboxItem>('outbox',item.id))?.status,'accepted');
  const updated=await domain.getConversation(agent,chat.id);
  const next=await domain.saveDraft(agent,{conversationId:chat.id,contextVersion:updated.contextVersion,text:'another',requestId:'today'});
  await assert.rejects(domain.enqueueSend(agent,next.id,'today',next),/DAILY_LIMIT/);
});

test('a definite pre-relay rejection frees the new-day reservation while an uncertain attempt retains it',async()=>{
  for(const known of [true,false]) {
    let at=Date.UTC(2026,10,23,21,59);
    const {domain}=await setup(async()=>{throw Object.assign(Error(),{notSent:known});},true,()=>at);
    const chat=await incoming(domain,'current',false,at);
    await domain.setPolicy(owner,{...defaultPolicy(chat.id),readAllowed:true,autoReply:true,autoUntil:at+86400000,maxPerDay:1});
    const draft=await domain.saveDraft(agent,{conversationId:chat.id,contextVersion:chat.contextVersion,text:'first',requestId:'yesterday'});
    const item=await domain.enqueueSend(agent,draft.id,'previous',draft);
    at+=2*60000;
    await domain.dispatch(item.id);
    const next=await domain.saveDraft(agent,{conversationId:chat.id,contextVersion:chat.contextVersion,text:'another',requestId:'today'});
    const queued=domain.enqueueSend(agent,next.id,'today',next);
    if(known) assert.equal((await queued).status,'queued');
    else await assert.rejects(queued,/DAILY_LIMIT/);
  }
});
