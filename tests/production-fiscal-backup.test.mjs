import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fiscalTransactionScope,productionFirestoreFiscalRunner} from '../backend/firestore-rest.mjs';
import {captureFiscalSnapshot,sealFiscalSnapshot,openFiscalSnapshot,executeBackedFiscalOperation,verifyFiscalReadback,reconcileFiscalOutcome} from '../backend/production-fiscal-backup.mjs';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';
import {reconcileReaderAttempt} from '../backend/production-fiscal-reader-reconciliation.mjs';
const batch='b'.repeat(32),now=1800000000000,cutoverId='c'.repeat(32),sourceSha256='d'.repeat(64),key=Buffer.alloc(32,7);
const markerPath='n99Settings/dataset',auditPath='n99FiscalImports/'+batch,undoPath='n99FiscalRollbacks/'+batch;
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId,sourceSha256,documents:5};
const fiscal={mxik:'00000000000000001',packageCode:'1',vatPercent:0};
function fixture(){
 const productPaths=Array.from({length:5},(_,i)=>'n99Categories/synthetic/products/item-'+i);
 const initial=productPaths.map((_,i)=>({nomi:'Synthetic '+i,artikul:'SYN-'+i,birlik:'dona',archived:false,revision:i+1,narxi:100+i,qoldiq:i,updatedAt:now-1,...(i===1?{fiscal:null}:i===2?{fiscal:{...fiscal}}:{})}));
 const db=new Map([[markerPath,structuredClone(marker)],...productPaths.map((p,i)=>[p,structuredClone(initial[i])])]);
 const run=async(task,options={})=>{const writes=new Map();const read=()=>assert.equal(writes.size,0);const r=await task({get:async p=>{read();return structuredClone(db.get(p)??null);},query:async q=>{read();if(q.from[0].collectionId==='n99PaymeTransactions')return [];assert.equal(q.limit,21);return [...db].filter(([p,v])=>p.includes('/products/')&&v.archived!==true).map(([path,value])=>({path,value:structuredClone(value)}));},set:(p,v)=>{assert.notEqual(options.readOnly,true);writes.set(p,structuredClone(v));}});for(const [p,v] of writes)db.set(p,v);return r;};
 const readOnlyRun=task=>run(task,{readOnly:true});
 const review={version:1,project:'optovikn99',catalogSourceRef:'synthetic',accountantApprovalRef:'synthetic only',products:initial.map((p,i)=>({cat:'synthetic',id:'item-'+i,expectedName:p.nomi,expectedRevision:p.revision,article:p.artikul,unit:p.birlik,catalogEvidenceRef:'synthetic',reviewed:true,fiscal:{...fiscal}}))};
 const prepare=async(operation='apply',auditSha256)=>{const snapshot=await captureFiscalSnapshot(readOnlyRun,batch),{envelope,sha256}=sealFiscalSnapshot(snapshot,key),at=operation==='apply'?now:now+1;const authorization={operation,batchId:batch,subjectSha256:operation==='apply'?fiscalDigest(review):auditSha256,cutoverId,sourceSha256,backupSha256:sha256,approvalId:(operation==='apply'?'a':'f').repeat(32),operator:'operator',reviewer:'reviewer',expiresAt:at+10000,maintenanceVerified:true,paymentNeverActivated:true};const request={batchId:batch,now:at,authorization,...(operation==='apply'?{review}:{auditSha256})};return {run,operation,request,envelope,key};};
 return {db,productPaths,initial,run,readOnlyRun,prepare};
}
const verify=(s,p,result)=>verifyFiscalReadback({readOnlyRun:s.readOnlyRun,operation:p.operation,batchId:batch,envelope:p.envelope,key,backupSha256:p.request.authorization.backupSha256,result});
test('encrypted snapshot authenticates contents and exact envelope digest',async()=>{const s=fixture(),p=await s.prepare(),hash=p.request.authorization.backupSha256;assert.equal(openFiscalSnapshot(p.envelope,key,hash).products.length,5);assert.throws(()=>openFiscalSnapshot(p.envelope,Buffer.alloc(32,8),hash));const damaged=Buffer.from(p.envelope);damaged[damaged.length-1]^=1;assert.throws(()=>openFiscalSnapshot(damaged,key,hash));assert.throws(()=>openFiscalSnapshot(p.envelope,key,'0'.repeat(64)));});
test('backup bound apply, independent readback, rollback backup and readback',async()=>{const s=fixture(),p=await s.prepare(),r=await executeBackedFiscalOperation(p);assert.equal(r.applied,4);assert.deepEqual(await verify(s,p,r),{verified:true,products:5,changed:4,operation:'apply'});const u=await s.prepare('rollback',r.auditSha256),rr=await executeBackedFiscalOperation(u);assert.equal(rr.rolledBack,4);assert.equal((await verify(s,u,rr)).verified,true);assert.equal(s.db.get(s.productPaths[1]).fiscal,null);assert.deepEqual(s.db.get(s.productPaths[2]),s.initial[2]);assert.equal(s.db.get(undoPath).count,4);});
test('stale backup with unversioned inventory edit fails before any writes',async()=>{const s=fixture(),p=await s.prepare();s.db.get(s.productPaths[0]).qoldiq++;const before=structuredClone(s.db);await assert.rejects(executeBackedFiscalOperation(p),/backup-stale/);assert.deepEqual(s.db,before);assert.equal(s.db.has(auditPath),false);});
test('independent readback rejects wrong audit result or later business changes',async()=>{const s=fixture(),p=await s.prepare(),r=await executeBackedFiscalOperation(p);await assert.rejects(verify(s,p,{...r,auditSha256:'0'.repeat(64)}),/readback-mismatch/);s.db.get(s.productPaths[2]).narxi++;await assert.rejects(verify(s,p,r),/readback-mismatch/);});
test('backed operation cannot silently replay after successful commit; readback reconciles known result',async()=>{const s=fixture(),p=await s.prepare(),r=await executeBackedFiscalOperation(p);await assert.rejects(executeBackedFiscalOperation(p),/backup-stale/);assert.equal((await verify(s,p,r)).verified,true);});
test('scope denies foreign paths, marker writes, inventory mutation, missing audit and malformed fiscal',async()=>{const s=fixture(),scope=fiscalTransactionScope({operation:'apply',batchId:batch,productPaths:s.productPaths}),call=task=>s.run(tx=>scope(task,tx,marker)),p=s.productPaths[0];await assert.rejects(call(tx=>tx.get('n99Customers/other')),/path-forbidden/);await assert.rejects(call(tx=>tx.set(markerPath,marker)),/path-forbidden/);await assert.rejects(call(async tx=>{const old=await tx.get(p);tx.set(p,{...old,qoldiq:99,revision:old.revision+1,updatedAt:now,fiscal});}),/business-fields-forbidden/);await assert.rejects(call(async tx=>{const old=await tx.get(p);tx.set(p,{...old,revision:old.revision+1,updatedAt:now,fiscal});}),/audit-required/);await assert.rejects(call(async tx=>{const old=await tx.get(p);tx.set(p,{...old,revision:old.revision+1,updatedAt:now,fiscal:{mxik:'bad'}});}),/fiscal-data-invalid/);assert.deepEqual(s.db.get(p),s.initial[0]);});
test('scope disallows arbitrary query and preexisting audit overwrite',async()=>{const s=fixture(),scope=fiscalTransactionScope({operation:'apply',batchId:batch,productPaths:s.productPaths});await assert.rejects(s.run(tx=>scope(t=>t.query({limit:1}),tx,marker)),/query-forbidden/);s.db.set(auditPath,{batchId:batch,version:1});await assert.rejects(s.run(tx=>scope(async t=>{await t.get(auditPath);t.set(auditPath,{batchId:batch,version:1});},tx,marker)),/audit-write-forbidden/);});
test('production fiscal capability is default denied before any network call',()=>{const s=fixture();let calls=0;const args={env:{},token:'synthetic',deadline:now+1000,fetcher:()=>{calls++;throw Error('network forbidden');},operation:'apply',batchId:batch,productPaths:s.productPaths};assert.throws(()=>productionFirestoreFiscalRunner(args),/production-fiscal-disabled/);assert.equal(calls,0);});
test('production Writer rechecks ledger existence inside the write transaction before its task',async()=>{
 const s=fixture(),prefix='projects/optovikn99/databases/(default)/documents',calls=[];
 const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_FIRESTORE_CANDIDATE:'disabled',
  N99_PRODUCTION_FISCAL_IMPORT:'enabled',N99_PAYME_MODE:'disabled',N99_PRODUCTION_PAYME:'disabled',
  N99_PAYME_FISCAL:'disabled',N99_PAYME_RECEIPTS:'disabled',N99_PRODUCTION_PAYME_EXPIRY:'disabled',
  N99_PRODUCTION_PAYME_AUTH_PROBE:'disabled',N99_PRODUCTION_CUTOVER_ID:cutoverId,N99_PRODUCTION_SOURCE_SHA256:sourceSha256};
 const fetcher=async(url,init)=>{
  const method=url.split(':').at(-1),body=JSON.parse(init.body);
  assert.equal(url,'https://firestore.googleapis.com/v1/'+prefix+':'+method);
  calls.push(method);
  if(method==='beginTransaction'){
   assert.deepEqual(body.options,{readWrite:{}});
   return Response.json({transaction:'writer'});
  }
  assert.equal(body.transaction,'writer');
  if(method==='batchGet')return Response.json([{found:{name:prefix+'/'+markerPath,fields:{payload:{stringValue:JSON.stringify(marker)}}}}]);
  if(method==='runQuery'){
   assert.deepEqual(body.structuredQuery,{from:[{collectionId:'n99PaymeTransactions'}],select:{fields:[{fieldPath:'__name__'}]},limit:1});
   return Response.json([{document:{name:prefix+'/n99PaymeTransactions/old-record'}}]);
  }
  assert.equal(method,'rollback');
  return Response.json({});
 };
 const run=productionFirestoreFiscalRunner({env,token:'synthetic',clock:()=>now,deadline:now+1000,
  fetcher,operation:'apply',batchId:batch,productPaths:s.productPaths});
 await assert.rejects(run(()=>assert.fail('Writer task must not run')),/production-fiscal-payme-history/);
 assert.deepEqual(calls,['beginTransaction','batchGet','runQuery','rollback']);
});

test('lost apply response reconciles verified commit without writing again',async()=>{const s=fixture(),p=await s.prepare();await executeBackedFiscalOperation(p);const before=structuredClone(s.db);const r=await reconcileFiscalOutcome({readOnlyRun:s.readOnlyRun,operation:p.operation,request:p.request,envelope:p.envelope,key});assert.equal(r.status,'COMMIT_VERIFIED');assert.equal(r.automaticRetryAllowed,false);assert.deepEqual(s.db,before);});
test('unchanged backup is no commit observed, never permission to retry',async()=>{const s=fixture(),p=await s.prepare();const r=await reconcileFiscalOutcome({readOnlyRun:s.readOnlyRun,operation:p.operation,request:p.request,envelope:p.envelope,key});assert.equal(r.status,'NO_COMMIT_OBSERVED');assert.equal(r.automaticRetryAllowed,false);assert.equal(s.db.has(auditPath),false);});
test('changed stock or audit after commit is a conflict',async()=>{for(const change of ['stock','audit']){const s=fixture(),p=await s.prepare();await executeBackedFiscalOperation(p);if(change==='stock')s.db.get(s.productPaths[0]).qoldiq++;else s.db.get(auditPath).operator='different';const r=await reconcileFiscalOutcome({readOnlyRun:s.readOnlyRun,operation:p.operation,request:p.request,envelope:p.envelope,key});assert.equal(r.status,'CONFLICT');assert.equal(r.automaticRetryAllowed,false);}});
test('lost rollback response is reconstructed from the exact rollback backup',async()=>{const s=fixture(),p=await s.prepare(),a=await executeBackedFiscalOperation(p),u=await s.prepare('rollback',a.auditSha256);await executeBackedFiscalOperation(u);const r=await reconcileFiscalOutcome({readOnlyRun:s.readOnlyRun,operation:u.operation,request:u.request,envelope:u.envelope,key});assert.equal(r.status,'COMMIT_VERIFIED');assert.equal(r.productionWrites,0);});
test('read failure remains indeterminate and tampered request is rejected',async()=>{const s=fixture(),p=await s.prepare(),args={readOnlyRun:async()=>{throw Error('read failure');},operation:p.operation,request:p.request,envelope:p.envelope,key};assert.equal((await reconcileFiscalOutcome(args)).status,'INDETERMINATE');p.request.review.products[0].fiscal.packageCode='2';await assert.rejects(reconcileFiscalOutcome(args),/authorization-required/);});

test('legacy payload backup, scoped apply, readback and rollback preserve absent archived',async()=>{const s=fixture();for(const path of s.productPaths)delete s.db.get(path).archived;const p=await s.prepare(),before=openFiscalSnapshot(p.envelope,key,p.request.authorization.backupSha256);assert.ok(before.products.every(x=>!Object.hasOwn(x.value,'archived')));const r=await executeBackedFiscalOperation(p);assert.equal(r.applied,4);assert.equal((await verify(s,p,r)).verified,true);const u=await s.prepare('rollback',r.auditSha256),rr=await executeBackedFiscalOperation(u);assert.equal(rr.rolledBack,4);assert.equal((await verify(s,u,rr)).verified,true);assert.ok(s.productPaths.every(path=>!Object.hasOwn(s.db.get(path),'archived')));});
test('malformed archived flag is rejected by snapshot and scoped write',async()=>{for(const flag of [true,null,0,'false',undefined]){const s=fixture(),p=s.productPaths[0];s.db.get(p).archived=flag;const before=structuredClone(s.db);const scope=fiscalTransactionScope({operation:'apply',batchId:batch,productPaths:s.productPaths});await assert.rejects(s.run(tx=>scope(async t=>{const old=await t.get(p);t.set(p,{...old,fiscal,revision:old.revision+1,updatedAt:now});},tx,marker)),/product-write-forbidden/);if(flag!==true)await assert.rejects(s.prepare(),/invalid-fiscal-backup/);assert.deepEqual(s.db,before);}});
test('legacy fiscal write cannot silently add archived false',async()=>{const s=fixture(),p=s.productPaths[0];delete s.db.get(p).archived;const scope=fiscalTransactionScope({operation:'apply',batchId:batch,productPaths:s.productPaths});await assert.rejects(s.run(tx=>scope(async t=>{const old=await t.get(p);t.set(p,{...old,archived:false,fiscal,revision:old.revision+1,updatedAt:now});},tx,marker)),/business-fields-forbidden/);});

const hashClaim=bytes=>createHash('sha256').update(bytes).digest('hex');
function recoveryFixture(s,p,{denied=false}={}){
 const prefix='projects/optovikn99/databases/(default)/documents';
 const calls=[];
 const doc=(name,value)=>({name,fields:{payload:{stringValue:JSON.stringify(value)}}});
 const intentSha256=p.request.authorization.approvalId+'0'.repeat(32);
 const claimBytes=Buffer.from(JSON.stringify({intentSha256,batchId:batch,operation:p.operation,request:p.request}));
 const token='synthetic-independent-reader';
 const fetcher=async(url,init)=>{
  const method=url.split(':').at(-1);
  calls.push(method);
  assert.equal(url,`https://firestore.googleapis.com/v1/${prefix}:${method}`);
  assert.equal(init.headers.Authorization,`Bearer ${token}`);
  assert.equal(init.redirect,'error');
  const body=JSON.parse(init.body);
  if(method==='beginTransaction'){
   assert.deepEqual(body.options,{readOnly:{}});
   return denied?Response.json({}, {status:403}):Response.json({transaction:'reader'});
  }
  assert.equal(body.transaction,'reader');
  if(method==='batchGet')return Response.json(body.documents.map(name=>{
   const val=s.db.get(name.slice(prefix.length+1));
   return val===undefined?{missing:name}:{found:doc(name,val)};
  }));
  if(method==='runQuery'){
   if(body.structuredQuery.from[0].collectionId==='n99PaymeTransactions')return Response.json([]);
   return Response.json(s.productPaths.map(path=>({document:doc(prefix+'/'+path,s.db.get(path))})));
  }
  assert.equal(method,'rollback');
  return Response.json({});
 };
 const clock=()=>now+60000; // Recovery also works after the execution lease has expired.
 return {calls,args:{claimBytes,expectedClaimSha256:hashClaim(claimBytes),envelope:p.envelope,key,token,deadline:clock()+45000,clock,fetcher}};
}

test('independent Reader recovers committed apply and rollback from the original claims',async()=>{
 const s=fixture(),apply=await s.prepare();
 const result=await executeBackedFiscalOperation(apply);
 const rollback=await s.prepare('rollback',result.auditSha256);
 for(const p of [apply,rollback]){
  if(p===rollback)await executeBackedFiscalOperation(rollback);
  const {calls,args}=recoveryFixture(s,p),before=structuredClone(s.db);
  const report=await reconcileReaderAttempt(args);
  assert.equal(report.status,'COMMIT_VERIFIED');
  assert.equal(report.operation,p.operation);
  assert.equal(report.productionAuthorized,false);
  assert.equal(report.productionWrites,0);
  assert.equal(report.automaticRetryAllowed,false);
  assert.doesNotMatch(JSON.stringify(report),/synthetic|n99Categories|approvalId/);
  assert.deepEqual(calls,['beginTransaction','runQuery','batchGet','batchGet','batchGet','runQuery','rollback']);
  assert.deepEqual(s.db,before);
 }
});

test('Reader preserves no-commit, conflict and indeterminate results without permitting replay',async()=>{
 const s=fixture(),p=await s.prepare();
 const check=async(status,options)=>{
  const {args,calls}=recoveryFixture(s,p,options);
  const report=await reconcileReaderAttempt(args);
  assert.equal(report.status,status);
  assert.equal(report.automaticRetryAllowed,false);
  assert.ok(!calls.includes('commit'));
 };
 await check('NO_COMMIT_OBSERVED');
 s.db.get(s.productPaths[0]).qoldiq++;
 await check('CONFLICT');
 await check('INDETERMINATE',{denied:true});
});

test('Reader rejects altered claim, wrong binding and wrong envelope before opening Firestore',async()=>{
 const s=fixture(),p=await s.prepare(),{args,calls}=recoveryFixture(s,p);
 await assert.rejects(reconcileReaderAttempt({...args,claimBytes:Buffer.concat([args.claimBytes,Buffer.from(' ')])}));
 const claimBytes=Buffer.from(JSON.stringify({...JSON.parse(args.claimBytes),intentSha256:'3'.repeat(64)}));
 await assert.rejects(reconcileReaderAttempt({...args,claimBytes,expectedClaimSha256:hashClaim(claimBytes)}));
 await assert.rejects(reconcileReaderAttempt({...args,envelope:Buffer.alloc(64)}));
 assert.deepEqual(calls,[]);
});
