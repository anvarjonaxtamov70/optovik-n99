import test from 'node:test';
import assert from 'node:assert/strict';
import {applyFiscalImport as apply,rollbackFiscalImport as rollback,fiscalDigest} from '../backend/production-fiscal-import.mjs';
const batchId='b'.repeat(32),now=1700000000000,cutoverId='c'.repeat(32),sourceSha256='d'.repeat(64);
const marker='n99Settings/dataset',audit='n99FiscalImports/'+batchId;
function setup(){
 const db=new Map([[marker,{kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId,sourceSha256,documents:5}]]);
 const products=[];
 for(let i=0;i<5;i++){
  const cat='synthetic',id='item-'+i,expectedName='Synthetic '+i,article='SYN-'+i;
  db.set('n99Categories/'+cat+'/products/'+id,{nomi:expectedName,artikul:article,birlik:'dona',archived:false,revision:i,narxi:100+i,qoldiq:i,updatedAt:now-1,...(i===1?{fiscal:null}:{})});
  products.push({cat,id,expectedName,expectedRevision:i,article,unit:'dona',catalogEvidenceRef:'synthetic',reviewed:true,fiscal:{mxik:'00000000000000001',packageCode:'1',vatPercent:0}});
 }
 const review={version:1,project:'optovikn99',catalogSourceRef:'synthetic catalog',accountantApprovalRef:'synthetic review only',products};
 function auth(operation,subjectSha256){return {operation,batchId,subjectSha256,cutoverId,sourceSha256,backupSha256:'e'.repeat(64),approvalId:(operation==='apply'?'a':'f').repeat(32),operator:'operator',reviewer:'reviewer',expiresAt:now+10000,maintenanceVerified:true,paymentNeverActivated:true};}
 let failCommit=false;
 const run=async task=>{const staged=new Map();const read=()=>assert.equal(staged.size,0,'read after write');const result=await task({get:async p=>{read();return structuredClone(db.get(p)??null);},query:async q=>{read();assert.equal(q.limit,21);return [...db].filter(([p,v])=>p.includes('/products/')&&v.archived===false).slice(0,21).map(([path,value])=>({path,value:structuredClone(value)}));},set:(p,v)=>staged.set(p,structuredClone(v))});if(failCommit)throw Error('synthetic commit failure');for(const [p,v] of staged)db.set(p,v);return result;};
 const request=()=>({batchId,review,authorization:auth('apply',fiscalDigest(review)),now});
 const undo=digest=>({batchId,auditSha256:digest,authorization:auth('rollback',digest),now:now+1});
 const path=i=>'n99Categories/synthetic/products/item-'+i;
 return {db,review,run,request,undo,path,failCommit:()=>{failCommit=true;}};
}
test('atomic five-product import preserves price and stock and records audit',async()=>{const s=setup();const r=await apply(s.run,s.request());assert.equal(r.applied,5);assert.equal(r.auditSha256,fiscalDigest(s.db.get(audit)));for(let i=0;i<5;i++){const p=s.db.get(s.path(i));assert.equal(p.revision,i+1);assert.equal(p.qoldiq,i);assert.equal(p.narxi,100+i);assert.deepEqual(p.fiscal,s.review.products[i].fiscal);}});
test('same approved batch is idempotent; changed review is blocked',async()=>{const s=setup();await apply(s.run,s.request());assert.equal((await apply(s.run,s.request())).replayed,true);s.review.products[0].fiscal.packageCode='2';await assert.rejects(apply(s.run,s.request()),/batch-conflict/);assert.equal(s.db.get(s.path(0)).revision,1);});
test('one stale product blocks all writes',async()=>{const s=setup();s.db.get(s.path(4)).revision++;const before=structuredClone(s.db);await assert.rejects(apply(s.run,s.request()),/review-blocked/);assert.deepEqual(s.db,before);});
test('unreviewed item and invalid fiscal data block entire batch',async()=>{const s=setup();s.review.products[3].reviewed=false;await assert.rejects(apply(s.run,s.request()),/review-blocked/);s.review.products[3].reviewed=true;s.review.products[3].fiscal.vatPercent=null;await assert.rejects(apply(s.run,s.request()),/review-blocked/);assert.equal(s.db.has(audit),false);});
test('missing approval, same actors, expired or mismatched digest refused',async()=>{const s=setup();for(const patch of [{maintenanceVerified:false},{reviewer:'operator'},{expiresAt:now-1},{subjectSha256:'0'.repeat(64)},{paymentNeverActivated:false}]){const req=s.request();Object.assign(req.authorization,patch);await assert.rejects(apply(s.run,req),/authorization-required/);}assert.equal(s.db.has(audit),false);});
test('staging, unfrozen or payment marker blocks import',async()=>{for(const patch of [{kind:'synthetic'},{legacyWritesFrozen:false},{payme:{state:'active'}}]){const s=setup();Object.assign(s.db.get(marker),patch);await assert.rejects(apply(s.run,s.request()),/cash-only-required/);assert.equal(s.db.has(audit),false);}});
test('unexpected sixth active product blocks reviewed scope',async()=>{const s=setup();s.db.set(s.path(5),{...s.db.get(s.path(4)),artikul:'NEW',nomi:'New'});await assert.rejects(apply(s.run,s.request()));assert.equal(s.db.has(audit),false);});
test('simulated commit failure leaves all products and audit unchanged',async()=>{const s=setup(),before=structuredClone(s.db);s.failCommit();await assert.rejects(apply(s.run,s.request()),/commit failure/);assert.deepEqual(s.db,before);});
test('rollback restores only prior fiscal presence, advances revisions and is idempotent',async()=>{const s=setup();const r=await apply(s.run,s.request());const u=s.undo(r.auditSha256);assert.equal((await rollback(s.run,u)).rolledBack,5);for(let i=0;i<5;i++){const p=s.db.get(s.path(i));assert.equal(p.revision,i+2);assert.equal(p.qoldiq,i);assert.equal(p.narxi,100+i);if(i===1)assert.equal(p.fiscal,null);else assert.equal(Object.hasOwn(p,'fiscal'),false);}assert.equal((await rollback(s.run,u)).replayed,true);await assert.rejects(apply(s.run,s.request()),/rolled-back/);});
test('rollback refuses even unversioned product modification and changes nothing',async()=>{const s=setup();const r=await apply(s.run,s.request());s.db.get(s.path(4)).qoldiq++;const before=structuredClone(s.db);await assert.rejects(rollback(s.run,s.undo(r.auditSha256)),/product-changed/);assert.deepEqual(s.db,before);});
test('rollback refuses tampered audit and reused apply approval',async()=>{const s=setup();const r=await apply(s.run,s.request());const u=s.undo(r.auditSha256);u.authorization.approvalId=s.request().authorization.approvalId;await assert.rejects(rollback(s.run,u),/audit-conflict/);s.db.get(audit).changes[0].previousFiscal='null';await assert.rejects(rollback(s.run,s.undo(r.auditSha256)),/audit-conflict/);});
test('pre-existing matching metadata is not rewritten or removed by rollback',async()=>{const s=setup();s.db.get(s.path(2)).fiscal=s.review.products[2].fiscal;const before=structuredClone(s.db.get(s.path(2)));const r=await apply(s.run,s.request());assert.equal(r.applied,4);await rollback(s.run,s.undo(r.auditSha256));assert.deepEqual(s.db.get(s.path(2)),before);});
