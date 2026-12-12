// Real local Firestore transactions, exclusively the fixed demo namespace.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isLocalFirestoreHost,localFirestoreRunner} from '../backend/firestore-rest.mjs';
import {paths} from '../backend/firestore-orders.mjs';
import {applyFiscalImport,rollbackFiscalImport,fiscalDigest} from '../backend/production-fiscal-import.mjs';
const host=process.env.FIRESTORE_EMULATOR_HOST;
if(!isLocalFirestoreHost(host))throw Error('Local emulator required');
const run=(task,options)=>localFirestoreRunner({host,deadline:Date.now()+150000})(task,options);
const now=1800000000000,cutoverId='c'.repeat(32),sourceSha256='d'.repeat(64);
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId,sourceSha256,documents:5};
const productPaths=Array.from({length:5},(_,i)=>paths.product('fiscal-test','item-'+i));
const fiscal={mxik:'00000000000000001',packageCode:'1',vatPercent:0};
const batch='b'.repeat(32),second='e'.repeat(32);
const audit=b=>'n99FiscalImports/'+b,undo=b=>'n99FiscalRollbacks/'+b;
const read=p=>run(tx=>tx.get(p),{readOnly:true});
const readAll=()=>run(tx=>tx.getAll(productPaths),{readOnly:true});
function reviewFor(values){
 return {version:1,project:'optovikn99',catalogSourceRef:'local emulator only',accountantApprovalRef:'synthetic test only',products:values.map((p,i)=>({cat:'fiscal-test',id:'item-'+i,expectedName:p.nomi,expectedRevision:p.revision,article:p.artikul,unit:p.birlik,catalogEvidenceRef:'synthetic',reviewed:true,fiscal:{...fiscal}}))};
}
function authorization(operation,batchId,subjectSha256,at){
 return {operation,batchId,subjectSha256,cutoverId,sourceSha256,backupSha256:'9'.repeat(64),approvalId:(operation==='apply'?'a':'f').repeat(32),operator:'synthetic-operator',reviewer:'synthetic-reviewer',expiresAt:at+900000,maintenanceVerified:true,paymentNeverActivated:true};
}
function request(batchId,review,at=now){return {batchId,review,now:at,authorization:authorization('apply',batchId,fiscalDigest(review),at)};}
function reverse(batchId,auditSha256,at=now+1){return {batchId,auditSha256,now:at,authorization:authorization('rollback',batchId,auditSha256,at)};}
const apply=req=>applyFiscalImport(run,req);
const rollback=req=>rollbackFiscalImport(run,req);
test('fiscal transaction rehearsal in fresh local emulator',async t=>{
 const initial=productPaths.map((_,i)=>({nomi:'Synthetic headlight '+i,artikul:'SYN-'+i,birlik:'dona',...(i%2===0?{}:{archived:false}),revision:i+1,narxi:100+i,qoldiq:i,updatedAt:now-1,...(i===1?{fiscal:null}:i===2?{fiscal:{...fiscal}}:{})}));
 await t.test('fresh namespace, fixed loopback and synthetic seed',async()=>{
  assert.throws(()=>localFirestoreRunner({host:'firestore.googleapis.com',deadline:Date.now()+1000}),/local-emulator-required/);
  assert.equal(await read(paths.dataset),null,'fresh emulator required; never reuse previous namespace');
  await run(async tx=>{tx.set(paths.dataset,marker);productPaths.forEach((p,i)=>tx.set(p,initial[i]));});
  assert.deepEqual(await readAll(),initial);
 });
 const review=reviewFor(initial),req=request(batch,review);
 await t.test('invalid authority, stale revision and incomplete review leave all documents unchanged',async()=>{
  await assert.rejects(apply({...req,authorization:{...req.authorization,reviewer:req.authorization.operator}}),/authorization-required/);
  const stale=structuredClone(review);stale.products[0].expectedRevision++;
  await assert.rejects(apply(request(batch,stale)),/review-blocked/);
  const incomplete=structuredClone(review);incomplete.products[4].reviewed=false;
  await assert.rejects(apply(request(batch,incomplete)),/review-blocked/);
  assert.deepEqual(await readAll(),initial);assert.equal(await read(audit(batch)),null);
 });
 await t.test('dataset and payment marker guard; client rules deny direct access',async()=>{
  await run(tx=>tx.set(paths.dataset,{...marker,payme:{state:'active'}}));
  await assert.rejects(apply(req),/cash-only-required/);
  await run(tx=>tx.set(paths.dataset,marker));
  const url='http://'+host+'/v1/projects/demo-n99-firestore/databases/(default)/documents/'+productPaths[0];
  const res=await fetch(url);assert.equal(res.status,403);
  assert.deepEqual(await readAll(),initial);
 });
 await t.test('failure after two buffered writes rolls back the actual transaction',async()=>{
  const faultRun=task=>run(tx=>{let writes=0;return task({...tx,set(path,value){tx.set(path,value);if(++writes===2)throw Error('injected-before-commit');}});});
  await assert.rejects(applyFiscalImport(faultRun,req),/injected-before-commit/);
  assert.deepEqual(await readAll(),initial);assert.equal(await read(audit(batch)),null);
 });
 let result;
 await t.test('actual atomic import and readback preserve every business field and existing match',async()=>{
  result=await apply(req);assert.equal(result.applied,4);assert.equal(result.replayed,false);
  const values=await readAll();
  for(let i=0;i<5;i++)assert.deepEqual(values[i],i===2?initial[i]:{...initial[i],fiscal,revision:initial[i].revision+1,updatedAt:now});
  const record=await read(audit(batch));assert.equal(fiscalDigest(record),result.auditSha256);assert.equal(record.changes.length,4);
 });
 await t.test('same import retries idempotently; new review on same batch blocked',async()=>{
  const before=await readAll();
  assert.equal((await apply(req)).replayed,true);
  const changed=structuredClone(review);changed.products[0].fiscal.packageCode='2';
  await assert.rejects(apply(request(batch,changed)),/batch-conflict/);
  assert.deepEqual(await readAll(),before);
 });
 await t.test('separate rollback authorization and exact audit digest; successful atomic rollback and replay',async()=>{
  const reverseReq=reverse(batch,result.auditSha256);
  await assert.rejects(rollback({...reverseReq,authorization:{...reverseReq.authorization,approvalId:req.authorization.approvalId}}),/audit-conflict/);
  assert.equal((await rollback(reverseReq)).rolledBack,4);
  const values=await readAll();
  for(let i=0;i<5;i++)assert.deepEqual(values[i],i===2?initial[i]:{...initial[i],revision:initial[i].revision+2,updatedAt:now+1});
  assert.equal((await rollback(reverseReq)).replayed,true);assert.equal((await read(undo(batch))).count,4);
  assert.equal(fiscalDigest(await read(audit(batch))),result.auditSha256);
  await assert.rejects(apply(req),/rolled-back/);
 });
 await t.test('encrypted backup bound import and rollback with independent real emulator readback',async()=>{
  const {captureFiscalSnapshot,sealFiscalSnapshot,executeBackedFiscalOperation,verifyFiscalReadback}=await import('../backend/production-fiscal-backup.mjs');
  const key=Buffer.alloc(32,7),batchId='7'.repeat(32),at=now+2;
  const readOnlyRun=task=>run(task,{readOnly:true});
  const prepare=async(operation,req)=>{
   const snapshot=await captureFiscalSnapshot(readOnlyRun,batchId),{envelope,sha256}=sealFiscalSnapshot(snapshot,key);
   req.authorization.backupSha256=sha256;
   return {run,operation,request:req,envelope,key};
  };
  const check=(p,result)=>verifyFiscalReadback({readOnlyRun,operation:p.operation,batchId,envelope:p.envelope,key,backupSha256:p.request.authorization.backupSha256,result});
  const before=await readAll(),p=await prepare('apply',request(batchId,reviewFor(before),at));
  const result=await executeBackedFiscalOperation(p);assert.equal(result.applied,4);assert.equal((await check(p,result)).verified,true);
  await assert.rejects(executeBackedFiscalOperation(p),/backup-stale/);
  const u=await prepare('rollback',reverse(batchId,result.auditSha256,at+1)),rr=await executeBackedFiscalOperation(u);
  assert.equal(rr.rolledBack,4);assert.equal((await check(u,rr)).verified,true);
  const restored=await readAll();
  for(let i=0;i<5;i++)assert.deepEqual(restored[i],i===2?before[i]:{...before[i],revision:before[i].revision+2,updatedAt:at+1});
 });
 await t.test('later inventory edit blocks all rollback writes in the real emulator',async()=>{
  const before=await readAll(),r=await apply(request(second,reviewFor(before),now+4));
  await run(async tx=>{const p=await tx.get(productPaths[4]);tx.set(productPaths[4],{...p,qoldiq:p.qoldiq+1,revision:p.revision+1,updatedAt:now+5});});
  const changed=await readAll();
  await assert.rejects(rollback(reverse(second,r.auditSha256,now+6)),/product-changed/);
  assert.deepEqual(await readAll(),changed);assert.equal(await read(undo(second)),null);
 });
 await t.test('a Payme ledger record blocks a cash-only snapshot without changing the catalog',async()=>{
  const {captureFiscalSnapshot}=await import('../backend/production-fiscal-backup.mjs');
  const before=await readAll();
  await run(tx=>tx.set('n99PaymeTransactions/synthetic-history',{time:now,state:-1}));
  await assert.rejects(captureFiscalSnapshot(task=>run(task,{readOnly:true}),batch),/production-fiscal-payme-history/);
  assert.deepEqual(await readAll(),before);
 });
});
