// Internal production preflight only. No public route, no writes, no Payme.
import {productionFirestoreReadOnlyRunner} from './firestore-rest.mjs';
import {remainingBudget} from './staging-worker.mjs';
import {paths} from './firestore-orders.mjs';
const PROJECT='optovikn99';
const EMAIL='n99-production-reader@optovikn99.iam.gserviceaccount.com';
const scope='https://www.googleapis.com/auth/datastore';
const ok=v=>{if(!v)throw Object.assign(new Error('production-preflight-unavailable'),{status:503});};
export function productionReadOnlyEnabled(env){
 return env?.FIREBASE_PROJECT_ID===PROJECT&&env?.N99_DATASET==='production'&&
 env?.N99_PRODUCTION_READONLY==='enabled'&&env?.N99_FIRESTORE_CANDIDATE==='disabled'&&env?.N99_PAYME_MODE==='disabled';
}
function credentials(env){
 ok(productionReadOnlyEnabled(env));
 let a;
 try{a=JSON.parse(env.N99_PRODUCTION_READER_SERVICE_ACCOUNT);}catch{ok(false);}
 ok(a?.type==='service_account'&&a.project_id===PROJECT&&a.client_email===EMAIL&&
 typeof a.private_key_id==='string'&&a.private_key_id.length>0&&
 typeof a.private_key==='string'&&a.private_key.length<=8192);
 return a;
}
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const enc=v=>b64(new TextEncoder().encode(JSON.stringify(v)));
export async function productionReaderToken(env,deadline,{fetcher=fetch,clock=Date.now}={}){
 const a=credentials(env);
 const now=Math.floor(clock()/1000);
 const input=enc({alg:'RS256',typ:'JWT',kid:a.private_key_id})+'.'+enc({iss:EMAIL,scope,aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+300});
 try{
  const pem=a.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,'');
  const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(input));
  const res=await fetcher('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:input+'.'+b64(new Uint8Array(sig))}),signal:AbortSignal.timeout(remainingBudget(deadline,8000,clock()))});
  ok(res.ok);
  const t=await res.json();
  ok(typeof t.access_token==='string'&&t.access_token.length>0&&t.access_token.length<=16384&&Number.isSafeInteger(t.expires_in)&&t.expires_in>0&&t.expires_in<=86400);
  return t.access_token;
 }catch{ok(false);}
}
// Metadata-only result. Never expose customer fields, secrets or upstream bodies.
// This does not authorize cutover: even a verified marker is not release approval.
export async function productionReadOnlyPreflight(env,deadline,{fetcher=fetch,clock=Date.now}={}){
 const token=await productionReaderToken(env,deadline,{fetcher,clock});
 const run=productionFirestoreReadOnlyRunner({token,deadline,fetcher,clock});
 return run(async tx=>{
  const [marker,shop]=await tx.getAll([paths.dataset,paths.settings]);
  return {project:PROJECT,readOnly:true,shopPresent:shop!==null,
   verifiedMarker:marker?.kind==='production'&&marker.version===1&&marker.state==='verified',
   paymentEnabled:false};
 });
}
