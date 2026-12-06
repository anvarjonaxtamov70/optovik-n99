import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {productionAuthEnabled,productionIdentity} from '../backend/production-auth.mjs';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'synthetic-key',alg:'RS256',use:'sig'};
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_PRODUCTION_AUTH:'enabled',N99_FIRESTORE_CANDIDATE:'disabled',N99_PRODUCTION_FIREBASE_API_KEY:'synthetic-not-a-real-api-key'};
const clock=()=>1800000000000, now=clock()/1000;
const claim={aud:'optovikn99',iss:'https://securetoken.google.com/optovikn99',sub:'synthetic-user',iat:now-10,exp:now+3600,auth_time:now-100,firebase:{sign_in_provider:'password'}};
const b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
function token(overrides={},headers={},bad=false){
 const input=b64({alg:'RS256',kid:jwk.kid,...headers})+'.'+b64({...claim,...overrides});
 const signature=sign('RSA-SHA256',Buffer.from(input),privateKey);
 if(bad)signature[0]^=1;
 return input+'.'+signature.toString('base64url');
}
const req=t=>new Request('https://example.test',{headers:{Authorization:'Bearer '+t}});
const run=(t,m,e=env)=>productionIdentity(req(t),e,clock()+24000,{fetcher:m.fetcher,clock});
function mock({user={localId:claim.sub,validSince:String(now-1000)},status=200,keys=[jwk]}={}){
 const calls=[];
 const fetcher=async(url,options)=>{
  calls.push(url);assert.equal(options.redirect,'error');
  if(url==='https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')return Response.json({keys});
  assert.equal(url,'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key='+env.N99_PRODUCTION_FIREBASE_API_KEY);
  assert.equal(options.method,'POST');assert.equal(typeof JSON.parse(options.body).idToken,'string');
  return Response.json({users:[user]},{status});
 };
 return {calls,fetcher};
}
test('production identity verifies signature and current account and returns only UID',async()=>{
 const m=mock();assert.equal(await run(token(),m),claim.sub);assert.equal(m.calls.length,2);
});
test('production auth disabled or wrong environment rejects without network',async()=>{
 for(const e of [{}, {...env,N99_PRODUCTION_AUTH:'disabled'}, {...env,FIREBASE_PROJECT_ID:'optovik-n99-staging'}, {...env,N99_DATASET:'synthetic-only'}, {...env,N99_FIRESTORE_CANDIDATE:'enabled'}]){
  const m=mock();assert.equal(productionAuthEnabled(e),false);
  await assert.rejects(run(token(),m,e),{status:503});assert.equal(m.calls.length,0);
 }
});
test('wrong audience, issuer, time, tenant, UID and algorithm reject before network',async()=>{
 for(const t of [token({aud:'optovik-n99-staging'}),token({iss:'https://example.test'}),token({exp:now}),token({iat:now+1}),token({auth_time:now+1}),token({firebase:{tenant:'foreign'}}),token({sub:'__proto__'}),token({}, {alg:'none'}),'invalid']){
  const m=mock();await assert.rejects(run(t,m),{status:401});assert.equal(m.calls.length,0);
 }
});
test('tampered signature or unknown key cannot reach account lookup',async()=>{
 for(const t of [token({}, {},true),token({}, {kid:'unknown'})]){
  const m=mock();await assert.rejects(run(t,m),{status:401});assert.equal(m.calls.length,1);
 }
});
test('disabled, revoked, missing boundary or mismatched accounts reject',async()=>{
 for(const user of [{localId:claim.sub,disabled:true,validSince:'0'},{localId:claim.sub,validSince:String(now-99)},{localId:claim.sub},{localId:'other',validSince:'0'}]){
  const m=mock({user});await assert.rejects(run(token(),m),{status:401});assert.equal(m.calls.length,2);
 }
});
test('provider errors fail closed and do not leak account or token details',async()=>{
 for(const status of [400,503]){
  const m=mock({status});await assert.rejects(run(token(),m),{status:status===400?401:503});
 }
});

test('fresh anonymous accounts with absent revocation boundary are accepted only after verified live lookup',async()=>{
 const anonymous={firebase:{sign_in_provider:'anonymous'}};
 const m=mock({user:{localId:claim.sub}});
 assert.equal(await run(token(anonymous),m),claim.sub);assert.equal(m.calls.length,2);
 for(const user of [{localId:claim.sub,disabled:true},{localId:'other'},{localId:claim.sub,tenantId:'foreign'},{localId:claim.sub,validSince:String(now-99)},{localId:claim.sub,validSince:null},{localId:claim.sub,validSince:''},{localId:claim.sub,validSince:0},{localId:claim.sub,validSince:'bad'}])await assert.rejects(run(token(anonymous),mock({user})),{status:401});
 assert.equal(await run(token(anonymous),mock({user:{localId:claim.sub,validSince:String(now-100)}})),claim.sub);
 await assert.rejects(run(token(anonymous),mock({user:{localId:claim.sub},status:400})),{status:401});
 await assert.rejects(run(token(anonymous,{},true),mock({user:{localId:claim.sub}})),{status:401});
 await assert.rejects(run(token(),mock({user:{localId:claim.sub}})),{status:401});
});
