import test from 'node:test';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {createApplication} from '../src/app.js';
import {loadConfig} from '../src/config.js';
import type {ContactPolicy,Conversation,Draft,OutboxItem} from '../src/shared/types.js';

async function fixture(t:test.TestContext){
  const runtime=await createApplication({config:loadConfig({APP_MODE:'demo',APP_ORIGIN:'http://localhost:3000',DEMO_OWNER_PASSWORD:'owner-local-test-password',DEMO_AGENT_PASSWORD:'agent-local-test-password',NODE_ENV:'test'})});
  const server=runtime.app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async()=>{await runtime.close();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  async function client(username:string,password:string){
    let cookies='';
    const request=async(path:string,fields?:Record<string,string>)=>{
      const response=await fetch(origin+path,{method:fields?'POST':'GET',redirect:'manual',headers:{Cookie:cookies,...(fields?{'Content-Type':'application/x-www-form-urlencoded',Origin:'http://localhost:3000'}:{})},body:fields?new URLSearchParams(fields):undefined});
      const newCookies=response.headers.getSetCookie().map(cookie=>cookie.split(';')[0]!);
      if(newCookies.length){const jar=new Map(cookies.split('; ').filter(Boolean).map(value=>{const index=value.indexOf('=');return[value.slice(0,index),value.slice(index+1)];}));for(const cookie of newCookies){const index=cookie.indexOf('=');jar.set(cookie.slice(0,index),cookie.slice(index+1));}cookies=[...jar].map(([key,value])=>`${key}=${value}`).join('; ');}
      return response;
    };
    const loginHtml=await(await request('/login')).text();const csrf=loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];assert.ok(csrf);
    const result=await request('/login',{username,password,_csrf:csrf});assert.equal(result.status,303);
    const page=await(await request('/inbox')).text();
    const sessionCsrf=page.match(/name="_csrf" value="([^"]+)"/)?.[1];assert.ok(sessionCsrf);
    return{request,csrf:sessionCsrf};
  }
  return{...runtime,origin,client};
}
test('private React pages require login and agent has no settings access',async t=>{
  const app=await fixture(t);
  const response=await fetch(app.origin+'/inbox',{redirect:'manual'});assert.equal(response.status,303);
  assert.equal(response.headers.get('referrer-policy'),'same-origin');
  assert.equal((await fetch(app.origin+'/healthz')).status,200);
  const agent=await app.client('agent','agent-local-test-password');
  assert.equal((await agent.request('/settings')).status,403);
  assert.equal((await agent.request('/sync',{_csrf:'wrong'})).status,403);
});
test('complete HTML-only draft approval and single send flow works in local demo',async t=>{
  const app=await fixture(t);const owner=await app.client('owner','owner-local-test-password');const agent=await app.client('agent','agent-local-test-password');
  const conversation=(await app.store.list<Conversation>('conversation')).find(row=>!row.isGroup)!;assert.ok(conversation);
  let response=await agent.request(`/chats/${conversation.id}/drafts`,{_csrf:agent.csrf,requestId:'draft-request',text:'תודה, נדבר מחר',contextVersion:String(conversation.contextVersion)});assert.equal(response.status,303);
  const draft=(await app.store.list<Draft>('draft'))[0]!;
  response=await agent.request(`/drafts/${draft.id}/approve`,{_csrf:agent.csrf,revision:'1',contextVersion:String(draft.contextVersion)});assert.equal(response.status,403);
  response=await owner.request(`/drafts/${draft.id}/approve`,{_csrf:owner.csrf,revision:'1',contextVersion:String(draft.contextVersion)});assert.equal(response.status,303);
  const fields={_csrf:agent.csrf,requestId:'send-request',revision:String(draft.revision),contextVersion:String(draft.contextVersion)};
  assert.equal((await agent.request(`/drafts/${draft.id}/send`,fields)).status,303);
  assert.equal((await agent.request(`/drafts/${draft.id}/send`,fields)).status,303);
  for(let i=0;i<40;i++){if((await app.store.list<OutboxItem>('outbox'))[0]?.status==='accepted')break;await new Promise(resolve=>setTimeout(resolve,10));}
  const items=await app.store.list<OutboxItem>('outbox');assert.equal(items.length,1);assert.equal(items[0]?.status,'accepted');
});
test('conversation permissions also protect exports',async t=>{
  const app=await fixture(t);const agent=await app.client('agent','agent-local-test-password');
  const conversation=(await app.store.list<Conversation>('conversation'))[0]!;
  await app.store.transaction(tx=>tx.put<ContactPolicy>({kind:'policy',id:conversation.id,value:{id:conversation.id,readAllowed:false,autoReply:false,maxPerDay:5,style:''}}));
  assert.equal((await agent.request(`/chats/${conversation.id}/export`)).status,403);
});
