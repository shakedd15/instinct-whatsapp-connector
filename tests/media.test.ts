import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryMediaStorage, createSupabaseMediaStorage } from '../src/media/storage.js';
test('encrypted media round trips without keeping plaintext objects',async()=>{
  const storage=createMemoryMediaStorage(Buffer.alloc(32,4));
  const {objectPath}=await storage.put('picture',Buffer.from('image-data'),'image/png');
  assert.deepEqual(await storage.get(objectPath),Buffer.from('image-data'));
  await storage.remove(objectPath);
  await assert.rejects(storage.get(objectPath));
});
test('Supabase new secret keys stay server side and external redirects are blocked',async()=>{
  const calls:Array<{url:string;init:RequestInit}>=[];
  const fetcher=async(url:string|URL|Request,init?:RequestInit)=>{calls.push({url:String(url),init:init!});return new Response('',{status:200});};
  const storage=createSupabaseMediaStorage({url:'https://project.supabase.co',secret:'sb_secret_private',bucket:'inbox-media',key:Buffer.alloc(32,8),fetcher:fetcher as typeof fetch});
  await storage.put('image',Buffer.from('private image'),'image/png');
  const headers=new Headers(calls[0]!.init.headers);
  assert.equal(headers.get('apikey'),'sb_secret_private');
  assert.equal(headers.get('authorization'),null);
  assert.equal(calls[0]!.init.redirect,'error');
  assert.ok(!String(calls[0]!.init.body).includes('private image'));
});
test('media paths and application file limits reject invalid values before requests',async()=>{
  let requests=0;
  const storage=createSupabaseMediaStorage({url:'https://project.supabase.co',secret:'secret',bucket:'inbox-media',key:Buffer.alloc(32,8),fetcher:(async()=>{requests++;return new Response();}) as typeof fetch});
  await assert.rejects(storage.get('../secrets'));
  await assert.rejects(storage.put('large',new Uint8Array(5*1024*1024+1),'image/png'));
  assert.equal(requests,0);
});
