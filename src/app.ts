import express from 'express';
import type {Request,Response,NextFunction} from 'express';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import type {AppConfig} from './config.js';
import {createMemoryStore,createPostgresStore} from './db/store.js';
import {createAuth} from './security/auth.js';
import {encryptionKey,hash,token} from './security/crypto.js';
import {createDomain,AppError,defaultPolicy,requireOwner,recordAudit} from './conversations/service.js';
import {parseArchive,exportLine} from './conversations/archive.js';
import {createBackup,restoreBackup} from './conversations/backup.js';
import {createBridge} from './whatsapp/bridge.js';
import {createDemoAdapter} from './whatsapp/demo.js';
import {createBaileysAdapter} from './whatsapp/baileys.js';
import {createMemoryMediaStorage,createSupabaseMediaStorage} from './media/storage.js';
import {renderPage} from './web/render.js';
import type {ContactPolicy,Conversation,Draft,IncomingEvent,MediaRecord,MediaStorage,Message,OutboxItem,PageView,Store,SyncRun,User,Viewer,WhatsAppAdapter} from './shared/types.js';

const messages:Record<string,string>={
  AUTH_REQUIRED:'יש להתחבר כדי להמשיך.',OWNER_REQUIRED:'הפעולה זמינה לבעלת החשבון בלבד.',CSRF_INVALID:'תוקף הטופס פג. טעני את העמוד מחדש.',INVALID_CREDENTIALS:'פרטי ההתחברות אינם תקינים.',LOGIN_THROTTLED:'בוצעו יותר מדי ניסיונות. נסי שוב בעוד רבע שעה.',CONVERSATION_FORBIDDEN:'אין הרשאה לשיחה הזאת.',CONVERSATION_NOT_FOUND:'השיחה לא נמצאה.',DRAFT_CHANGED:'הטיוטה השתנתה. טעני את הנוסח העדכני לפני אישור.',CONTEXT_CHANGED:'השיחה השתנתה. יש להכין טיוטה חדשה.',APPROVAL_REQUIRED:'נדרש אישור שלך לנוסח המדויק לפני שליחה.',GROUP_SEND_DISABLED:'שליחה לקבוצות אינה פעילה בגרסה הזאת.',DAILY_LIMIT:'הגעת למגבלת השליחה היומית לאיש הקשר.',INVALID_ARCHIVE:'הארכיון אינו בפורמט הנתמך או שהשם שלך לא זוהה.',ARCHIVE_TOO_LARGE:'הארכיון גדול מדי. יש לייבא עד 1MB ועד 5,000 הודעות בכל פעם.',INVALID_BACKUP:'לא ניתן לפענח את הגיבוי. בדקי את הקובץ והמפתח.',BACKUP_TOO_LARGE:'הגיבוי גדול מהמגבלה להורדה הזאת. ניתן לייצא שיחות בנפרד.',WHATSAPP_DISABLED:'יש להשלים התקנת ספריות WhatsApp ולהפעיל ENABLE_WHATSAPP בהגדרות השרת.',WHATSAPP_DEPENDENCY_MISSING:'ספריות החיבור ל־WhatsApp עדיין אינן מותקנות.',BRIDGE_BUSY:'מתבצעת פעולה אחרת מול WhatsApp. המתיני לסיומה.',STORAGE_NOT_CONFIGURED:'אחסון התמונות טרם הוגדר.',INVALID_MESSAGE_LENGTH:'יש לכתוב הודעה באורך של עד 10,000 תווים.',INVALID_POLICY:'בדקי את תוקף ההרשאה ואת מגבלת ההודעות.',IMPORT_EXPIRED:'תצוגת הייבוא פגה. יש להכין תצוגה מקדימה חדשה.',MEDIA_UNAVAILABLE:'התמונה אינה זמינה כרגע.',INVALID_TOTP:'קוד האימות אינו תקין או שכבר נעשה בו שימוש.',OWNER_TOTP_REQUIRED:'נדרש אימות דו־שלבי לחשבון הבעלים.',NOT_FOUND:'העמוד לא נמצא.'
};
const notices:Record<string,string>={saved:'הטיוטה נשמרה.',approved:'הנוסח השמור אושר.',queued:'ההודעה נוספה לתיבת היוצא. בדקי את מצב השליחה.',synced:'בקשת הסנכרון נקלטה. רענני כדי לראות התקדמות.',updated:'ההגדרות נשמרו.',resolved:'השיחה סומנה כטופלה.',imported:'הארכיון יובא לקריאה בלבד.',restored:'נתוני הגיבוי שוחזרו. הרשאות מענה אוטומטי נשארו כבויות.',disconnected:'החיבור נותק. פרטי ההתחברות נשמרו.',loggedout:'המכשיר נותק מחשבון WhatsApp.'};
function field(req:Request,name:string):string {const value=(req.body as Record<string,unknown>|undefined)?.[name];return typeof value==='string'?value:'';}
function parameter(req:Request,name:string):string {const value=req.params[name];if(typeof value!=='string'||value.length>200)throw new AppError('NOT_FOUND',404);return value;}
function query(req:Request,name:string):string {const value=req.query[name];return typeof value==='string'?value:'';}
function bool(req:Request,name:string):boolean{return ['on','true','1'].includes(field(req,name));}
function cursor(value:string):{before?:number;beforeId?:string}{if(!value)return{};const match=value.match(/^(\d{1,16}):([a-f0-9]{64})$/);if(!match)throw new AppError('INVALID_CURSOR');return{before:Number(match[1]),beforeId:match[2]};}
const nextCursor=(at:number,id:string)=>`${at}:${id}`;

export async function createApplication({config,store:providedStore,adapter:providedAdapter,mediaStorage:providedMedia}:{config:AppConfig;store?:Store;adapter?:WhatsAppAdapter;mediaStorage?:MediaStorage}) {
  const store=providedStore ?? (config.mode==='demo'?createMemoryStore():createPostgresStore(config.databaseUrl!,config.encryptionKey,config.databaseCaBase64));
  const media=providedMedia ?? (config.mode==='demo'?createMemoryMediaStorage(config.encryptionKey):config.supabaseUrl&&config.supabaseSecretKey?createSupabaseMediaStorage({url:config.supabaseUrl,secret:config.supabaseSecretKey,bucket:config.storageBucket,key:config.encryptionKey}):undefined);
  const adapter=providedAdapter ?? (config.mode==='demo'?createDemoAdapter():createBaileysAdapter({store}));
  let domain!:ReturnType<typeof createDomain>;
  let lastUsage={databaseBytes:0,mediaBytes:0,checkedAt:0};
  const usage=async()=>{if(Date.now()-lastUsage.checkedAt>15_000)lastUsage={...await store.usage(),checkedAt:Date.now()};return lastUsage;};
  async function ingest(event:IncomingEvent) {
    const known=await store.get('message',hash(`message:${event.conversationWaId}:${event.messageWaId}`));
    if(!known){const current=await usage();if(current.databaseBytes>=450_000_000 || (current.databaseBytes>=400_000_000&&event.at<Date.now()-24*60*60*1000))throw new AppError('DATABASE_LIMIT',503);}
    const conversation=await domain.ingest(event);
    if(event.type!=='image'||!event.media||!media)return;
    const id=hash(`media:${event.conversationWaId}:${event.messageWaId}`);
    if(await store.get('media',id)||Date.now()-event.at>7*24*60*60*1000)return;
    try{
      const currentUsage=await usage();if(currentUsage.mediaBytes>=800_000_000)return;
      const bytes=await event.media.download();if(bytes.byteLength>5*1024*1024)return;
      if(currentUsage.mediaBytes+Math.ceil(bytes.byteLength*1.8)+1024>800_000_000)return;
      const result=await media.put(id,bytes,event.media.mime);
      const messageId=hash(`message:${event.conversationWaId}:${event.messageWaId}`);
      await store.transaction(async tx=>{
        const message=await tx.get<Message>('message',messageId);if(!message)return;
        const value:MediaRecord={id,conversationId:conversation.id,mime:event.media!.mime,byteLength:bytes.byteLength,objectPath:result.objectPath,createdAt:Date.now(),status:'available'};
        await tx.put({kind:'media',id,scope:conversation.id,sortKey:Math.ceil(bytes.byteLength*1.8)+1024,value});
        await tx.put({kind:'message',id:message.id,scope:conversation.id,sortKey:message.at,value:{...message,mediaId:id}});
      });
      lastUsage.mediaBytes+=Math.ceil(bytes.byteLength*1.8)+1024;
    }catch{/* A missing attachment never makes stored message text disappear. */}
  }
  const bridge=createBridge({store,adapter,onMessage:ingest,onDelivery:event=>domain.ingestDelivery(event),settleMs:config.mode==='demo'?0:5000});
  domain=createDomain({store,bridge});
  const auth=createAuth({store,config});
  await auth.bootstrap();
  await domain.recoverInterruptedSends();
  if(config.mode==='demo'){
    const run=await bridge.sync('demo-bootstrap');
    for(let attempt=0;attempt<100;attempt++){if((await store.get<SyncRun>('sync-run',run.id))?.finishedAt)break;await new Promise(resolve=>setTimeout(resolve,5));}
    await store.transaction(async tx=>{for(const conversation of await tx.list<Conversation>('conversation',{limit:100}))await tx.put({kind:'policy',id:conversation.id,value:{...defaultPolicy(conversation.id),readAllowed:true}});});
  }
  const priorSync=(await store.list<SyncRun>('sync-run',{status:'ready',limit:1}))[0];
  const app=express();app.disable('x-powered-by');app.set('query parser','simple');
  app.use((_req,res,next)=>{
    res.set({'Content-Security-Policy':"default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",'Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Permissions-Policy':'camera=(), microphone=(), geolocation=()'});
    if(config.origin.startsWith('https:'))res.set('Strict-Transport-Security','max-age=31536000');next();
  });
  app.get('/healthz',(_req,res)=>res.json({status:'ok'}));
  app.get('/favicon.ico',(_req,res)=>res.sendStatus(204));
  app.use('/assets',express.static(path.resolve('dist/public'),{index:false,dotfiles:'deny',maxAge:0,fallthrough:false}));
  app.use(auth.load);
  const smallBody=express.urlencoded({extended:false,limit:'256kb',parameterLimit:30});
  const archiveBody=express.urlencoded({extended:false,limit:'8mb',parameterLimit:10});
  const restoreBody=express.urlencoded({extended:false,limit:'40mb',parameterLimit:10});
  app.use((req,res,next)=>{
    if(req.method!=='POST')return next();
    if(req.path==='/settings/restore'){auth.requireOwner(req);return restoreBody(req,res,next);}
    if(/^\/chats\/[^/]+\/import\/preview$/.test(req.path)){auth.requireOwner(req);return archiveBody(req,res,next);}
    return smallBody(req,res,next);
  });
  function base(req:Request){const context=auth.context(req);const connection=bridge.info();return{viewer:context.viewer,csrfToken:context.csrfToken,path:req.originalUrl,requestId:randomUUID(),connection:{...connection,lastSyncAt:connection.lastSyncAt??priorSync?.finishedAt},demo:config.mode==='demo',notice:notices[query(req,'notice')]};}
  function page(req:Request,res:Response,content:Record<string,unknown>,status=200){res.status(status).type('html').send(renderPage({...base(req),...content} as PageView));}
  function viewer(req:Request){return auth.requireViewer(req);}
  function mutation(req:Request,ownerOnly=false){const user=ownerOnly?auth.requireOwner(req):viewer(req);auth.verifyCsrf(req);return user;}
  function ensureWhatsApp(){if(config.mode==='live'&&!config.enableWhatsApp)throw new AppError('WHATSAPP_DISABLED',409);}
  async function pruneImports(ownerId:string){await store.transaction(async tx=>{for(const item of await tx.list<{id:string}>('setting',{scope:`import:${ownerId}`,before:Date.now(),limit:10}))await tx.remove('setting',item.id);});}
  async function policiesFor(user:Viewer,rows:Conversation[]){if(user.role==='owner')return rows;const policies=await store.getMany<ContactPolicy>('policy',rows.map(row=>row.id));const allowed=new Set(policies.filter(policy=>policy.readAllowed).map(policy=>policy.id));return rows.filter(row=>allowed.has(row.id));}
  async function conversationPage(user:Viewer,options:{pending:boolean;search:string;before:string}){
    const selected:Conversation[]=[];let boundary=cursor(options.before);let next:string|undefined;
    for(let batch=0;batch<25;batch++){
      const rows=await store.list<Conversation>('conversation',{...boundary,status:options.pending?'pending':undefined,limit:100});
      const allowed=new Set((await policiesFor(user,rows)).map(row=>row.id));
      for(const [index,row] of rows.entries()){
        next=nextCursor(row.lastMessageAt,row.id);
        if(allowed.has(row.id)&&(!options.search||row.title.toLocaleLowerCase().includes(options.search.toLocaleLowerCase())))selected.push(row);
        if(selected.length===50)return{conversations:selected,nextCursor:index<rows.length-1||rows.length===100?next:undefined};
      }
      if(rows.length<100)return{conversations:selected,nextCursor:undefined};boundary=cursor(next!);
    }
    return{conversations:selected,nextCursor:next};
  }
  app.get('/',(_req,res)=>res.redirect(303,'/inbox'));
  app.get('/login',(req,res)=>{if(auth.context(req).viewer)return res.redirect(303,'/inbox');page(req,res,{page:'login'});});
  app.post('/login',async(req,res)=>{await auth.login(req,res,{username:field(req,'username'),password:field(req,'password'),code:field(req,'code')});res.redirect(303,'/inbox');});
  app.post('/logout',async(req,res)=>{await auth.logout(req,res);res.redirect(303,'/login');});
  for(const route of ['/inbox','/chats'])app.get(route,async(req,res)=>{
    const user=viewer(req);const search=query(req,'q').slice(0,100);const pending=route==='/inbox'||query(req,'pending')==='1';
    const result=await conversationPage(user,{pending,search,before:query(req,'before')});
    page(req,res,{page:route==='/inbox'?'inbox':'chats',...result,query:search});
  });
  app.get('/chats/:id',async(req,res)=>{
    const user=viewer(req);const id=parameter(req,'id');const conversation=await domain.getConversation(user,id);
    const rows=await store.list<Message>('message',{scope:id,...cursor(query(req,'before')),limit:51});
    const visible=rows.slice(0,50);const oldest=visible.at(-1);
    const drafts=await store.list<Draft>('draft',{scope:id,limit:1});
    page(req,res,{page:'chat',conversation,messages:visible.reverse(),olderCursor:rows.length>50&&oldest?nextCursor(oldest.at,oldest.id):undefined,draft:drafts[0],policy:await store.get<ContactPolicy>('policy',id)??defaultPolicy(id),outbox:await store.list<OutboxItem>('outbox',{scope:id,limit:10})});
  });
  app.post('/chats/:id/drafts',async(req,res)=>{const user=mutation(req);const id=parameter(req,'id');await domain.saveDraft(user,{conversationId:id,text:field(req,'text'),requestId:field(req,'requestId'),contextVersion:Number(field(req,'contextVersion')),draftId:field(req,'draftId')||undefined,revision:field(req,'revision')?Number(field(req,'revision')):undefined});res.redirect(303,`/chats/${id}?notice=saved`);});
  app.post('/drafts/:id/approve',async(req,res)=>{const user=mutation(req,true);const id=parameter(req,'id');await domain.approveDraft(user,id,{revision:Number(field(req,'revision')),contextVersion:Number(field(req,'contextVersion'))});res.redirect(303,'/approvals?notice=approved');});
  app.post('/drafts/:id/send',async(req,res)=>{const user=mutation(req);ensureWhatsApp();const item=await domain.enqueueSend(user,parameter(req,'id'),field(req,'requestId'),{revision:Number(field(req,'revision')),contextVersion:Number(field(req,'contextVersion'))});res.redirect(303,'/outbox?notice=queued');void domain.dispatch(item.id).catch(()=>undefined);});
  app.post('/chats/:id/resolve',async(req,res)=>{const user=mutation(req);await domain.resolve(user,parameter(req,'id'),Number(field(req,'contextVersion')));res.redirect(303,'/inbox?notice=resolved');});
  app.get('/approvals',async(req,res)=>{auth.requireOwner(req);const drafts=await store.list<Draft>('draft',{status:'draft',limit:200});const items=[];for(const draft of drafts){const conversation=await store.get<Conversation>('conversation',draft.conversationId);if(conversation)items.push({draft,conversation});}page(req,res,{page:'approvals',items});});
  app.get('/outbox',async(req,res)=>{const user=viewer(req);await domain.recoverInterruptedSends();const rows=await store.list<OutboxItem>('outbox',{...cursor(query(req,'before')),limit:51});const visible=rows.slice(0,50);const conversations=await store.getMany<Conversation>('conversation',[...new Set(visible.map(item=>item.conversationId))]);const allowed=await policiesFor(user,conversations);const byId=new Map(allowed.map(conversation=>[conversation.id,conversation]));const items=visible.filter(item=>byId.has(item.conversationId)).map(item=>({item,conversation:byId.get(item.conversationId)}));const last=visible.at(-1);page(req,res,{page:'outbox',items,nextCursor:rows.length>50&&last?nextCursor(last.createdAt,last.id):undefined});});
  app.post('/outbox/:id/dispatch',async(req,res)=>{const user=mutation(req);ensureWhatsApp();const item=await store.get<OutboxItem>('outbox',parameter(req,'id'));if(!item)throw new AppError('NOT_FOUND',404);await domain.getConversation(user,item.conversationId);if(user.role!=='owner'&&item.requestedBy!==user.id)throw new AppError('OWNER_REQUIRED',403);res.redirect(303,'/outbox');void domain.dispatch(item.id).catch(()=>undefined);});
  app.get('/sync',async(req,res)=>{viewer(req);page(req,res,{page:'sync',runs:await store.list<SyncRun>('sync-run',{limit:20})});});
  app.post('/sync',async(req,res)=>{const user=mutation(req);ensureWhatsApp();await bridge.sync(user.id);res.redirect(303,'/sync?notice=synced');});
  app.get('/media/:id',async(req,res)=>{
    const user=viewer(req);const value=await store.get<MediaRecord>('media',parameter(req,'id'));
    if(!value||!media)throw new AppError('MEDIA_UNAVAILABLE',404);await domain.getConversation(user,value.conversationId);
    try{const bytes=await media.get(value.objectPath);res.type(value.mime).send(Buffer.from(bytes));}catch{throw new AppError('MEDIA_UNAVAILABLE',404);}
  });
  app.get('/chats/:id/export',async(req,res)=>{
    const user=viewer(req);const id=parameter(req,'id');await domain.getConversation(user,id);
    res.set({'Content-Type':'text/plain; charset=utf-8','Content-Disposition':`attachment; filename="chat-${id.slice(0,12)}.txt"`});
    let after:number|undefined;let afterId:string|undefined;
    while(true){
      await domain.getConversation(user,id);
      const rows=await store.list<Message>('message',{scope:id,after,afterId,ascending:true,limit:200});if(!rows.length)break;
      for(const message of rows){if(!res.write(exportLine(message)+'\n'))await new Promise<void>(resolve=>res.once('drain',resolve));}
      if(rows.length<200)break;const last=rows.at(-1)!;after=last.at;afterId=last.id;if(res.destroyed)return;
    }
    res.end();
  });
  app.get('/chats/:id/import',async(req,res)=>{const user=auth.requireOwner(req);page(req,res,{page:'import',conversation:await domain.getConversation(user,parameter(req,'id'))});});
  app.post('/chats/:id/import/preview',async(req,res)=>{
    const user=mutation(req,true);await pruneImports(user.id);const conversation=await domain.getConversation(user,parameter(req,'id'));if((await store.usage()).databaseBytes>400_000_000)throw new AppError('DATABASE_LIMIT',409);
    const parsed=parseArchive(field(req,'archive'),{conversationId:conversation.id,selfNames:field(req,'selfNames').split(',').map(name=>name.trim()).filter(Boolean)});
    const importToken=token();await store.transaction(async tx=>{for(const old of await tx.list<{id:string}>('setting',{scope:`import:${user.id}`,limit:10}))await tx.remove('setting',old.id);const id=`import:${hash(importToken)}`;await tx.put({kind:'setting',id,scope:`import:${user.id}`,sortKey:Date.now()+15*60*1000,value:{id,conversationId:conversation.id,ownerId:user.id,expiresAt:Date.now()+15*60*1000,messages:parsed}});});
    page(req,res,{page:'import',conversation,preview:parsed.slice(0,50),importToken,importCount:parsed.length});
  });
  app.post('/chats/:id/import/confirm',async(req,res)=>{
    const user=mutation(req,true);const id=parameter(req,'id');await domain.getConversation(user,id);const key=`import:${hash(field(req,'importToken'))}`;
    await store.transaction(async tx=>{
      const preview=await tx.get<{conversationId:string;ownerId:string;expiresAt:number;messages:Message[]}>('setting',key);
      if(!preview||preview.conversationId!==id||preview.ownerId!==user.id||preview.expiresAt<Date.now())throw new AppError('IMPORT_EXPIRED',409);
      const conversation=await tx.get<Conversation>('conversation',id);
      for(let index=0;index<preview.messages.length;index+=500){const batch=preview.messages.slice(index,index+500);const existing=new Set((await tx.getMany<Message>('message',batch.map(message=>message.id))).map(message=>message.id));const documents=batch.filter(message=>!existing.has(message.id)).map(message=>({kind:'message' as const,id:message.id,scope:id,sortKey:message.at,value:message}));if(tx.putMany)await tx.putMany(documents);else for(const document of documents)await tx.put(document);}
      if(conversation)await tx.put({kind:'conversation',id,sortKey:conversation.lastMessageAt,status:conversation.pending?'pending':'resolved',value:{...conversation,historyStart:Math.min(conversation.historyStart??Infinity,...preview.messages.map(message=>message.at)),contextVersion:conversation.contextVersion+1}});
      await tx.remove('setting',key);await recordAudit(tx,user.id,'archive.imported',id);
    });
    res.redirect(303,`/chats/${id}?notice=imported`);
  });
  app.get('/settings',async(req,res)=>{
    const user=auth.requireOwner(req);await pruneImports(user.id);const raw=await store.list<Conversation>('conversation',{...cursor(query(req,'before')),limit:51});const rows=raw.slice(0,50);const savedPolicies=new Map((await store.getMany<ContactPolicy>('policy',rows.map(row=>row.id))).map(policy=>[policy.id,policy]));const policies=rows.map(conversation=>({conversation,policy:savedPolicies.get(conversation.id)??defaultPolicy(conversation.id)}));
    const stored=await store.get<User>('user',user.id);
    const last=rows.at(-1);page(req,res,{page:'settings',users:(await store.list<User>('user',{limit:20})).map(({id,username,role})=>({id,username,role})),policies,qrDataUrl:bridge.qr(),usage:await store.usage(),totpEnabled:Boolean(stored?.totpSecret),totpSetup:await auth.totpSetup(user),nextCursor:raw.length>50&&last?nextCursor(last.lastMessageAt,last.id):undefined});
  });
  app.post('/settings/policies/:id',async(req,res)=>{
    const user=mutation(req,true);const until=field(req,'autoUntil');const autoUntil=until?Date.parse(until.endsWith('Z')?until:until+'Z'):undefined;
    await domain.setPolicy(user,{id:parameter(req,'id'),readAllowed:bool(req,'readAllowed'),autoReply:bool(req,'autoReply'),maxPerDay:Number(field(req,'maxPerDay')),autoUntil,style:field(req,'style')});res.redirect(303,'/settings?notice=updated');
  });
  app.post('/settings/users',async(req,res)=>{const user=mutation(req,true);await auth.createUser(user,{username:field(req,'username'),password:field(req,'password'),role:field(req,'role') as 'owner'|'agent'});res.redirect(303,'/settings?notice=updated');});
  app.post('/settings/users/:id/revoke',async(req,res)=>{const user=mutation(req,true);await auth.revokeUser(user,parameter(req,'id'));res.redirect(303,'/settings?notice=updated');});
  app.post('/settings/whatsapp/connect',async(req,res)=>{const user=mutation(req,true);ensureWhatsApp();await bridge.sync(user.id);res.redirect(303,'/settings#pairing');});
  app.post('/settings/whatsapp/disconnect',async(req,res)=>{mutation(req,true);await bridge.disconnect();res.redirect(303,'/settings?notice=disconnected');});
  app.post('/settings/whatsapp/logout',async(req,res)=>{mutation(req,true);ensureWhatsApp();await bridge.logout();res.redirect(303,'/settings?notice=loggedout');});
  app.post('/settings/totp/setup',async(req,res)=>{const user=mutation(req,true);await auth.startTotpSetup(user);res.redirect(303,'/settings#security');});
  app.post('/settings/totp/enable',async(req,res)=>{const user=mutation(req,true);await auth.enableTotp(user,field(req,'code'));res.redirect(303,'/login');});
  app.post('/settings/backup',async(req,res)=>{mutation(req,true);const backup=await createBackup(store,config.encryptionKey);res.set({'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="inbox-backup.json"'}).send(backup);});
  app.post('/settings/restore',async(req,res)=>{const user=mutation(req,true);await bridge.disconnect();await restoreBackup(store,field(req,'backup'),encryptionKey(field(req,'backupKey')));await store.transaction(tx=>recordAudit(tx,user.id,'backup.restored',user.id));res.redirect(303,'/settings?notice=restored');});
  app.use((_req,_res,next)=>next(new AppError('NOT_FOUND',404)));
  app.use((error:unknown,req:Request,res:Response,_next:NextFunction)=>{
    if(res.headersSent){res.end();return;}
    if(error instanceof AppError&&error.code==='AUTH_REQUIRED'){res.redirect(303,'/login');return;}
    const status=error instanceof AppError?error.status:(error as {status?:number})?.status===413?413:500;
    const code=error instanceof AppError?error.code:'INTERNAL_ERROR';
    try{page(req,res,{page:'error',status,message:messages[code]??(status===413?'התוכן גדול מדי.':'לא ניתן להשלים את הפעולה כרגע. נסי שוב מהעמוד הקודם.')},status);}catch{res.status(status).type('text').send('לא ניתן להשלים את הפעולה כרגע.');}
  });
  return {app,store,domain,bridge,auth,async close(){await bridge.disconnect();await store.close();}};
}
