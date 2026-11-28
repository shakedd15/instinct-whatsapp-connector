import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';

test('built application works through HTML forms without a browser script',async t=>{
  const password=randomBytes(24).toString('base64url');
  Object.assign(process.env,{NODE_ENV:'test',APP_MODE:'demo',PORT:'0',APP_ORIGIN:'http://localhost:3000',DEMO_OWNER_PASSWORD:password,DEMO_AGENT_PASSWORD:randomBytes(24).toString('base64url')});
  const {startServer}=await import('../../dist/server.js');
  const runtime=await startServer();
  if(!runtime.server.listening)await new Promise(resolve=>runtime.server.once('listening',resolve));
  t.after(async()=>{await runtime.close();await new Promise(resolve=>runtime.server.close(resolve));});
  const origin=`http://127.0.0.1:${runtime.server.address().port}`;
  let cookies='';
  async function request(route,fields){
    const response=await fetch(origin+route,{method:fields?'POST':'GET',redirect:'manual',headers:{Cookie:cookies,...(fields?{Origin:'http://localhost:3000','Content-Type':'application/x-www-form-urlencoded'}:{})},body:fields?new URLSearchParams(fields):undefined});
    const jar=new Map(cookies.split('; ').filter(Boolean).map(cookie=>{const separator=cookie.indexOf('=');return[cookie.slice(0,separator),cookie.slice(separator+1)];}));
    for(const value of response.headers.getSetCookie()){const cookie=value.split(';')[0];const separator=cookie.indexOf('=');jar.set(cookie.slice(0,separator),cookie.slice(separator+1));}
    cookies=[...jar].map(([name,value])=>`${name}=${value}`).join('; ');
    return response;
  }
  const login=await(await request('/login')).text();
  const token=login.match(/name="_csrf" value="([^"]+)"/)[1];
  assert.equal((await request('/login',{username:'owner',password,_csrf:token})).status,303);
  const inbox=await(await request('/inbox')).text();
  assert.match(inbox,/נועה/);assert.match(inbox,/הדגמה/);
  const chat=inbox.match(/href="(\/chats\/[a-f0-9]{64})"/)[1];
  const page=await(await request(chat)).text();assert.match(page,/<textarea/);assert.match(page,/name="contextVersion"/);
  const exported=await request(chat+'/export');assert.equal(exported.status,200);assert.match(exported.headers.get('content-disposition'),/attachment/);assert.match(await exported.text(),/\[\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}\]/);
  const csrf=page.match(/name="_csrf" value="([^"]+)"/)[1];
  assert.equal((await request('/logout',{_csrf:csrf})).status,303);
  assert.equal((await request('/inbox')).status,303);
});
