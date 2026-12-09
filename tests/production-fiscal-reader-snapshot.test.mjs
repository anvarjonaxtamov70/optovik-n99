import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {prepareReaderSnapshot} from '../backend/production-fiscal-reader-snapshot.mjs';
import {openFiscalSnapshot} from '../backend/production-fiscal-backup.mjs';
const batchId='a'.repeat(32),prefix='projects/optovikn99/databases/(default)/documents';
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:'b'.repeat(32),sourceSha256:'c'.repeat(64)};
const path='n99Categories/test/products/item';
const doc=(name,value)=>({name:prefix+'/'+name,fields:{payload:{stringValue:JSON.stringify(value)}}});
function fake({dataset=marker,audit=null,rollback=null,products=[{revision:0,archived:false}],deny=false,history=false}={}){
 const calls=[];
 const fetcher=async(url,init)=>{
  assert.ok(url.startsWith('https://firestore.googleapis.com/v1/'+prefix+':'));
  assert.equal(init.redirect,'error');assert.equal(init.method,'POST');
  const method=url.split(':').pop(),body=JSON.parse(init.body);
  calls.push(method);
  assert.notEqual(method,'commit');
  if(method==='beginTransaction'){
   assert.deepEqual(body.options,{readOnly:{}});
   return deny?Response.json({}, {status:403}):Response.json({transaction:'synthetic'});
  }
  if(method==='batchGet'){
   const values={'n99Settings/dataset':dataset,['n99FiscalImports/'+batchId]:audit,['n99FiscalRollbacks/'+batchId]:rollback};
   return Response.json(body.documents.map(name=>{
    const rel=name.slice(prefix.length+1),v=values[rel];
    assert.ok(Object.hasOwn(values,rel));return v===null?{missing:name}:{found:doc(rel,v)};
   }));
  }
  if(method==='runQuery'){
   if(body.structuredQuery.from[0].collectionId==='n99PaymeTransactions'){
    assert.deepEqual(body.structuredQuery,{from:[{collectionId:'n99PaymeTransactions'}],select:{fields:[{fieldPath:'__name__'}]},limit:1});
    assert.equal(body.transaction,'synthetic');
    return Response.json(history?[{document:{name:prefix+'/n99PaymeTransactions/old-record'}}]:[]);
   }
   assert.equal(body.structuredQuery.from[0].collectionId,'products');
   return Response.json(products.map((v,i)=>({document:doc(i?path+i:path,v)})));
  }
  assert.equal(method,'rollback');return Response.json({});
 };
 return {calls,fetcher};
}
const args=(f,extra={})=>({token:'synthetic-reader',key:randomBytes(32),batchId,operation:'apply',expectedProducts:1,clock:()=>1000,deadline:46000,fetcher:f.fetcher,...extra});
test('reader snapshot captures exact fixed project in one read-only transaction and authenticates output',async()=>{
 const f=fake(),a=args(f),r=await prepareReaderSnapshot(a);
 assert.deepEqual(f.calls,['beginTransaction','runQuery','batchGet','batchGet','batchGet','runQuery','rollback']);
 assert.equal(openFiscalSnapshot(r.envelope,a.key,r.report.sha256).products[0].path,path);
 assert.equal(r.report.productionWrites,0);assert.equal(r.report.productionAuthorized,false);
 assert.equal(r.report.externalVerificationRequired,true);
 assert.doesNotMatch(JSON.stringify(r.report),/synthetic-reader|n99Categories/);
});
test('invalid scope, count or deadline refuses before any request',async()=>{
 for(const extra of [{operation:'execute'},{batchId:'bad'},{expectedProducts:21},{deadline:46001}]){
  const f=fake();await assert.rejects(prepareReaderSnapshot(args(f,extra)));assert.deepEqual(f.calls,[]);
 }
});
test('wrong dataset, count mismatch and existing audit block apply',async()=>{
 for(const [fixture,extra] of [[{dataset:{kind:'synthetic-only'}},{}],[{}, {expectedProducts:2}],[{audit:{batchId}},{}],[{rollback:{batchId}},{}]]){
  const f=fake(fixture);await assert.rejects(prepareReaderSnapshot(args(f,extra)));assert.ok(!f.calls.includes('commit'));
 }
});
test('any Payme ledger history blocks the reader snapshot even when the activation marker is absent',async()=>{
 const f=fake({history:true});
 await assert.rejects(prepareReaderSnapshot(args(f)),/production-fiscal-payme-history/);
 assert.deepEqual(f.calls,['beginTransaction','runQuery','rollback']);
});
test('rollback requires matching audit and no previous rollback',async()=>{
 const f=fake({audit:{batchId}});
 const r=await prepareReaderSnapshot(args(f,{operation:'rollback'}));assert.equal(r.report.operation,'rollback');
 for(const audit of [null,{batchId:'d'.repeat(32)}]){const bad=fake({audit});await assert.rejects(prepareReaderSnapshot(args(bad,{operation:'rollback'})));}
});
test('reader denial fails without write or fallback',async()=>{
 const f=fake({deny:true});await assert.rejects(prepareReaderSnapshot(args(f)));assert.deepEqual(f.calls,['beginTransaction']);
});
