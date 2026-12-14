// Production business and Merchant API composition. Disabled until explicit cutover.
import {trackedRunner} from './production-drain.mjs';
import {productionIdentity,productionAuthEnabled} from './production-auth.mjs';
import {productionFirestoreBusinessRunner,productionFirestorePaymeRunner,productionPaymeEnabled} from './firestore-rest.mjs';
import {createPaymeHandler,PAYME_PATH} from './payme-protocol.mjs';
import {createPaymeService} from './payme-service.mjs';
import {firestorePaymeAtomic} from './payme-firestore.mjs';
import {sweepPaymeReservations} from './payme-expiry.mjs';
import {createFirestoreApi} from './firestore-api.mjs';
import {createProductionMedia,MEDIA_PATH} from './production-media.mjs';
import {remainingBudget,boundedJson} from './staging-worker.mjs';
const EMAIL='n99-production-writer@optovikn99.iam.gserviceaccount.com';
const fail=()=>{throw Object.assign(Error('production-unavailable'),{status:503});};
const ok=v=>{if(!v)fail();};
export function productionPaymentsConfigured(env){
 const login=env?.N99_PRODUCTION_PAYME_LOGIN,key=env?.N99_PRODUCTION_PAYME_KEY;
 return productionPaymeEnabled(env)&&typeof login==='string'&&/^[!-~]{1,128}$/.test(login)&&!login.includes(':')&&typeof key==='string'&&/^[!-~]{36}$/.test(key)&&key!==env.N99_PAYME_TEST_KEY;
}
export function productionWorkerEnabled(env){
 return (env?.N99_PRODUCTION_PAYME_AUTH_PROBE===undefined||env.N99_PRODUCTION_PAYME_AUTH_PROBE==='disabled')&&productionAuthEnabled(env)&&env?.N99_PRODUCTION_HTTP==='enabled'&&env?.N99_PRODUCTION_WRITES==='enabled'&&(env?.N99_PAYME_MODE==='disabled'||productionPaymeEnabled(env))&&env?.N99_SMS_ENABLED==='disabled'&&env?.N99_STUDIO_ENABLED==='disabled'&&/^[a-f0-9]{32}$/.test(env?.N99_PRODUCTION_CUTOVER_ID??'')&&/^[a-f0-9]{64}$/.test(env?.N99_PRODUCTION_SOURCE_SHA256??'');
}
const b64=b=>btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const enc=v=>b64(new TextEncoder().encode(JSON.stringify(v)));
export async function productionWriterToken(env,deadline,{fetcher=fetch,clock=Date.now}={}){
 ok(productionWorkerEnabled(env));
 return writerToken(env,deadline,{fetcher,clock});
}
async function writerToken(env,deadline,{fetcher,clock,diagnostic=()=>{}}){
 try{
  diagnostic('key');
  const a=JSON.parse(env.N99_PRODUCTION_WRITER_SERVICE_ACCOUNT);
  ok(a?.type==='service_account'&&a.project_id==='optovikn99'&&a.client_email===EMAIL&&typeof a.private_key_id==='string'&&a.private_key_id.length>0&&a.private_key_id.length<=128&&typeof a.private_key==='string'&&a.private_key.length<=8192);
  diagnostic('sign');
  const now=Math.floor(clock()/1000);
  const input=enc({alg:'RS256',typ:'JWT',kid:a.private_key_id})+'.'+enc({iss:EMAIL,scope:'https://www.googleapis.com/auth/datastore',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+300});
  const pem=a.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,'');
  const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(input));
  diagnostic('oauth');
  const res=await fetcher('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:input+'.'+b64(new Uint8Array(signature))}),signal:AbortSignal.timeout(remainingBudget(deadline,8000,clock()))});
  diagnostic('oauth',res.status);
  ok(res.ok);
  diagnostic('oauth-response');
  const t=await boundedJson(res,32768);
  ok(typeof t.access_token==='string'&&t.access_token.length>0&&t.access_token.length<=16384&&!/\s/.test(t.access_token)&&Number.isSafeInteger(t.expires_in)&&t.expires_in>0&&t.expires_in<=86400);
  return t.access_token;
 }catch{fail();}
}
// One short-lived, authenticated, read-only probe before cutover. No live route
// is enabled by this code; invoke via a private Cloudflare service binding.
const preflightPath='/internal/preflight';
const disabledFlags=['N99_FIRESTORE_CANDIDATE','N99_PRODUCTION_AUTH','N99_PRODUCTION_HTTP','N99_PRODUCTION_WRITES','N99_PAYME_MODE','N99_SMS_ENABLED','N99_STUDIO_ENABLED','N99_PRODUCTION_PAYME','N99_PAYME_FISCAL','N99_PAYME_RECEIPTS','N99_PRODUCTION_PAYME_EXPIRY','N99_PRODUCTION_MEDIA'];
// Provider-coordinated credential check only; never attach a business service.
// Fixed diagnostic labels only. Never include request URL, headers, body,
// environment values, credential lengths or secrets in logs or responses.
function paymeAuthProbePhase(request,env,now){
 const url=new URL(request.url),until=env?.N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL;
 const login=env?.N99_PRODUCTION_PAYME_LOGIN,key=env?.N99_PRODUCTION_PAYME_KEY;
 if(env?.N99_PRODUCTION_PAYME_AUTH_PROBE!=='enabled')return 'mode';
 if(env.FIREBASE_PROJECT_ID!=='optovikn99'||env.N99_DATASET!=='production')return 'dataset';
 if(!disabledFlags.every(k=>env[k]==='disabled'))return 'business-flags';
 if(env.N99_PRODUCTION_PREFLIGHT_TOKEN)return 'preflight-token';
 if(typeof until!=='string'||!/^\d{13}$/.test(until))return 'deadline-format';
 if(!Number.isSafeInteger(now)||Number(until)<=now||Number(until)-now>900000)return 'deadline-window';
 if(typeof login!=='string'||!/^[!-~]{1,128}$/.test(login)||login.includes(':'))return 'login-format';
 if(typeof key!=='string'||!/^[!-~]{36}$/.test(key))return 'key-format';
 if(key===env.N99_PAYME_TEST_KEY)return 'sandbox-key-conflict';
 if(request.method!=='POST'||url.pathname!==PAYME_PATH||url.search)return 'request-shape';
 if(url.origin!=='https://internal.test')return 'request-origin';
 return 'ready';
}
// Private, read-only configuration diagnostic. No credentials or credential
// lengths are returned. The public gateway does not route this path.
const authStatusPath='/internal/payme-auth-status';
function paymeAuthStatus(request,env,now){
 const url=new URL(request.url);
 if(request.method!=='GET'||url.origin!=='https://internal.test'||url.search||request.headers.has('Authorization')||env?.FIREBASE_PROJECT_ID!=='optovikn99'||env.N99_DATASET!=='production'||!disabledFlags.every(k=>env[k]==='disabled')||env.N99_PRODUCTION_PREFLIGHT_TOKEN||!['enabled','disabled'].includes(env.N99_PRODUCTION_PAYME_AUTH_PROBE))return null;
 const until=env.N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL;
 const login=env.N99_PRODUCTION_PAYME_LOGIN,key=env.N99_PRODUCTION_PAYME_KEY;
 const deadlineFormat=typeof until==='string'&&/^\d{13}$/.test(until);
 const deadlineValid=deadlineFormat&&Number.isSafeInteger(now)&&Number(until)>now&&Number(until)-now<=900000;
 const loginFormat=typeof login==='string'&&/^[!-~]{1,128}$/.test(login)&&!login.includes(':');
 const keyFormat=typeof key==='string'&&/^[!-~]{36}$/.test(key);
 return {diagnostic:'payme-auth-status-v1',probeEnabled:env.N99_PRODUCTION_PAYME_AUTH_PROBE==='enabled',deadlineFormat,deadlineValid,loginFormat,keyFormat,sandboxKeyConflict:typeof key==='string'&&key===env.N99_PAYME_TEST_KEY,businessDisabled:true};
}
function preflightAllowed(request,env,now){
 if((env?.N99_PRODUCTION_PAYME_AUTH_PROBE!==undefined&&env.N99_PRODUCTION_PAYME_AUTH_PROBE!=='disabled')||env?.FIREBASE_PROJECT_ID!=='optovikn99'||env?.N99_DATASET!=='production'||!disabledFlags.every(k=>env[k]==='disabled')||request.method!=='GET'||new URL(request.url).protocol!=='https:')return false;
 const secret=env.N99_PRODUCTION_PREFLIGHT_TOKEN;
 if(typeof secret!=='string'||!/^\d{13}\.[a-f0-9]{64}$/.test(secret))return false;
 const until=Number(secret.slice(0,13));
 if(!Number.isSafeInteger(now)||until<=now||until-now>1800000)return false;
 const supplied=request.headers.get('Authorization');
 const expected='Bearer '+secret;
 if(typeof supplied!=='string'||supplied.length!==expected.length)return false;
 let diff=0;for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^supplied.charCodeAt(i);
 return diff===0;
}
async function preflight(env,{fetcher,clock,diagnostic}){
 const deadline=clock()+24000;
 const token=await writerToken(env,deadline,{fetcher,clock,diagnostic});
 const db='projects/optovikn99/databases/(default)/documents';
 const call=async(method,body,cap=5000)=>{
  diagnostic(method);
  const res=await fetcher('https://firestore.googleapis.com/v1/'+db+':'+method,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(remainingBudget(deadline,cap,clock()))});
  diagnostic(method,res.status);
  ok(res.ok);
  diagnostic(method+'-response');
  return boundedJson(res,32768);
 };
 const {transaction}=await call('beginTransaction',{options:{readOnly:{}}});
 ok(typeof transaction==='string'&&transaction.length>0&&transaction.length<=4096);
 let original;
 try{
  const name=db+'/n99Settings/dataset';
  const rows=await call('batchGet',{documents:[name],transaction});
  ok(Array.isArray(rows)&&rows.length===1&&rows[0]?.missing===name&&!rows[0]?.found);
  const query=await call('runQuery',{structuredQuery:{from:[{collectionId:'n99PaymeTransactions'}],limit:1},transaction});
  // Firestore may append a completion-only response after readTime.
  ok(Array.isArray(query)&&query.length>=1&&query.length<=2&&query.some(r=>typeof r?.readTime==='string')&&query.every(r=>r&&typeof r==='object'&&!r.document&&!r.transaction&&!r.skippedResults&&(typeof r.readTime==='string'||r.done===true)));
 }catch(e){original=e;throw e;}
 finally{
  // Preserve the failing operation when cleanup succeeds or fails.
  const saved=diagnostic();
  try{await call('rollback',{transaction},2000);}
  catch(e){if(!original)throw e;}
  finally{if(original)diagnostic(saved.phase,saved.httpStatus);}
 }
 return {auth:'PASS',transaction:'PASS',read:'PASS',query:'PASS',rollback:'PASS',dataset:'NOT IMPORTED',writes:0};
}
// Telegram, SMS and Studio remain disabled; merchant route is separately authenticated.
const routes=new Set(['/v1/orders','/v1/transition','/v1/abandon','/v1/catalog/list','/v1/orders/list','/v1/admin/orders/list','/v1/orders/get','/v1/admin/product','/v1/admin/note','/v1/admin/delivery','/v1/shop/get','/v1/admin/shop','/v1/account/role','/v1/profile/get','/v1/profile/save','/v1/quote','/v1/banners/list','/v1/admin/banners/list','/v1/admin/banner']);
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-N99-Backend':'firestore-production','Access-Control-Allow-Origin':'*'};
const json=(value,status=200)=>Response.json(value,{status,headers});
export function createProductionWorker({fetcher=(...args)=>globalThis.fetch(...args),clock=Date.now,probeDiagnostic=phase=>console.info('n99-payme-auth-probe',phase),drainGate=null}={}){
 const runnerFor=(factory,env,token,deadline,onTiming)=>{
  const build=f=>factory({env,token,deadline,fetcher:f,clock,onTiming});
  return drainGate===null?build(fetcher):trackedRunner(build,{gate:drainGate(env),fetcher});
 };
 const api=createFirestoreApi({
  production:true,clock,enabled:productionWorkerEnabled,
  authenticate:(request,env,deadline)=>productionIdentity(request,env,deadline,{fetcher,clock}),
  runner:async(env,deadline,onTiming)=>runnerFor(productionFirestoreBusinessRunner,env,await productionWriterToken(env,deadline,{fetcher,clock}),deadline,onTiming),
  paymeEnabled:productionPaymentsConfigured,fiscalRequired:env=>productionPaymentsConfigured(env)&&env.N99_PAYME_FISCAL==='enabled'
 });
 const media=createProductionMedia({enabled:productionWorkerEnabled,clock,fetcher,authenticate:(request,env,deadline)=>productionIdentity(request,env,deadline,{fetcher,clock}),runner:async(env,deadline)=>runnerFor(productionFirestoreBusinessRunner,env,await productionWriterToken(env,deadline,{fetcher,clock}),deadline)});
 return {async scheduled(_event,env){
  if(!productionWorkerEnabled(env)||!productionPaymentsConfigured(env)||env.N99_PRODUCTION_PAYME_EXPIRY!=='enabled')return;
  // No public route. Keep production batches small and share a bounded sweep deadline.
  const end=clock()+60000;
  let token;
  const result=await sweepPaymeReservations({clock,batch:2,runner:async requested=>{
   const deadline=Math.min(requested,end);
   if(deadline-clock()<1500)throw Error('expiry-budget-exhausted');
   if(!token)token=await productionWriterToken(env,deadline,{fetcher,clock});
   return runnerFor(productionFirestorePaymeRunner,env,token,deadline);
  }});
  console.info('production-payme-expiry',JSON.stringify(result));
  if(result.failed)throw Error('production-payme-expiry-incomplete');
  return result;
 },async fetch(request,env){
  const path=new URL(request.url).pathname;
  if(path===MEDIA_PATH)return media(request,env);
  if(path===authStatusPath){
   const status=paymeAuthStatus(request,env,clock());
   return status?new Response(JSON.stringify(status),{status:200,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}}):json({error:'not-found'},404);
  }
  if(path===preflightPath){
   if(!preflightAllowed(request,env,clock()))return json({error:'not-found'},404);
   let info={phase:'start'};
   const diagnostic=(phase,status)=>{if(phase===undefined)return info;info={phase,...(Number.isInteger(status)&&status>=100&&status<=599?{httpStatus:status}:{})};};
   try{return json(await preflight(env,{fetcher,clock,diagnostic}));}catch{return json({error:'preflight-failed',...info},503);}
  }
  if(request.method==='GET'&&path==='/')return json({app:'OPTOVIK N99',environment:'production',backend:'firestore-production',configured:productionWorkerEnabled(env),paymentConfigured:productionWorkerEnabled(env)&&productionPaymentsConfigured(env)});
  if(path===PAYME_PATH){
   if(env?.N99_PRODUCTION_PAYME_AUTH_PROBE==='enabled'){
    const phase=paymeAuthProbePhase(request,env,clock());
    // Diagnostic failures must never allow a request through.
    try{probeDiagnostic(phase);}catch{return json({error:'not-found'},404);}
    if(phase!=='ready')return json({error:'not-found'},404);
    // The existing transport authenticates before its disabled-service guard.
    // Valid JSON + correct credentials => -32400; wrong credentials => -32504.
    // No service, no token, no network, no successful transaction response.
    return createPaymeHandler({username:env.N99_PRODUCTION_PAYME_LOGIN,key:env.N99_PRODUCTION_PAYME_KEY,enabled:false})(request);
   }
   if(!productionWorkerEnabled(env)||!productionPaymentsConfigured(env)||new URL(request.url).protocol!=='https:')return json({error:'not-found'},404);
   const deadline=clock()+24000;
   return createPaymeHandler({
    username:env.N99_PRODUCTION_PAYME_LOGIN,key:env.N99_PRODUCTION_PAYME_KEY,enabled:true,
    receiptsEnabled:env.N99_PAYME_RECEIPTS==='enabled',
    service:async(method,params)=>{
     const token=await productionWriterToken(env,deadline,{fetcher,clock});
     const run=runnerFor(productionFirestorePaymeRunner,env,token,deadline);
     return createPaymeService({atomic:firestorePaymeAtomic(run,{statement:method==='GetStatement',fiscalRequired:env.N99_PAYME_FISCAL==='enabled'}),clock})(method,params);
    }
   })(request);
  }
  const paymentRoute=path==='/v1/payme/checkout'||path==='/v1/payme/status';
  if(paymentRoute&&!productionPaymentsConfigured(env))return json({error:'not-found'},404);
  if(!(routes.has(path)||paymentRoute)||!['POST','OPTIONS'].includes(request.method))return json({error:'not-found'},404);
  if(!productionWorkerEnabled(env))return json({error:'unavailable'},503);
  return api.fetch(request,env);
 }};
}
export default createProductionWorker();
