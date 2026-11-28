import {encryptJson,decryptJson} from '../security/crypto.js';
import type {ContactPolicy,Conversation,Document,Draft,Message,RecordKind,Store} from '../shared/types.js';
import {AppError} from './service.js';
const kinds:RecordKind[]=['conversation','message','draft','policy'];
const maxBytes=20*1024*1024;
export async function createBackup(store:Store,key:Buffer):Promise<string> {
  const records:Document[]=[];let bytes=0;
  for(const kind of kinds){
    let before:number|undefined;let beforeId:string|undefined;
    while(true){
      const rows=await store.list<Record<string,unknown>>(kind,{before,beforeId,limit:200});
      if(!rows.length)break;
      for(const row of rows){
        const sortKey=Number(kind==='message'?row.at:kind==='conversation'?row.lastMessageAt:kind==='draft'?row.updatedAt:0);
        const record:Document={kind,id:String(row.id),scope:typeof row.conversationId==='string'?row.conversationId:undefined,sortKey,status:typeof row.status==='string'?row.status:undefined,value:row};
        bytes+=Buffer.byteLength(JSON.stringify(record));if(bytes>maxBytes)throw new AppError('BACKUP_TOO_LARGE',413);
        records.push(record);
      }
      if(rows.length<200)break;
      const last=rows.at(-1)!;before=Number(kind==='message'?last.at:kind==='conversation'?last.lastMessageAt:kind==='draft'?last.updatedAt:0);beforeId=String(last.id);
    }
  }
  return JSON.stringify({format:'instinct-inbox-backup',version:1,createdAt:new Date().toISOString(),encrypted:encryptJson({records},key,'backup:v1')});
}
export async function restoreBackup(store:Store,text:string,key:Buffer):Promise<number> {
  if(Buffer.byteLength(text)>30*1024*1024)throw new AppError('BACKUP_TOO_LARGE',413);
  let records:Document[];
  try{
    const envelope=JSON.parse(text) as {format:string;version:number;encrypted:string};
    if(envelope.format!=='instinct-inbox-backup'||envelope.version!==1)throw new Error();
    const payload=decryptJson<{records:Document[]}>(envelope.encrypted,key,'backup:v1');
    if(!Array.isArray(payload.records)||payload.records.length>100_000)throw new Error();
    records=payload.records;
    for(const record of records)if(!kinds.includes(record.kind)||typeof record.id!=='string'||record.id.length>200||!record.value||typeof record.value!=='object'||!Number.isSafeInteger(record.sortKey??0))throw new Error();
  }catch{throw new AppError('INVALID_BACKUP');}
  return store.transaction(async tx=>{
    for(const record of records){
      if(record.kind==='policy')record.value={...(record.value as ContactPolicy),autoReply:false,autoUntil:undefined};
      if(record.kind==='draft')record.value={...(record.value as Draft),status:'stale'};
      if(record.kind==='message'){const message={...(record.value as Message)};delete message.mediaId;record.value=message;}
      if(record.kind==='conversation'){
        const value=record.value as Conversation;const current=await tx.get<Conversation>('conversation',record.id);
        record.value={...value,contextVersion:Math.max(value.contextVersion??0,current?.contextVersion??0)+1,historyComplete:false};
        record.status=value.pending?'pending':'resolved';
      }
      await tx.put(record);
    }
    for(const item of await tx.list<{id:string;conversationId:string;createdAt:number;status:string}>('outbox',{limit:2000}))if(['queued','preparing'].includes(item.status))await tx.put({kind:'outbox',id:item.id,scope:item.conversationId,status:'cancelled',sortKey:item.createdAt,value:{...item,status:'cancelled'}});
    return records.length;
  });
}
