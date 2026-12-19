import test from 'node:test';
import assert from 'node:assert/strict';
import {createBackupJournal,createBackupAnchor,preserveControl,verifyLogicalBackup,BACKUP_PATH} from '../backend/production-drain-backup-review.mjs';
import {N99DrainJournal,N99DrainAnchor,initialState,transition} from '../backend/production-drain.mjs';
const p={epoch:'a'.repeat(64),windowId:'b'.repeat(32),batchId:'c'.repeat(32),reviewedCommit:'d'.repeat(40)};
const admin='e'.repeat(64),internal='f'.repeat(64),read='9'.repeat(64);
const env={N99_DRAIN_EPOCH:p.epoch,N99_DRAIN_REVIEWED_COMMIT:p.reviewedCommit,N99_DRAIN_BOOTSTRAP:'disabled',N99_DRAIN_PRIVATE_CONTROL:'enabled',N99_DRAIN_ADMIN_TOKEN:admin,N99_DRAIN_INTERNAL_ADMIN_TOKEN:internal,N99_DRAIN_BACKUP_READ_TOKEN:read,N99_DRAIN_BACKUP_READ_ENABLED:'enabled'};
const held=transition(initialState(p.epoch),{type:'hold',windowId:p.windowId,batchId:p.batchId}).state;
function storage(entries){
 let reads=0,writes=0;const data=new Map(entries);
 return {get reads(){return reads;},get writes(){return writes;},getAlarm:async()=>null,transaction:async f=>f({get:async k=>data.get(k),put:async (k,v)=>{writes++;data.set(k,v)},list:async({limit,startAfter})=>{reads++;return new Map([...data].sort(([a],[b])=>a.localeCompare(b)).filter(([k])=>!startAfter||k>startAfter).slice(0,limit));}})};
}
const r=(url,headers={},body=p)=>new Request(url,{method:'POST',headers,body:JSON.stringify(body)});
function fixture(e={...env}) {
 const as=storage([['n99-drain-anchor-v1',p.epoch]]),js=storage([['n99-drain-v1',held]]);
 const A=createBackupAnchor(N99DrainAnchor),J=createBackupJournal(N99DrainJournal);
 const a=new A({storage:as},e);
 e.N99_DRAIN_ANCHOR={idFromName:x=>x,get:()=>({fetch:(u,opts)=>a.fetch(new Request(u,opts))})};
 const j=new J({storage:js},e);
 e.N99_DRAIN_JOURNAL={idFromName:x=>x,get:()=>({fetch:(u,opts)=>j.fetch(new Request(u,opts))})};
 return {a,j,as,js,e};
}
test('existing default fetch preserves original this, ctx and response',async()=>{
 const sentinel={fetch(req,env,ctx){assert.equal(this,sentinel);assert.equal(ctx,'sentinel');return new Response('original')}};
 const ctrl=preserveControl(sentinel);
 assert.equal(await (await ctrl.fetch(new Request('https://internal.test/old'),{},'sentinel')).text(),'original');
 assert.equal(await (await ctrl.fetch(new Request('https://internal.test'+BACKUP_PATH),{N99_DRAIN_BACKUP_READ_ENABLED:'disabled'},'sentinel')).text(),'original');
 assert.throws(()=>preserveControl({fetch(){},scheduled(){}}));
});
test('nonbackup operation delegates to exact old class',async()=>{
 const f=fixture();
 const req=r('https://n99-drain.internal/operation',{'N99-Drain-Epoch':p.epoch,'N99-Drain-Internal-Admin':internal},{type:'status'});
 const result=await f.j.fetch(req);assert.equal(result.status,200);assert.equal((await result.json()).mode,'held');assert.equal(f.js.writes,0);assert.equal(f.as.writes,0);
});
test('enabled authenticated backup reads both objects, no writes',async()=>{
 const f=fixture();
 const ctrl=preserveControl({fetch(){return new Response(null,{status:404})}});
 const res=await ctrl.fetch(r('https://internal.test'+BACKUP_PATH,{Authorization:'Bearer '+admin,'N99-Backup-Read-Token':read}),f.e);
 assert.equal(res.status,200);const b=await res.json();assert.equal((await verifyLogicalBackup(b,p)).status,'LOGICAL_BACKUP_VERIFIED');
 assert.equal(f.js.writes,0);assert.equal(f.as.writes,0);assert.equal(f.js.reads,2);assert.equal(f.as.reads,2);
});
test('both credentials required before any storage read',async()=>{
 const f=fixture();const ctrl=preserveControl({fetch(){return new Response(null,{status:404})}});
 for(const h of [{Authorization:'Bearer '+admin},{'N99-Backup-Read-Token':read},{Authorization:'Bearer '+admin,'N99-Backup-Read-Token':internal}]){
  assert.equal((await ctrl.fetch(r('https://internal.test'+BACKUP_PATH,h),f.e)).status,403);
 }
 assert.equal(f.js.reads,0);assert.equal(f.as.reads,0);
});
test('disabled backup route delegates and reads nothing',async()=>{
 const f=fixture({...env,N99_DRAIN_BACKUP_READ_ENABLED:'disabled'});
 const ctrl=preserveControl({fetch(){return new Response('old',{status:404})}});
 const res=await ctrl.fetch(r('https://internal.test'+BACKUP_PATH,{Authorization:'Bearer '+admin,'N99-Backup-Read-Token':read}),f.e);
 assert.equal(res.status,404);assert.equal(await res.text(),'old');assert.equal(f.js.reads,0);
});
test('original constructor fields need not be public',async()=>{
 class Base{#x;constructor(st,e){this.#x=st.storage;}fetch(){return new Response(this.#x?'base':'bad')}}
 const A=createBackupAnchor(Base);const st=storage([['n99-drain-anchor-v1',p.epoch]]);const a=new A({storage:st},env);
 assert.equal(await (await a.fetch(new Request('https://n99-anchor.internal/operation'))).text(),'base');
 const res=await a.fetch(r('https://n99-anchor.internal/backup-v1',{'N99-Drain-Internal-Admin':internal,'N99-Backup-Read-Token':read}));assert.equal(res.status,200);
});
test('wrong batch and wrong host cannot return backup',async()=>{
 const f=fixture();const ctrl=preserveControl({fetch(){return new Response(null,{status:404})}});
 const h={Authorization:'Bearer '+admin,'N99-Backup-Read-Token':read};
 assert.equal((await ctrl.fetch(r('https://public.example'+BACKUP_PATH,h),f.e)).status,403);
 assert.equal((await ctrl.fetch(r('https://internal.test'+BACKUP_PATH,h,{...p,batchId:'1'.repeat(32)}),f.e)).status,403);
 assert.equal(f.js.writes,0);assert.equal(f.as.writes,0);
});
