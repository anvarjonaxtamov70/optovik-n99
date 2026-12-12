import test from 'node:test';
import assert from 'node:assert/strict';
import {rehearseRtdb} from '../scripts/rtdb-firestore-rehearse.mjs';
const snapshot=()=>({tovarlar:{test:{item:{nomi:'Synthetic',narxi:100,qoldiq:2}}},settings:{shop:{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0},private:{secret:'synthetic'}},backup_tovarlar_namuna:{test:true}});
const namespace='demo-n99-restore-0123456789ab',host='127.0.0.1:8080';
function mock({corrupt=false}={}){
 const calls=[];let saved=[];
 const fetcher=async(url,options)=>{
  calls.push(url);
  assert.ok(url.startsWith('http://127.0.0.1:8080/v1/projects/'+namespace+'/databases/(default)/documents:'));
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer owner');
  const body=JSON.parse(options.body);
  if(url.endsWith(':commit')){
   assert.ok(body.writes.every(w=>w.currentDocument.exists===false));
   saved=body.writes.map(w=>w.update);
   assert.ok(saved.every(d=>!d.name.endsWith('/dataset')));
   assert.ok(!JSON.stringify(saved).includes('secret'));
   return Response.json({writeResults:saved.map(()=>({}))});
  }
  assert.deepEqual(body.documents,saved.map(d=>d.name));
  const rows=saved.map(found=>({found}));
  if(corrupt)rows[0].found.fields.payload.stringValue='wrong';
  return Response.json(rows);
 };
 return {calls,fetcher};
}
test('RTDB rehearsal creates only planned docs and verifies all fields',async()=>{
 const m=mock();
 const result=await rehearseRtdb(snapshot(),{host,namespace,fetcher:m.fetcher});
 assert.equal(result.verified,2);assert.equal(result.restored,2);
 assert.equal(result.productionWrites,0);assert.equal(m.calls.length,2);
 assert.deepEqual(result.excludedSettings,['private']);
});
test('RTDB rehearsal rejects nonlocal hosts, production namespace and unknown roots before writes',async()=>{
 const m=mock(),root=snapshot();
 await assert.rejects(rehearseRtdb(root,{host:'firestore.googleapis.com',namespace,fetcher:m.fetcher}));
 await assert.rejects(rehearseRtdb(root,{host,namespace:'optovikn99',fetcher:m.fetcher}));
 await assert.rejects(rehearseRtdb({...root,unknown:{a:1}},{host,namespace,fetcher:m.fetcher}));
 assert.equal(m.calls.length,0);
});
test('RTDB rehearsal fails on readback mismatch',async()=>{
 const m=mock({corrupt:true});
 await assert.rejects(rehearseRtdb(snapshot(),{host,namespace,fetcher:m.fetcher}));
 assert.equal(m.calls.length,2);
});
