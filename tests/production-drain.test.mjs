import test from 'node:test';
import assert from 'node:assert/strict';
import {apply,drainClient,drainControl,trackedRunner} from '../backend/production-drain.mjs';
const w='a'.repeat(32),b='b'.repeat(32),token='c'.repeat(64),intent='d'.repeat(64);
const commit='https://firestore.googleapis.com/v1/projects/optovikn99/databases/(default)/documents:commit';
function setup(){
 let s,tail=Promise.resolve();
 const storage={transaction(fn){const r=tail.then(()=>fn({get:async()=>structuredClone(s),put:async(_,v)=>{s=structuredClone(v);}}));tail=r.catch(()=>{});return r;}};
 const gate=op=>apply(storage,op);
 const env={N99_DRAIN_ADMIN_TOKEN:token,N99_DRAIN_CONTROL_ORIGIN:'https://fiscal.example.invalid',N99_DRAIN_JOURNAL:{idFromName:()=>1,get:()=>({fetch:async(_,opt)=>{try{return Response.json(await gate(JSON.parse(opt.body)));}catch{return new Response(null,{status:409});}}})}};
 return {gate,env};
}
const hold={type:'hold',windowId:w,batchId:b};
const runner=(gate,fetcher)=>trackedRunner(f=>async()=>f(commit,{method:'POST'}),{gate,fetcher});
test('missing journal cannot admit; provision is explicit and one time',async()=>{const {gate}=setup();await assert.rejects(gate({type:'admit',id:w}));await gate({type:'provision'});await assert.rejects(gate({type:'provision'}));});
test('admission persists across hold and active operation must settle',async()=>{const {gate}=setup();await gate({type:'provision'});let release,entered;const started=new Promise(r=>entered=r),blocked=new Promise(r=>release=r);const run=runner(gate,async()=>{entered();await blocked;return new Response('{}');});const work=run();await started;assert.equal((await gate(hold)).trackedInFlight,1);await assert.rejects(run());release();await work;assert.equal((await gate({type:'status'})).controlledDrain,true);});
test('transport timeout leaves an unresolved write',async()=>{const {gate}=setup();await gate({type:'provision'});await assert.rejects(runner(gate,async()=>{throw Error('timeout');})());assert.equal((await gate(hold)).uncertain,1);await assert.rejects(gate({type:'release',windowId:w,batchId:b}));});
test('non-ABORTED upstream failure remains uncertain',async()=>{const {gate}=setup();await gate({type:'provision'});await runner(gate,async()=>new Response('{}',{status:503}))();assert.equal((await gate(hold)).uncertain,1);});
test('explicit ABORTED response is terminal for that attempt',async()=>{const {gate}=setup();await gate({type:'provision'});await runner(gate,async()=>Response.json({error:{status:'ABORTED'}},{status:409}))();assert.equal((await gate(hold)).controlledDrain,true);});
test('precommit failure settles without claiming a write',async()=>{const {gate}=setup();await gate({type:'provision'});const run=trackedRunner(()=>async()=>{throw Error('validation');},{gate,fetcher:async()=>assert.fail()});await assert.rejects(run());assert.equal((await gate(hold)).controlledDrain,true);});
test('failed settlement leaves pending record, preserves business response',async()=>{const {gate}=setup();await gate({type:'provision'});const g=op=>op.type==='settled'?Promise.reject(Error('lost')):gate(op);assert.equal((await runner(g,async()=>new Response('{}'))()).status,200);assert.equal((await gate(hold)).trackedInFlight,1);});
test('unrecognized Firestore operation fails closed',async()=>{const {gate}=setup();await gate({type:'provision'});let called=false;const r=trackedRunner(f=>()=>f(commit.replace('commit','batchWrite'),{method:'POST'}),{gate,fetcher:async()=>{called=true;}});await assert.rejects(r());assert.equal(called,false);});
test('absent binding and mismatched held window fail closed',async()=>{await assert.rejects(drainClient({})({type:'status'}));const {gate}=setup();await gate({type:'provision'});await gate(hold);await assert.rejects(gate({...hold,windowId:b}));});
const req=(action,p,auth=token)=>new Request('https://internal.test/internal/n99-drain/'+action,{method:'POST',headers:{Authorization:'Bearer '+auth,'N99-Fiscal-Control-Token':token},body:JSON.stringify(p)});
const proof={intentSha256:intent,windowId:w,batchId:b,maintenance:'RELEASE_PERMITTED',readback:'COMMIT_VERIFIED',cleanupVerified:true,revoked:true,executionDisabled:true,mint:'ISSUED',writerExpiresAt:1};
test('private control authenticates; release verifies exact journal; used window cannot reopen',async()=>{const {gate,env}=setup();await gate({type:'provision'});await gate(hold);const p={intentSha256:intent,windowId:w,batchId:b};assert.equal((await drainControl(req('release',p,'0'.repeat(64)),env)).status,403);
 for(const j of [{...proof,readback:'INDETERMINATE'},{...proof,windowId:b},{...proof,writerExpiresAt:10000},{...proof,cleanupVerified:false}]){
  assert.equal((await drainControl(req('release',p),env,{clock:()=>100,fetcher:async()=>Response.json(j)})).status,503);
 }
 assert.equal((await gate({type:'status'})).mode,'held');
 assert.equal((await drainControl(req('release',p),env,{clock:()=>100,fetcher:async(url,opt)=>{assert.equal(url,env.N99_DRAIN_CONTROL_ORIGIN+'/status/'+intent);assert.equal(opt.redirect,'error');return Response.json(proof);}})).status,200);
 assert.equal((await gate({type:'status'})).mode,'open');await assert.rejects(gate(hold));
});
