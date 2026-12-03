// Production business and Merchant API composition. Disabled until explicit cutover.
import {productionIdentity,productionAuthEnabled} from './production-auth.mjs';
import {productionFirestoreBusinessRunner,productionFirestorePaymeRunner,productionPaymeEnabled} from './firestore-rest.mjs';
import {createPaymeHandler,PAYME_PATH} from './payme-protocol.mjs';
import {createPaymeService} from './payme-service.mjs';
import {firestorePaymeAtomic} from './payme-firestore.mjs';
import {createFirestoreApi} from './firestore-api.mjs';
import {remainingBudget,boundedJson} from './staging-worker.mjs';
const EMAIL='n99-production-writer@optovikn99.iam.gserviceaccount.com';
const fail=()=>{throw Object.assign(Error('production-unavailable'),{status:503});};
const ok=v=>{if(!v)fail();};
export function productionMerchantConfigured(env){
 const login=env?.N99_PAYME_PRODUCTION_LOGIN,key=env?.N99_PAYME_PRODUCTION_KEY;
 return productionPaymeEnabled(env)&&typeof login==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(login)&&typeof key==='string'&&/^[\x21-\x7e]{36}$/.test(key)&&key!==env.N99_PAYME_TEST_KEY&&['enabled','disabled'].includes(env.N99_PRODUCTION_PAYME_ADMISSION);
}
export function productionWorkerEnabled(env){
 return productionAuthEnabled(env)&&env?.N99_PRODUCTION_HTTP==='enabled'&&env?.N99_PRODUCTION_WRITES==='enabled'&&(env?.N99_PAYME_MODE==='disabled'||productionMerchantConfigured(env))&&env?.N99_SMS_ENABLED==='disabled'&&env?.N99_STUDIO_ENABLED==='disabled'&&/^[a-f0-9]{32}$/.test(env?.N99_PRODUCTION_CUTOVER_ID??'')&&/^[a-f0-9]{64}$/.test(env?.N99_PRODUCTION_SOURCE_SHA256??'');
}
const b64=b=>btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const enc=v=>b64(new TextEncoder().encode(JSON.stringify(v)));
export async function productionWriterToken(env,deadline,{fetcher=fetch,clock=Date.now}={}){
 ok(productionWorkerEnabled(env));
 try{
  const a=JSON.parse(env.N99_PRODUCTION_WRITER_SERVICE_ACCOUNT);
  ok(a?.type==='service_account'&&a.project_id==='optovikn99'&&a.client_email===EMAIL&&typeof a.private_key_id==='string'&&a.private_key_id.length>0&&a.private_key_id.length<=128&&typeof a.private_key==='string'&&a.private_key.length<=8192);
  const now=Math.floor(clock()/1000);
  const input=enc({alg:'RS256',typ:'JWT',kid:a.private_key_id})+'.'+enc({iss:EMAIL,scope:'https://www.googleapis.com/auth/datastore',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+300});
  const pem=a.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,'');
  const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(input));
  const res=await fetcher('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:input+'.'+b64(new Uint8Array(signature))}),signal:AbortSignal.timeout(remainingBudget(deadline,8000,clock()))});
  ok(res.ok);
  const t=await boundedJson(res,32768);
  ok(typeof t.access_token==='string'&&t.access_token.length>0&&t.access_token.length<=16384&&!/\s/.test(t.access_token)&&Number.isSafeInteger(t.expires_in)&&t.expires_in>0&&t.expires_in<=86400);
  return t.access_token;
 }catch{fail();}
}
// Telegram, SMS and Studio remain excluded; Payme routes require explicit approval.
const routes=new Set(['/v1/orders','/v1/transition','/v1/abandon','/v1/catalog/list','/v1/orders/list','/v1/admin/orders/list','/v1/orders/get','/v1/admin/product','/v1/admin/note','/v1/admin/delivery','/v1/shop/get','/v1/admin/shop','/v1/account/role','/v1/profile/get','/v1/profile/save','/v1/quote','/v1/banners/list','/v1/admin/banners/list','/v1/admin/banner']);
const paymentRoutes=new Set(['/v1/payme/checkout','/v1/payme/status']);
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-N99-Backend':'firestore-production','Access-Control-Allow-Origin':'*'};
const json=(value,status=200)=>Response.json(value,{status,headers});
export function createProductionWorker({fetcher=fetch,clock=Date.now}={}){
 const api=createFirestoreApi({
  production:true,clock,enabled:productionWorkerEnabled,
  authenticate:(request,env,deadline)=>productionIdentity(request,env,deadline,{fetcher,clock}),
  runner:async(env,deadline,onTiming,path)=>{
   const run=productionFirestoreBusinessRunner({env,token:await productionWriterToken(env,deadline,{fetcher,clock}),deadline,fetcher,clock,onTiming});
   return (task,initial,options)=>run(task,initial,{...options,requirePayme:paymentRoutes.has(path)});
  },
  paymeEnabled:env=>productionMerchantConfigured(env)&&env.N99_PRODUCTION_PAYME_ADMISSION==='enabled',
  fiscalRequired:env=>env.N99_PAYME_FISCAL==='enabled'
 });
 return {async fetch(request,env){
  const url=new URL(request.url),path=url.pathname;
  const configured=productionWorkerEnabled(env),merchant=configured&&productionMerchantConfigured(env);
  if(request.method==='GET'&&path==='/')return json({app:'OPTOVIK N99',environment:'production',backend:'firestore-production',configured,paymentEnabled:merchant&&env.N99_PRODUCTION_PAYME_ADMISSION==='enabled'});
  if(path===PAYME_PATH){
   if(!merchant||url.protocol!=='https:')return json({error:'not-found'},404);
   const deadline=clock()+24000;
   return createPaymeHandler({
    username:env.N99_PAYME_PRODUCTION_LOGIN,key:env.N99_PAYME_PRODUCTION_KEY,enabled:true,receiptsEnabled:env.N99_PAYME_RECEIPTS==='enabled',
    service:async(method,params)=>{
     const token=await productionWriterToken(env,deadline,{fetcher,clock});
     const run=productionFirestorePaymeRunner({env,token,deadline,fetcher,clock});
     return createPaymeService({atomic:firestorePaymeAtomic(run,{statement:method==='GetStatement',fiscalRequired:env.N99_PAYME_FISCAL==='enabled'}),clock})(method,params);
    }
   })(request);
  }
  if(!(routes.has(path)||(merchant&&paymentRoutes.has(path)))||!['POST','OPTIONS'].includes(request.method))return json({error:'not-found'},404);
  if(!productionWorkerEnabled(env))return json({error:'unavailable'},503);
  return api.fetch(request,env);
 }};
}
export default createProductionWorker();
