import { randomBytes } from 'node:crypto';
import { encryptionKey } from './security/crypto.js';
export interface AppConfig {
  mode:'demo'|'live'; production:boolean; port:number; origin:string; encryptionKey:Buffer; sessionSecret:string;
  databaseUrl?:string; databaseCaBase64?:string; supabaseUrl?:string; supabaseSecretKey?:string; storageBucket:string;
  initialOwnerUsername:string; initialOwnerPassword?:string; initialOwnerTotpSecret?:string; allowOwnerWithoutTotp:boolean;
  demoOwnerPassword?:string; demoAgentPassword?:string; enableWhatsApp:boolean;
}
export function loadConfig(env:NodeJS.ProcessEnv=process.env):AppConfig {
  const mode=env.APP_MODE==='demo'?'demo':'live';
  const production=env.NODE_ENV==='production';
  if(env.APP_MODE && !['demo','live'].includes(env.APP_MODE)) throw new Error('INVALID_APP_MODE');
  if(production && mode==='demo') throw new Error('DEMO_MODE_FORBIDDEN_IN_PRODUCTION');
  const origin=new URL(env.APP_ORIGIN ?? 'http://localhost:3000');
  if(origin.pathname!=='/' || origin.search || origin.hash || origin.username || origin.password) throw new Error('INVALID_APP_ORIGIN');
  if(mode==='live' && production && origin.protocol!=='https:') throw new Error('HTTPS_ORIGIN_REQUIRED');
  const encoded=env.APP_ENCRYPTION_KEY || (mode==='demo'?randomBytes(32).toString('base64'):'');
  const secret=env.SESSION_SECRET || (mode==='demo'?randomBytes(32).toString('base64url'):'');
  if(secret.length<32) throw new Error('SESSION_SECRET_REQUIRED');
  if(mode==='live' && !env.DATABASE_URL) throw new Error('DATABASE_URL_REQUIRED');
  const port=Number(env.PORT ?? 3000);
  if(!Number.isInteger(port) || port<0 || port>65535) throw new Error('INVALID_PORT');
  if(mode==='demo' && (!env.DEMO_OWNER_PASSWORD || !env.DEMO_AGENT_PASSWORD)) throw new Error('DEMO_PASSWORDS_REQUIRED');
  return {mode,production,port,origin:origin.origin,encryptionKey:encryptionKey(encoded),sessionSecret:secret,
    databaseUrl:env.DATABASE_URL,databaseCaBase64:env.DATABASE_CA_BASE64,supabaseUrl:env.SUPABASE_URL,supabaseSecretKey:env.SUPABASE_SECRET_KEY,storageBucket:env.SUPABASE_STORAGE_BUCKET || 'inbox-media',
    initialOwnerUsername:env.INITIAL_OWNER_USERNAME || 'owner',initialOwnerPassword:env.INITIAL_OWNER_PASSWORD,initialOwnerTotpSecret:env.INITIAL_OWNER_TOTP_SECRET,
    allowOwnerWithoutTotp:mode==='demo' || (!production && env.ALLOW_OWNER_WITHOUT_TOTP==='true'),demoOwnerPassword:env.DEMO_OWNER_PASSWORD,demoAgentPassword:env.DEMO_AGENT_PASSWORD,
    enableWhatsApp:env.ENABLE_WHATSAPP==='true'};
}
