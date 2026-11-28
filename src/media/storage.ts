import type { MediaStorage } from '../shared/types.js';
import { encryptJson, decryptJson } from '../security/crypto.js';
const maxBytes=5*1024*1024;
function objectPath(id:string):string { if(!/^[A-Za-z0-9_-]{1,150}$/.test(id)) throw new Error('INVALID_MEDIA_PATH'); return id+'.enc'; }
function validatePath(path:string):void { if(!/^[A-Za-z0-9_-]{1,150}\.enc$/.test(path)) throw new Error('INVALID_MEDIA_PATH'); }
function encode(id:string,bytes:Uint8Array,mime:string,key:Buffer):string {
  if(bytes.byteLength>maxBytes || !['image/png','image/jpeg','image/webp'].includes(mime)) throw new Error('MEDIA_LIMIT');
  return encryptJson({bytes:Buffer.from(bytes).toString('base64'),mime},key,`media:${id}`);
}
function decode(path:string,body:string,key:Buffer):Uint8Array {
  const value=decryptJson<{bytes:string;mime:string}>(body,key,`media:${path.slice(0,-4)}`);
  const bytes=Buffer.from(value.bytes,'base64');
  if(bytes.length>maxBytes) throw new Error('MEDIA_LIMIT');
  return bytes;
}
export function createMemoryMediaStorage(key:Buffer):MediaStorage {
  const objects=new Map<string,string>();
  return {async put(id,bytes,mime){const path=objectPath(id);objects.set(path,encode(id,bytes,mime,key));return{objectPath:path};},async get(path){validatePath(path);const value=objects.get(path);if(!value)throw new Error('MEDIA_UNAVAILABLE');return decode(path,value,key);},async remove(path){validatePath(path);objects.delete(path);}};
}
export function createSupabaseMediaStorage({url,secret,bucket,key,fetcher=fetch}:{url:string;secret:string;bucket:string;key:Buffer;fetcher?:typeof fetch}):MediaStorage {
  const base=new URL(url);
  if(base.protocol!=='https:' || base.username || base.password || base.search || base.hash || !/^[A-Za-z0-9_-]+$/.test(bucket)) throw new Error('INVALID_STORAGE_CONFIGURATION');
  const headers:Record<string,string>={apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:`Bearer ${secret}`})};
  const endpoint=(path:string)=>new URL(`/storage/v1/object/${encodeURIComponent(bucket)}/${encodeURIComponent(path)}`,base).toString();
  async function request(path:string,init:RequestInit):Promise<Response> {
    validatePath(path);
    try {
      const response=await fetcher(endpoint(path),{...init,headers:{...headers,...init.headers},redirect:'error',signal:AbortSignal.timeout(15_000)});
      if(!response.ok) throw new Error();
      return response;
    } catch { throw new Error('MEDIA_UNAVAILABLE'); }
  }
  return {
    async put(id,bytes,mime){const path=objectPath(id);await request(path,{method:'POST',headers:{'content-type':'application/octet-stream','x-upsert':'true'},body:encode(id,bytes,mime,key)});return{objectPath:path};},
    async get(path){
      const response=await request(path,{method:'GET'});
      if(!response.body) throw new Error('MEDIA_UNAVAILABLE');
      const reader=response.body.getReader();const chunks:Uint8Array[]=[];let count=0;
      try {while(true){const {done,value}=await reader.read();if(done)break;count+=value.length;if(count>10*1024*1024)throw new Error('MEDIA_LIMIT');chunks.push(value);}}
      finally {await reader.cancel().catch(()=>undefined);}
      return decode(path,Buffer.concat(chunks).toString('utf8'),key);
    },
    async remove(path){await request(path,{method:'DELETE'});},
  };
}
