import test from 'node:test';
import assert from 'node:assert/strict';
import {apply,applyDrainAnchor,N99DrainJournal,N99DrainAnchor,drainClient,drainControl,trackedRunner,appendDrainReceipt,drainReceipt,drainReceiptPath} from '../backend/production-drain.mjs';
const w='a'.repeat(32),b='b'.repeat(32),token='c'.repeat(64),intent='d'.repeat(64);
const epoch='f'.repeat(64);
const commit='https://firestore.googleapis.com/v1/projects/optovikn99/databases/(default)/documents:commit';
function setup(){
 let s=new Map(),tail=Promise.resolve();
 const storage={transaction(fn){const r=tail.then(()=>fn({get:async k=>structuredClone(s.get(k)),put:async(k,v)=>{s.set(k,structuredClone(v));}}));tail=r.catch(()=>{});return r;}};
 const gate=op=>apply(storage,op,epoch);
 const env={N99_DRAIN_EPOCH:epoch,N99_DRAIN_BOOTSTRAP:'disabled',N99_DRAIN_ANCHOR:{idFromName:()=>1,get:()=>({fetch:async()=>Response.json({epoch,consumed:true})})},N99_DRAIN_ADMIN_TOKEN:token,N99_DRAIN_CONTROL_ORIGIN:'https://fiscal.example.invalid',N99_DRAIN_JOURNAL:{idFromName:()=>1,get:()=>({fetch:async(_,opt)=>{try{return Response.json(await gate(JSON.parse(opt.body)));}catch{return new Response(null,{status:409});}}})}};
 return {gate,env};
}
const hold={type:'hold',windowId:w,batchId:b};
const originalCommit=JSON.stringify({transaction:'synthetic',writes:[{update:{name:'projects/optovikn99/databases/(default)/documents/n99Orders/synthetic',fields:{payload:{stringValue:'{}'}}}}]});
const runner=(gate,fetcher)=>trackedRunner(f=>async()=>f(commit,{method:'POST',body:originalCommit}),{gate,fetcher});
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

test('durable commit-start cannot be settled without matching terminal result',async()=>{
 const {gate}=setup(),h='e'.repeat(64);
 await gate({type:'provision'});await gate({type:'admit',id:w});
 await gate({type:'commit-start',id:w,commitSha256:h});
 const held=await gate(hold);assert.equal(held.committing,1);assert.equal(held.controlledDrain,false);
 await assert.rejects(gate({type:'settled',id:w}));
 await assert.rejects(gate({type:'commit-result',id:w,commitSha256:intent,result:'confirmed'}));
 assert.deepEqual((await gate({type:'inspect'})).unresolved,[{operationId:w,phase:'committing',attempt:1,commitSha256:h}]);
 await gate({type:'commit-result',id:w,commitSha256:h,result:'confirmed'});
 await gate({type:'settled',id:w});assert.equal((await gate({type:'status'})).controlledDrain,true);
});
test('unconfirmed commit-start never dispatches upstream',async()=>{
 const {gate}=setup();await gate({type:'provision'});let called=false;
 const g=async op=>{if(op.type==='commit-start'){await gate(op);throw Error('lost acknowledgement');}return gate(op);};
 await assert.rejects(runner(g,async()=>{called=true;return new Response('{}');})());
 assert.equal(called,false);assert.equal((await gate(hold)).uncertain,1);
 const [record]=(await gate({type:'inspect'})).unresolved;
 assert.match(record.commitSha256,/^[a-f0-9]{64}$/);assert.equal(record.attempt,1);
});
test('lost durable commit-result leaves a blocked operation even after upstream success',async()=>{
 const {gate}=setup();await gate({type:'provision'});
 const g=op=>op.type==='commit-result'?Promise.reject(Error('lost result')):gate(op);
 assert.equal((await runner(g,async()=>new Response('{}'))()).status,200);
 const held=await gate(hold);assert.equal(held.uncertain,1);assert.equal(held.controlledDrain,false);
 assert.equal((await gate({type:'inspect'})).unresolved[0].attempt,1);
});
test('inspection is private and only available during hold',async()=>{
 const {gate,env}=setup();await gate({type:'provision'});
 const get=auth=>new Request('https://internal.test/internal/n99-drain/inspect',{headers:{Authorization:'Bearer '+auth}});
 assert.equal((await drainControl(get(token),env)).status,503);
 await gate(hold);assert.equal((await drainControl(get('0'.repeat(64)),env)).status,403);
 const response=await drainControl(get(token),env);assert.equal(response.status,200);
 assert.deepEqual((await response.json()).unresolved,[]);
});

test('independent provisioning anchor is consumed once and cannot change epoch',async()=>{
 let value;const storage={transaction:fn=>fn({get:async()=>value,put:async(_,v)=>{value=v;}})};
 await assert.rejects(applyDrainAnchor(storage,'status',epoch));
 assert.deepEqual(await applyDrainAnchor(storage,'consume',epoch),{epoch,consumed:true});
 await assert.rejects(applyDrainAnchor(storage,'consume',epoch));
 await assert.rejects(applyDrainAnchor(storage,'consume',intent));
 await assert.rejects(applyDrainAnchor(storage,'status',intent));
 assert.deepEqual(await applyDrainAnchor(storage,'status',epoch),{epoch,consumed:true});
});
test('lost journal does not permit reprovision while independent anchor survives',async()=>{
 const maps=[new Map(),new Map()];
 const store=i=>({transaction:fn=>fn({get:async k=>structuredClone(maps[i].get(k)),put:async(k,v)=>maps[i].set(k,structuredClone(v))})});
 const binding=object=>({idFromName:()=>1,get:()=>({fetch:(url,opt)=>object.fetch(new Request(url,opt))})});
 const env={N99_DRAIN_EPOCH:epoch,N99_DRAIN_BOOTSTRAP:'enabled',N99_DRAIN_INTERNAL_ADMIN_TOKEN:token};
 const anchor=new N99DrainAnchor({storage:store(0)},env),journal=new N99DrainJournal({storage:store(1)},env);
 env.N99_DRAIN_ANCHOR=binding(anchor);env.N99_DRAIN_JOURNAL=binding(journal);
 await assert.rejects(drainClient(env)({type:'admit',id:w}));
 await drainClient(env)({type:'provision'});
 env.N99_DRAIN_BOOTSTRAP='disabled';
 await drainClient(env)({type:'admit',id:w});
 maps[1].clear();await assert.rejects(drainClient(env)({type:'status'}));
 await assert.rejects(drainClient(env)({type:'provision'}));
 env.N99_DRAIN_BOOTSTRAP='enabled';
 await assert.rejects(drainClient(env)({type:'provision'}));
 assert.equal(maps[1].size,0);
});
test('lost anchor and missing bootstrap configuration fail closed even via raw journal',async()=>{
 const maps=[new Map(),new Map()];
 const store=i=>({transaction:fn=>fn({get:async k=>structuredClone(maps[i].get(k)),put:async(k,v)=>maps[i].set(k,structuredClone(v))})});
 const binding=object=>({idFromName:()=>1,get:()=>({fetch:(url,opt)=>object.fetch(new Request(url,opt))})});
 const env={N99_DRAIN_EPOCH:epoch,N99_DRAIN_BOOTSTRAP:'enabled',N99_DRAIN_INTERNAL_ADMIN_TOKEN:token};
 const anchor=new N99DrainAnchor({storage:store(0)},env),journal=new N99DrainJournal({storage:store(1)},env);
 env.N99_DRAIN_ANCHOR=binding(anchor);env.N99_DRAIN_JOURNAL=binding(journal);
 await drainClient(env)({type:'provision'});env.N99_DRAIN_BOOTSTRAP='disabled';
 maps[0].clear();await assert.rejects(drainClient(env)({type:'admit',id:w}));
 const raw=await journal.fetch(new Request('https://n99-drain.internal/operation',{method:'POST',headers:{'N99-Drain-Epoch':epoch},body:JSON.stringify({type:'admit',id:w})}));assert.equal(raw.status,409);
 env.N99_DRAIN_BOOTSTRAP='enabled';await assert.rejects(drainClient(env)({type:'provision'}));assert.equal(maps[0].size,0);
 delete env.N99_DRAIN_BOOTSTRAP;await assert.rejects(drainClient(env)({type:'provision'}));
});
test('epoch mismatch rejects existing journal state',async()=>{
 let value;const storage={transaction:fn=>fn({get:async()=>value,put:async(_,v)=>{value=v;}})};
 await apply(storage,{type:'provision'},epoch);
 await assert.rejects(apply(storage,{type:'status'},intent));
});

test('receipt append is exact, create-only and cannot overwrite business writes',async()=>{
 const receipt=drainReceipt(epoch,w,1,intent),original=JSON.parse(originalCommit);
 const result=JSON.parse(appendDrainReceipt(originalCommit,receipt));
 assert.deepEqual(result.writes[0],original.writes[0]);assert.equal(result.transaction,original.transaction);
 assert.deepEqual(result.writes[1],{update:{name:'projects/optovikn99/databases/(default)/documents/'+drainReceiptPath(epoch,w,1),fields:{payload:{stringValue:JSON.stringify(receipt)}}},currentDocument:{exists:false}});
 assert.throws(()=>appendDrainReceipt(JSON.stringify(result),receipt));
 assert.throws(()=>appendDrainReceipt('{}',receipt));assert.throws(()=>appendDrainReceipt(JSON.stringify({...original,writes:[]}),receipt));
});
test('dispatched receipt matches the durable pre-dispatch digest',async()=>{
 const {gate}=setup();await gate({type:'provision'});
 let observed;
 await assert.rejects(runner(gate,async(_,opt)=>{observed=JSON.parse(JSON.parse(opt.body).writes.at(-1).update.fields.payload.stringValue);throw Error('lost reply');})());
 await gate(hold);const [record]=(await gate({type:'inspect'})).unresolved;
 assert.deepEqual(observed,drainReceipt(epoch,record.operationId,record.attempt,record.commitSha256));
});
