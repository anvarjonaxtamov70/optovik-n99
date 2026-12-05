import test from 'node:test';
import assert from 'node:assert/strict';
import {productionFirestoreBusinessRunner} from '../backend/firestore-rest.mjs';
const release='a'.repeat(32),source='b'.repeat(64);
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_FIRESTORE_CANDIDATE:'disabled',N99_PRODUCTION_AUTH:'enabled',N99_PRODUCTION_WRITES:'enabled',N99_PAYME_MODE:'disabled',N99_PRODUCTION_CUTOVER_ID:release,N99_PRODUCTION_SOURCE_SHA256:source};
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:release,sourceSha256:source,documents:15};
const prefix='projects/optovikn99/databases/(default)/documents',base='https://firestore.googleapis.com/v1/'+prefix;
function mock({state=marker,ambiguous=false,abort=false}={}){
 const calls=[];let commits=0,begins=0;
 const fetcher=async(url,options)=>{
  assert.ok(url.startsWith(base+':'));assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer synthetic');
  const op=url.slice(base.length+1),body=JSON.parse(options.body);
  calls.push({op,body});
  if(op==='beginTransaction')return Response.json({transaction:'tx'+(++begins)});
  if(op==='batchGet'){
   assert.equal(body.transaction,'tx'+begins);
   return Response.json(body.documents.map(name=>{
    const value=name===prefix+'/n99Settings/dataset'?state:null;
    return value===null?{missing:name}:{found:{name,fields:{payload:{stringValue:JSON.stringify(value)}}}};
   }));
  }
  if(op==='commit'){
   commits++;
   assert.equal(body.transaction,'tx'+begins);
   if(ambiguous)throw Error('lost response');
   if(abort&&commits===1)return Response.json({error:{status:'ABORTED'}},{status:409});
   return Response.json({});
  }
  assert.equal(op,'rollback');return Response.json({});
 };
 return {calls,fetcher};
}
const runner=(m,e=env)=>productionFirestoreBusinessRunner({env:e,token:'synthetic',deadline:Date.now()+12000,fetcher:m.fetcher});
test('production business gate defaults off and rejects staging and Payme modes',()=>{
 const m=mock();
 for(const e of [{},{...env,FIREBASE_PROJECT_ID:'optovik-n99-staging'},{...env,N99_PRODUCTION_WRITES:'disabled'},{...env,N99_PAYME_MODE:'sandbox'},{...env,N99_PAYME_MODE:'production'},{...env,N99_PRODUCTION_CUTOVER_ID:'invalid'}])assert.throws(()=>runner(m,e),/production-writes-disabled/);
 assert.equal(m.calls.length,0);
});
test('missing, imported, frozen or mismatched cutover markers block operation before writes',async()=>{
 for(const state of [null,{...marker,state:'imported-not-active'},{...marker,state:'verified'},{...marker,legacyWritesFrozen:false},{...marker,cutoverId:'c'.repeat(32)},{...marker,sourceSha256:'c'.repeat(64)},{...marker,authority:'rtdb'}]){
  const m=mock({state});let invoked=false;
  await assert.rejects(runner(m)(tx=>{invoked=true;tx.set('n99Customers/user',{});}),/production-cutover-required/);
  assert.equal(invoked,false);assert.ok(!m.calls.some(c=>c.op==='commit'));
 }
});
test('active marker and business documents share a transaction; cash order commits',async()=>{
 const m=mock();
 const result=await runner(m)((tx,initial)=>{
  assert.deepEqual(initial,[null]);
  tx.set('n99Orders/abcdefghijklmnopqrst',{order:{tolov:'naqd'},index:{uid:'user',holat:'yangi',createdAt:1,raqam:123456}});
  return 'ok';
 },['n99Orders/abcdefghijklmnopqrst']);
 assert.equal(result,'ok');
 assert.deepEqual(m.calls.map(c=>c.op),['beginTransaction','batchGet','commit']);
 assert.deepEqual(m.calls[1].body.documents,[prefix+'/n99Settings/dataset',prefix+'/n99Orders/abcdefghijklmnopqrst']);
 assert.equal(m.calls[2].body.writes.length,1);
});
test('activation, roles, payment ledger and noncash order writes are forbidden',async()=>{
 for(const [path,value] of [['n99Settings/dataset',marker],['n99Admins/user',true],['n99PaymeTransactions/example',{}],['n99Orders/abcdefghijklmnopqrst',{order:{tolov:'payme'}}]]){
  const m=mock();
  await assert.rejects(runner(m)(tx=>tx.set(path,value)));
  assert.ok(!m.calls.some(c=>c.op==='commit'));
 }
});
test('read-only request cannot write; statement mode cannot be enabled',async()=>{
 const m=mock(),run=runner(m);
 await assert.rejects(run(tx=>tx.set('n99Customers/user',{}),[],{readOnly:true}),/read-only-transaction/);
 assert.throws(()=>run(()=>null,[],{paymeStatement:true}),/invalid-production-operation/);
 assert.ok(!m.calls.some(c=>c.op==='commit'));
});
test('ambiguous production commit is never replayed; explicit ABORTED rechecks marker',async()=>{
 const a=mock({ambiguous:true});
 await assert.rejects(runner(a)(tx=>tx.set('n99Customers/user',{})),/firestore-network/);
 assert.equal(a.calls.filter(c=>c.op==='commit').length,1);
 const b=mock({abort:true});
 await runner(b)(tx=>tx.set('n99Customers/user',{}));
 assert.equal(b.calls.filter(c=>c.op==='commit').length,2);
 assert.equal(b.calls.filter(c=>c.op==='batchGet').length,2);
});

test('media quota capability requires its own flag and can never write ordinary business or activation documents',async()=>{
 const enabled={...env,N99_PRODUCTION_MEDIA:'enabled'};
 for(const [e,options,path] of [[env,{mediaUpload:true},'n99MediaQuota/global'],[enabled,{},'n99MediaQuota/global'],[enabled,{mediaUpload:true},'n99Settings/dataset'],[enabled,{mediaUpload:true},'n99Customers/user']]){
  const m=mock();await assert.rejects(runner(m,e)(tx=>tx.set(path,{attempts:[1]}),[],options));assert.ok(!m.calls.some(c=>c.op==='commit'));
 }
 const m=mock();await runner(m,enabled)(tx=>tx.set('n99MediaQuota/global',{attempts:[1]}),[],{mediaUpload:true});assert.equal(m.calls.filter(c=>c.op==='commit').length,1);
});
