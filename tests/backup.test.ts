import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../src/db/store.js';
import {createBackup,restoreBackup} from '../src/conversations/backup.js';
test('backup excludes sessions and device keys and restoration never enables auto sending',async()=>{
  const source=createMemoryStore();const target=createMemoryStore();const key=Buffer.alloc(32,2);
  await source.transaction(async tx=>{
    await tx.put({kind:'session',id:'session',value:{secret:'session'}});
    await tx.put({kind:'wa-auth',id:'creds',value:{secret:'device'}});
    await tx.put({kind:'policy',id:'chat',value:{id:'chat',autoReply:true,autoUntil:9999999999999,readAllowed:true,maxPerDay:5,style:'short'}});
    await tx.put({kind:'message',id:'message',scope:'chat',sortKey:1,value:{id:'message',text:'private',mediaId:'old'}});
  });
  const backup=await createBackup(source,key);
  assert.ok(!backup.includes('private'));
  await restoreBackup(target,backup,key);
  assert.equal(await target.get('session','session'),undefined);
  assert.equal(await target.get('wa-auth','creds'),undefined);
  assert.equal((await target.get<{autoReply:boolean}>('policy','chat'))?.autoReply,false);
  assert.equal((await target.get<{mediaId?:string}>('message','message'))?.mediaId,undefined);
});
test('invalid backup keys do not partially restore records',async()=>{
  const store=createMemoryStore();const text=await createBackup(store,Buffer.alloc(32,1));
  await assert.rejects(restoreBackup(store,text,Buffer.alloc(32,2)));
  assert.equal(await store.count('conversation'),0);
});
