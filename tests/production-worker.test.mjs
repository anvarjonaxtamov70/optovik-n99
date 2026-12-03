import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createProductionWorker,productionWriterToken,productionWorkerEnabled} from '../backend/production-worker.mjs';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'synthetic',alg:'RS256',use:'sig'};
const clock=()=>1800000000000,now=clock()/1000;
const source='b'.repeat(64),release='a'.repeat(32),uid='synthetic-user';
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_FIRESTORE_CANDIDATE:'disabled',N99_PRODUCTION_AUTH:'enabled',N99_PRODUCTION_HTTP:'enabled',N99_PRODUCTION_WRITES:'enabled',N99_PAYME_MODE:'disabled',N99_SMS_ENABLED:'disabled',N99_STUDIO_ENABLED:'disabled',N99_PRODUCTION_CUTOVER_ID:release,N99_PRODUCTION_SOURCE_SHA256:source,N99_PRODUCTION_FIREBASE_API_KEY:'synthetic-not-a-real-api-key',N99_PRODUCTION_WRITER_SERVICE_ACCOUNT:JSON.stringify({type:'service_account',project_id:'optovikn99',client_email:'n99-production-writer@optovikn99.iam.gserviceaccount.com',private_key_id:'synthetic',private_key:privateKey.export({format:'pem',type:'pkcs8'})})};
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:release,sourceSha256:source,documents:15};
const b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const input=b64({alg:'RS256',kid:jwk.kid})+'.'+b64({aud:'optovikn99',iss:'https://securetoken.google.com/optovikn99',sub:uid,iat:now-10,exp:now+3600,auth_time:now-100,firebase:{sign_in_provider:'password'}});
const token=input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
const req=(path,body={},auth=token)=>new Request('https://example.test'+path,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
const prefix='projects/optovikn99/databases/(default)/documents';
function mock({active=true,admin=false}={}){
 const calls=[],writes=[];
 const fetcher=async(url,o)=>{
  calls.push(url);assert.equal(o.redirect,'error');
  if(url.includes('/jwk/'))return Response.json({keys:[jwk]});
  if(url.includes('/accounts:lookup'))return Response.json({users:[{localId:uid,validSince:String(now-1000)}]});
  if(url==='https://oauth2.googleapis.com/token'){
   const assertion=o.body.get('assertion');
   const claims=JSON.parse(Buffer.from(assertion.split('.')[1],'base64url').toString());
   assert.equal(claims.iss,'n99-production-writer@optovikn99.iam.gserviceaccount.com');
   return Response.json({access_token:'synthetic-access',expires_in:3600});
  }
  assert.ok(url.startsWith('https://firestore.googleapis.com/v1/'+prefix+':'));
  assert.equal(o.headers.Authorization,'Bearer synthetic-access');
  const b=JSON.parse(o.body);
  if(url.endsWith(':beginTransaction'))return Response.json({transaction:'tx'});
  if(url.endsWith(':batchGet'))return Response.json(b.documents.map(name=>{
   const v=name===prefix+'/n99Settings/dataset'?{...marker,state:active?'active':'imported-not-active'}:name===prefix+'/n99Admins/'+uid?admin:null;
   return v===null?{missing:name}:{found:{name,fields:{payload:{stringValue:JSON.stringify(v)}}}};
  }));
  if(url.endsWith(':commit')){writes.push(...b.writes);return Response.json({});}
  assert.ok(url.endsWith(':rollback'));return Response.json({});
 };
 return {calls,writes,worker:createProductionWorker({fetcher,clock}),fetcher};
}
test('default disabled, and unsupported payment and provider routes never touch network',async()=>{
 const m=mock();
 assert.equal(productionWorkerEnabled({}),false);
 assert.equal((await m.worker.fetch(req('/v1/account/role'),{})).status,503);
 for(const path of ['/v1/payme/checkout','/v1/payme/status','/payme','/v1/studio','/v1/sms','/telegram']){
  assert.equal((await m.worker.fetch(req(path),env)).status,404);
 }
 assert.equal(m.calls.length,0);
});
test('bad identity and staging credential never reach Firestore',async()=>{
 const m=mock();
 assert.equal((await m.worker.fetch(req('/v1/account/role',{},'invalid'),env)).status,401);
 await assert.rejects(productionWriterToken({...env,N99_PRODUCTION_WRITER_SERVICE_ACCOUNT:JSON.stringify({project_id:'optovik-n99-staging'})},clock()+10000,{clock,fetcher:m.fetcher}));
 assert.equal(m.calls.length,0);
});
test('verified identity plus active marker returns production role and no writes',async()=>{
 const m=mock({admin:true}),r=await m.worker.fetch(req('/v1/account/role'),env);
 assert.equal(r.status,200);assert.equal(r.headers.get('X-N99-Backend'),'firestore-production');
 assert.deepEqual(await r.json(),{admin:true});assert.equal(m.writes.length,0);
});
test('inactive migration marker refuses production business API',async()=>{
 const m=mock({active:false}),r=await m.worker.fetch(req('/v1/account/role'),env);
 assert.equal(r.status,503);assert.equal(m.writes.length,0);
});
test('profile update uses authenticated UID and production transaction',async()=>{
 const m=mock(),r=await m.worker.fetch(req('/v1/profile/save',{name:'Synthetic',phone:'+998901234567',address:'',apartment:'',landmark:''}),env);
 assert.equal(r.status,200);assert.equal(m.writes.length,1);
 assert.equal(m.writes[0].update.name,prefix+'/n99Customers/'+uid);
 assert.equal(JSON.parse(m.writes[0].update.fields.payload.stringValue).profile.name,'Synthetic');
});
test('nonadmin cannot modify settings and no commit occurs',async()=>{
 const m=mock(),r=await m.worker.fetch(req('/v1/admin/shop',{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0}),env);
 assert.equal(r.status,403);assert.equal(m.writes.length,0);
});
