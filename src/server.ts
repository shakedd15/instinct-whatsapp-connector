import {pathToFileURL} from 'node:url';
import {loadConfig} from './config.js';
import {createApplication} from './app.js';
import {createPostgresStore} from './db/store.js';
import {createAuth} from './security/auth.js';

export async function bootstrapOwner():Promise<void>{
  const config=loadConfig();
  if(!config.databaseUrl)throw new Error('DATABASE_URL_REQUIRED');
  const store=createPostgresStore(config.databaseUrl,config.encryptionKey,config.databaseCaBase64);
  try{await createAuth({store,config}).bootstrap();}finally{await store.close();}
}
export async function startServer(){
  const config=loadConfig();const runtime=await createApplication({config});
  const server=runtime.app.listen(config.port,config.production?'0.0.0.0':'127.0.0.1',()=>console.log(`Inbox server listening on port ${config.port} (${config.mode}).`));
  server.requestTimeout=30_000;server.headersTimeout=10_000;
  let stopping=false;
  const stop=async()=>{if(stopping)return;stopping=true;const timeout=setTimeout(()=>process.exit(1),10_000);timeout.unref();server.close();try{await runtime.close();clearTimeout(timeout);process.exitCode=0;}catch{process.exitCode=1;}};
  process.once('SIGTERM',()=>{void stop();});process.once('SIGINT',()=>{void stop();});
  return{server,...runtime};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)startServer().catch(()=>{console.error('STARTUP_FAILED: check server configuration, database migration, and initial owner settings.');process.exitCode=1;});
