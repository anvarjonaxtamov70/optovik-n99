import test from 'node:test';
import assert from 'node:assert/strict';
import {buildProductionImport,runProductionImport} from '../scripts/production-firestore-import.mjs';
const root=()=>({tovarlar:{test:{item:{nomi:'Synthetic',narxi:100,qoldiq:2}}},settings:{shop:{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0},private:{secret:'synthetic'}},backup_tovarlar_namuna:{test:true}});
const bytes=()=>Buffer.from(JSON.stringify(root()));
const base='https://firestore.googleapis.com/v1/projects/optovikn99/databases/(default)/documents';
const opts=(b)=>({mode:'apply',approvedSha256:buildProductionImport(b).sha256,confirmation:'IMPORT_OPTOVIKN99_FROZEN_SOURCE',token:'synthetic-token',emulatorHost:''});
function mock({nonempty=false,ambiguous=false,corrupt=false,duplicate=false}={}){
 const calls=[];let saved=[];
 const fetcher=async(url,options)=>{
  calls.push(url);
  assert.ok(url.startsWith(base+':'));
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer synthetic-token');
  const body=JSON.parse(options.body);
  if(url.endsWith(':listCollectionIds'))return Response.json(nonempty||saved.length?{collectionIds:['n99Settings']}:{});
  if(url.endsWith(':commit')){
   assert.ok(body.writes.every(w=>w.currentDocument.exists===false));
   assert.equal(body.writes.length,3);
   saved=body.writes.map(w=>w.update);
   assert.ok(saved.every(d=>d.name.startsWith('projects/optovikn99/databases/(default)/documents/')));
   assert.ok(!JSON.stringify(saved).includes('secret'));
   const marker=saved.find(d=>d.name.endsWith('/dataset'));
   assert.equal(JSON.parse(marker.fields.payload.stringValue).state,'imported-not-active');
   if(ambiguous)throw Error('simulated lost commit response');
   return Response.json({writeResults:saved.map(()=>({}))});
  }
  assert.ok(url.endsWith(':batchGet'));
  assert.deepEqual(body.documents,saved.map(d=>d.name));
  const rows=structuredClone(saved).map(found=>({found}));
  if(corrupt)rows[0].found.fields.payload.stringValue='wrong';
  if(duplicate)rows[1]=rows[0];
  return Response.json(rows);
 };
 return {calls,fetcher};
}
test('offline review reports counts and inactive marker with no network',async()=>{
 const b=bytes(),m=mock();
 const r=await runProductionImport(b,{fetcher:m.fetcher});
 assert.equal(r.documents,2);assert.equal(r.markerDocuments,1);assert.equal(r.totalWrites,3);assert.equal(r.productionWrites,0);assert.equal(r.activation,false);assert.equal(m.calls.length,0);
});
test('unknown roots or omitted shop fields are blocked before writes',async()=>{
 const m=mock(),a=root(),b=root();
 a.unknown={x:1};b.settings.shop.newField='unreviewed';
 for(const r of [a,b])await assert.rejects(runProductionImport(Buffer.from(JSON.stringify(r)),{fetcher:m.fetcher}));
 assert.equal(m.calls.length,0);
});
test('wrong hash, confirmation, emulator or token prevents all remote requests',async()=>{
 const b=bytes(),m=mock(),o=opts(b);
 for(const bad of [{approvedSha256:'wrong'},{confirmation:'wrong'},{token:''},{emulatorHost:'127.0.0.1:8080'},{mode:'bad'}]){
  await assert.rejects(runProductionImport(b,{...o,...bad,fetcher:m.fetcher}));
 }
 assert.equal(m.calls.length,0);
});
test('nonempty target stops import; no commit',async()=>{
 const b=bytes(),m=mock({nonempty:true});
 await assert.rejects(runProductionImport(b,{...opts(b),fetcher:m.fetcher}),/target-not-empty/);
 assert.deepEqual(m.calls,[base+':listCollectionIds']);
});
test('one atomic create-only commit, exact verification and replay protection',async()=>{
 const b=bytes(),m=mock(),o={...opts(b),fetcher:m.fetcher};
 const r=await runProductionImport(b,o);
 assert.equal(r.verified,3);assert.equal(r.productionWrites,3);assert.equal(r.activation,false);
 assert.deepEqual(m.calls,[base+':listCollectionIds',base+':commit',base+':batchGet']);
 await assert.rejects(runProductionImport(b,o),/target-not-empty/);
 const v=await runProductionImport(b,{...o,mode:'verify'});
 assert.equal(v.verified,3);assert.equal(v.productionWrites,0);
 assert.equal(m.calls.filter(x=>x.endsWith(':commit')).length,1);
});
test('ambiguous commit is not retried; only verification can reconcile',async()=>{
 const b=bytes(),m=mock({ambiguous:true}),o={...opts(b),fetcher:m.fetcher};
 await assert.rejects(runProductionImport(b,o),/commit-outcome-uncertain-run-verify-only/);
 assert.equal(m.calls.filter(x=>x.endsWith(':commit')).length,1);
 assert.equal((await runProductionImport(b,{...o,mode:'verify'})).verified,3);
});
test('mismatched or duplicate readback cannot report successful import',async()=>{
 const b=bytes();
 for(const bad of [{corrupt:true},{duplicate:true}]){
  const m=mock(bad);
  await assert.rejects(runProductionImport(b,{...opts(b),fetcher:m.fetcher}),/commit-outcome-uncertain-run-verify-only/);
  assert.equal(m.calls.filter(x=>x.endsWith(':commit')).length,1);
 }
});
