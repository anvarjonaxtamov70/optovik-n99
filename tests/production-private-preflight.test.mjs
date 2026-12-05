import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createProductionWorker,productionWriterToken} from '../backend/production-worker.mjs';
const now=1800000000000,clock=()=>now;
const token=(now+600000)+'.'+'a'.repeat(64);
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_PRODUCTION_PREFLIGHT_TOKEN:token,N99_PRODUCTION_WRITER_SERVICE_ACCOUNT:JSON.stringify({type:'service_account',project_id:'optovikn99',client_email:'n99-production-writer@optovikn99.iam.gserviceaccount.com',private_key_id:'synthetic',private_key:privateKey.export({format:'pem',type:'pkcs8'})})};
const flags=['N99_FIRESTORE_CANDIDATE','N99_PRODUCTION_AUTH','N99_PRODUCTION_HTTP','N99_PRODUCTION_WRITES','N99_PAYME_MODE','N99_SMS_ENABLED','N99_STUDIO_ENABLED','N99_PRODUCTION_PAYME','N99_PAYME_FISCAL','N99_PAYME_RECEIPTS','N99_PRODUCTION_PAYME_EXPIRY','N99_PRODUCTION_MEDIA'];
for(const k of flags)env[k]='disabled';
const req=(secret=token,url='https://internal.test/internal/preflight',method='GET')=>new Request(url,{method,headers:{Authorization:'Bearer '+secret}});
const base='https://firestore.googleapis.com/v1/projects/optovikn99/databases/(default)/documents';
function mock({imported=false,ledger=false,rollbackFailure=false,failAt,completion=false}={}){
 const calls=[];
 const fetcher=async(url,o)=>{
  assert.equal(o.redirect,'error');
  if(url==='https://oauth2.googleapis.com/token'){calls.push('auth');return failAt==='oauth'?Response.json({private:'never disclose'},{status:403}):Response.json({access_token:'synthetic',expires_in:3600});}
  assert.ok(url.startsWith(base+':'));assert.equal(o.headers.Authorization,'Bearer synthetic');
  const method=url.slice(base.length+1),body=JSON.parse(o.body);calls.push(method);
  if(method===failAt)return Response.json({private:'never disclose'},{status:403});
  if(method==='beginTransaction'){assert.deepEqual(body,{options:{readOnly:{}}});return Response.json({transaction:'tx'});}
  assert.equal(body.transaction,'tx');
  if(method==='batchGet'){assert.deepEqual(body.documents,[base.split('/v1/')[1]+'/n99Settings/dataset']);return Response.json(imported?[{found:{name:body.documents[0]}}]:[{missing:body.documents[0]}]);}
  if(method==='runQuery'){assert.deepEqual(body.structuredQuery,{from:[{collectionId:'n99PaymeTransactions'}],limit:1});return Response.json(ledger?[{document:{name:'private'}}]:[{readTime:'2026-12-03T00:00:00Z'},...(completion?[{done:true}]:[])]);}
  assert.equal(method,'rollback');return Response.json({}, {status:rollbackFailure?503:200});
 };
 return {calls,fetcher,worker:createProductionWorker({fetcher,clock})};
}
test('private preflight is off without secret and rejects expired, incorrect, HTTP or write-enabled requests before network',async()=>{
 const m=mock();
 for(const e of [{...env,N99_PRODUCTION_PREFLIGHT_TOKEN:undefined},{...env,N99_PRODUCTION_PREFLIGHT_TOKEN:now+'.'+'a'.repeat(64)},{...env,N99_PRODUCTION_PREFLIGHT_TOKEN:(now+1800001)+'.'+'a'.repeat(64)},{...env,FIREBASE_PROJECT_ID:'staging'},...flags.map(k=>({...env,[k]:'enabled'})),...flags.map(k=>({...env,[k]:undefined}))])assert.equal((await m.worker.fetch(req(),e)).status,404);
 for(const r of [req('wrong'),req(token,'http://internal.test/internal/preflight'),req(token,undefined,'POST')])assert.equal((await m.worker.fetch(r,env)).status,404);
 assert.equal(m.calls.length,0);
 await assert.rejects(productionWriterToken(env,now+10000,{fetcher:m.fetcher,clock}));
 assert.equal(m.calls.length,0);
});
test('private preflight uses only fixed read-only calls and returns aggregate health',async()=>{
 const m=mock();const r=await m.worker.fetch(req(),env);
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{auth:'PASS',transaction:'PASS',read:'PASS',query:'PASS',rollback:'PASS',dataset:'NOT IMPORTED',writes:0});
 assert.deepEqual(m.calls,['auth','beginTransaction','batchGet','runQuery','rollback']);
});
test('private preflight refuses imported marker or existing ledger, and always rolls back',async()=>{
 for(const opts of [{imported:true},{ledger:true},{rollbackFailure:true}]){
  const m=mock(opts);const r=await m.worker.fetch(req(),env);
  assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'preflight-failed',phase:opts.imported?'batchGet-response':opts.ledger?'runQuery-response':'rollback',...(opts.rollbackFailure?{httpStatus:503}:{})});
  assert.equal(m.calls.at(-1),'rollback');assert.ok(!m.calls.includes('commit'));
 }
});

test('preflight reports only safe phase and HTTP status and preserves failure across rollback',async()=>{
 for(const phase of ['oauth','beginTransaction','batchGet','runQuery']){
  const m=mock({failAt:phase,rollbackFailure:true});
  const r=await m.worker.fetch(req(),env);
  assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'preflight-failed',phase,httpStatus:403});
  assert.ok(!m.calls.includes('commit'));
  if(['batchGet','runQuery'].includes(phase))assert.equal(m.calls.at(-1),'rollback');
 }
 const m=mock();const r=await m.worker.fetch(req(),{...env,N99_PRODUCTION_WRITER_SERVICE_ACCOUNT:'bad'});
 assert.deepEqual(await r.json(),{error:'preflight-failed',phase:'key'});assert.equal(m.calls.length,0);
});
test('empty query may include a completion-only frame',async()=>{
 const m=mock({completion:true});assert.equal((await m.worker.fetch(req(),env)).status,200);
});
