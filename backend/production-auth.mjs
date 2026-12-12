// Production-only Firebase client identity. No public route or database writes.
import {boundedJson,remainingBudget} from './staging-worker.mjs';
import {paths} from './firestore-orders.mjs';
const PROJECT='optovikn99';
const JWKS='https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const LOOKUP='https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=';
const fail=(status)=>{throw Object.assign(new Error(status===401?'unauthenticated':'production-auth-unavailable'),{status});};
const check=(v,status=401)=>{if(!v)fail(status);};
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const seconds=v=>Number.isSafeInteger(v)&&v>=0;
function decode(part){
 check(typeof part==='string'&&/^[A-Za-z0-9_-]+$/.test(part));
 const b=Uint8Array.from(atob(part.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
 check(btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')===part);
 return b;
}
function jsonPart(part){return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decode(part)));}
export function productionAuthEnabled(env){
 return env?.FIREBASE_PROJECT_ID===PROJECT&&env?.N99_DATASET==='production'&&
 env?.N99_PRODUCTION_AUTH==='enabled'&&env?.N99_FIRESTORE_CANDIDATE==='disabled';
}
export async function productionIdentity(request,env,deadline,{fetcher=fetch,clock=Date.now}={}){
 check(productionAuthEnabled(env),503);
 check(typeof env.N99_PRODUCTION_FIREBASE_API_KEY==='string'&&/^[A-Za-z0-9_-]{21,128}$/.test(env.N99_PRODUCTION_FIREBASE_API_KEY),503);
 const token=request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{1,8192})$/)?.[1];
 check(token);
 let header,claims,signature,parts;
 try{
  parts=token.split('.');check(parts.length===3);
  header=jsonPart(parts[0]);claims=jsonPart(parts[1]);signature=decode(parts[2]);
 }catch{fail(401);}
 const now=()=>Math.floor(clock()/1000);
 const validTime=()=>seconds(claims.exp)&&seconds(claims.iat)&&seconds(claims.auth_time)&&claims.exp>now()&&claims.iat<=now()&&claims.auth_time<=claims.iat&&claims.exp>claims.iat;
 check(record(header)&&header.alg==='RS256'&&typeof header.kid==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(header.kid)&&!Object.hasOwn(header,'crit'));
 check(record(claims)&&claims.aud===PROJECT&&claims.iss==='https://securetoken.google.com/'+PROJECT&&validTime()&&typeof claims.sub==='string'&&claims.sub.length>0&&claims.sub.length<=100);
 check(record(claims.firebase)&&!Object.hasOwn(claims.firebase,'tenant'));
 try{paths.admin(claims.sub);}catch{fail(401);}
 let keys;
 try{
  const r=await fetcher(JWKS,{redirect:'error',signal:AbortSignal.timeout(remainingBudget(deadline,8000,clock()))});
  check(r.ok,503);keys=await boundedJson(r,65536);
 }catch{fail(503);}
 check(Array.isArray(keys?.keys)&&keys.keys.length>0&&keys.keys.length<=32,503);
 const found=keys.keys.filter(k=>k?.kid===header.kid);
 check(found.length===1);
 const jwk=found[0];
 check(jwk.kty==='RSA'&&jwk.alg==='RS256'&&jwk.use==='sig'&&typeof jwk.n==='string'&&jwk.n.length>=342&&jwk.n.length<=1024&&typeof jwk.e==='string'&&jwk.e.length<=16,503);
 let verified;
 try{
  const key=await crypto.subtle.importKey('jwk',{kty:'RSA',n:jwk.n,e:jwk.e,alg:'RS256',ext:true},{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  verified=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,signature,new TextEncoder().encode(parts[0]+'.'+parts[1]));
 }catch{fail(401);}
 check(verified&&validTime());
 // Recheck the current account on every request; never cache disabled/revoked status.
 let account;
 try{
  const r=await fetcher(LOOKUP+encodeURIComponent(env.N99_PRODUCTION_FIREBASE_API_KEY),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token}),signal:AbortSignal.timeout(remainingBudget(deadline,8000,clock()))});
  if([400,401,403].includes(r.status))fail(401);
  check(r.ok,503);
  account=await boundedJson(r,131072);
 }catch(e){fail(e?.status===401?401:503);}
 check(Array.isArray(account?.users)&&account.users.length===1);
 const user=account.users[0];
 check(record(user)&&user.localId===claims.sub&&(user.disabled===undefined||user.disabled===false)&&!Object.hasOwn(user,'tenantId'));
 // Firebase Admin SDK permits an absent revocation boundary. Limit compatibility to
 // signed anonymous identities; a present boundary must still be well formed and enforced.
 // The live lookup must succeed and match the non-disabled account above on every request.
 if(!Object.hasOwn(user,'validSince'))check(claims.firebase.sign_in_provider==='anonymous');
 else check(typeof user.validSince==='string'&&/^\d{1,16}$/.test(user.validSince)&&seconds(Number(user.validSince))&&claims.auth_time>=Number(user.validSince));
 check(validTime());
 return claims.sub;
}
