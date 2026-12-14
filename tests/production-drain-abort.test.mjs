import test from 'node:test';
import assert from 'node:assert/strict';
import {apply,N99DrainJournal,N99DrainAnchor,drainControl} from '../backend/production-drain.mjs';
import {drainAbortMessage} from '../backend/production-drain-evidence.mjs';
const h=(c,n)=>c.repeat(n);
const epoch=h('a',64),batchId=h('b',32),windowId=h('c',32),commit=h('d',40),admin=h('e',64);
function store(){
 let map=new Map(),tail=Promise.resolve();
 return {transaction(fn){const run=tail.then(async()=>{const copy=new Map(map);const result=await fn({get:async k=>structuredClone(copy.get(k)),put:async(k,v)=>copy.set(k,structuredClone(v))});map=copy;return result;});tail=run.catch(()=>{});return run;}};
}
const record={format:'n99-drain-abort-v1',project:'optovikn99',reviewedCommit:commit,epoch,batchId,windowId,sealedAt:1000,checkedAt:1100,expiresAt:2000,evidenceSha256:h('f',64),action:'RELEASE_NEVER_STAGED_WINDOW'};
const seal={format:'n99-abort-seal-v1',project:'optovikn99',batchId,windowId,commit,sealedAt:1000,state:'SEALED_NEVER_STAGED',executionDisabled:true,releasePermitted:false,noOpenFinalWindow:true,noActivePacket:true,observedAt:1200};
async function signer(role,value){
 const pair=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']),prefix=new TextEncoder().encode('N99-DRAIN-ABORT-V1:'+role+':'),message=drainAbortMessage(value);
 const signed=new Uint8Array(prefix.length+message.length);signed.set(prefix);signed.set(message,prefix.length);
 return {key:Buffer.from(await crypto.subtle.exportKey('raw',pair.publicKey)).toString('hex'),signature:Buffer.from(await crypto.subtle.sign('Ed25519',pair.privateKey,signed)).toString('hex')};
}
test('signed pre-import abort rejects live packet, changed window, stale observation, unresolved operation and replay',async()=>{
 const [r,o]=await Promise.all([signer('reader',record),signer('owner',record)]);
 const storage=store(),trust={abortEnabled:'enabled',reviewedCommit:commit,readerPublicKey:r.key,ownerPublicKey:o.key};
 const opts={trust,clock:()=>1300},gate=op=>apply(storage,op,epoch,opts);
 await gate({type:'provision'});await gate({type:'admit',id:h('1',32)});
 await gate({type:'hold',batchId,windowId});
 const op={type:'abort-release',record,seal,readerSignature:r.signature,ownerSignature:o.signature};
 await assert.rejects(gate(op));await gate({type:'settled',id:h('1',32)});
 for(const bad of [{...seal,noActivePacket:false},{...seal,noOpenFinalWindow:false},{...seal,executionDisabled:false},{...seal,observedAt:1000},{...seal,commit:h('0',40)},{...seal,windowId:h('0',32)}])await assert.rejects(gate({...op,seal:bad}));
 await assert.rejects(gate({...op,ownerSignature:r.signature}));
 await assert.rejects(apply(storage,op,epoch,{trust:{...trust,abortEnabled:'disabled'},clock:()=>1300}));
 await assert.rejects(apply(storage,op,epoch,{trust,clock:()=>2000}));
 assert.equal((await gate({type:'status'})).mode,'held');
 const result=await gate(op);assert.equal(result.mode,'open');assert.equal(result.abortReleased,true);
 assert.equal((await gate({type:'audit',kind:'abort',id:windowId})).audit.record.action,record.action);
 await assert.rejects(gate(op));await assert.rejects(gate({type:'hold',batchId,windowId}));
});
test('raw Durable Object bindings require an independent admin capability',async()=>{
 const env={N99_DRAIN_EPOCH:epoch,N99_DRAIN_BOOTSTRAP:'enabled',N99_DRAIN_INTERNAL_ADMIN_TOKEN:admin};
 const journal=new N99DrainJournal({storage:store()},env),anchor=new N99DrainAnchor({storage:store()},env);
 env.N99_DRAIN_ANCHOR={idFromName:()=>1,get:()=>({fetch:(url,opt)=>anchor.fetch(new Request(url,opt))})};
 const j=(op,key)=>journal.fetch(new Request('https://n99-drain.internal/operation',{method:'POST',headers:{'N99-Drain-Epoch':epoch,...(key?{'N99-Drain-Internal-Admin':key}:{})},body:JSON.stringify(op)}));
 const a=(op,key)=>anchor.fetch(new Request('https://n99-anchor.internal/operation',{method:'POST',headers:{'N99-Drain-Epoch':epoch,...(key?{'N99-Drain-Internal-Admin':key}:{})},body:op}));
 assert.equal((await a('consume')).status,409);assert.equal((await j({type:'provision'})).status,409);
 assert.equal((await j({type:'provision'},admin)).status,200);assert.equal((await a('consume',admin)).status,409);
 env.N99_DRAIN_BOOTSTRAP='disabled';
 assert.equal((await a('status')).status,200);assert.equal((await j({type:'admit',id:h('1',32)})).status,200);
 assert.equal((await j({type:'hold',windowId,batchId})).status,409);
 assert.equal((await j({type:'hold',windowId,batchId},admin)).status,200);
 assert.equal((await j({type:'settled',id:h('1',32)})).status,200);
 for(const type of ['release','reconcile','abort-release','audit','inspect','status'])assert.equal((await j({type,windowId,batchId})).status,409);
 assert.equal((await j({type:'status'},admin)).status,200);
});

test('private abort path requires live authenticated readiness and archives signed evidence before release',async()=>{
 const now=Date.now(),liveRecord={...record,sealedAt:now-2000,checkedAt:now-1000,expiresAt:now+60000};
 const [r,o]=await Promise.all([signer('reader',liveRecord),signer('owner',liveRecord)]);
 const env={N99_DRAIN_EPOCH:epoch,N99_DRAIN_BOOTSTRAP:'enabled',N99_DRAIN_INTERNAL_ADMIN_TOKEN:admin,N99_DRAIN_ADMIN_TOKEN:h('1',64),
  N99_DRAIN_ABORT_RELEASE_ENABLED:'enabled',N99_DRAIN_REVIEWED_COMMIT:commit,N99_DRAIN_READER_PUBLIC_KEY:r.key,N99_DRAIN_OWNER_PUBLIC_KEY:o.key,N99_DRAIN_CONTROL_ORIGIN:'https://fiscal.example.invalid'};
 const journal=new N99DrainJournal({storage:store()},env),anchor=new N99DrainAnchor({storage:store()},env);
 const bind=obj=>({idFromName:()=>1,get:()=>({fetch:(url,opt)=>obj.fetch(new Request(url,opt))})});
 env.N99_DRAIN_ANCHOR=bind(anchor);env.N99_DRAIN_JOURNAL=bind(journal);
 const request=(action,body,fiscalToken)=>new Request('https://internal.test/internal/n99-drain/'+action,{method:'POST',headers:{Authorization:'Bearer '+env.N99_DRAIN_ADMIN_TOKEN,...(fiscalToken?{'N99-Fiscal-Control-Token':fiscalToken}:{})},body:JSON.stringify(body)});
 assert.equal((await drainControl(request('provision',{confirm:'INITIAL_PROVISION_ONLY'}),env)).status,200);
 env.N99_DRAIN_BOOTSTRAP='disabled';
 const raw=new Request('https://n99-drain.internal/operation',{method:'POST',headers:{'N99-Drain-Epoch':h('0',64)},body:JSON.stringify({type:'admit',id:h('2',32)})});
 assert.equal((await journal.fetch(raw)).status,409);
 assert.equal((await drainControl(request('hold',{windowId,batchId}),env)).status,200);
 const body={record:liveRecord,readerSignature:r.signature,ownerSignature:o.signature};
 const token=h('3',64);let calls=0;
 const response=(valid=true)=>async(url,opt)=>{
  calls++;assert.equal(url,env.N99_DRAIN_CONTROL_ORIGIN+'/abortready/'+batchId+windowId);assert.equal(opt.headers.Authorization,'Bearer '+token);assert.equal(opt.redirect,'error');
  return Response.json({...seal,sealedAt:liveRecord.sealedAt,observedAt:Date.now(),noActivePacket:valid});
 };
 assert.equal((await drainControl(request('abort-release',body),env,{fetcher:response()})).status,503);assert.equal(calls,0);
 assert.equal((await drainControl(request('abort-release',body,token),env,{fetcher:response(false)})).status,503);
 assert.equal((await drainControl(request('abort-release',body,token),env,{fetcher:async()=>new Response(null,{status:409})})).status,503);
 const released=await drainControl(request('abort-release',body,token),env,{fetcher:response()});
 assert.equal(released.status,200);assert.equal((await released.json()).mode,'open');
 const audit=await drainControl(request('audit',{id:windowId,kind:'abort'}),env);
 assert.equal(audit.status,200);assert.deepEqual((await audit.json()).audit.record,liveRecord);
 assert.equal((await drainControl(request('abort-release',body,token),env,{fetcher:response()})).status,503);
});
