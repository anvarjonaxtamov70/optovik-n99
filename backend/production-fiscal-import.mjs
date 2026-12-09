// Dormant server-side transaction core. No HTTP route, credentials, live runner or flag.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {reviewProductionFiscalCatalog} from './production-fiscal-review.mjs';
import {validateProductFiscal} from './payme-fiscal.mjs';
import {paths} from './firestore-orders.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const id=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const str=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=160;
const time=v=>Number.isSafeInteger(v)&&v>0;
const ok=(v,reason='invalid-fiscal-import')=>{if(!v)throw Object.assign(Error(reason),{status:409});};
function canonical(v){
 if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
 if(rec(v))return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
 const s=JSON.stringify(v);ok(typeof s==='string');return s;
}
export const fiscalDigest=v=>createHash('sha256').update(canonical(v)).digest('hex');
const auditPath=b=>'n99FiscalImports/'+b;
const rollbackPath=b=>'n99FiscalRollbacks/'+b;
const query={from:[{collectionId:'products',allDescendants:true}],where:{fieldFilter:{field:{fieldPath:'archived'},op:'EQUAL',value:{booleanValue:false}}},orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:21};
// This is an injected trusted operator context contract, NOT authentication.
// Future wiring must independently verify backup, approval and maintenance lock.
function guardAuth(a,operation,batch,subject,now){
 const single=a?.governance==='single-owner-v2';
 ok(exact(a,[...(single?['governance']:[]),'operation','batchId','subjectSha256','cutoverId','sourceSha256','backupSha256','approvalId','operator','reviewer','expiresAt','maintenanceVerified','paymentNeverActivated'])&&a.operation===operation&&a.batchId===batch&&id(batch)&&sha(subject)&&a.subjectSha256===subject&&id(a.cutoverId)&&sha(a.sourceSha256)&&sha(a.backupSha256)&&id(a.approvalId)&&str(a.operator)&&(single?a.reviewer===null:str(a.reviewer)&&a.operator!==a.reviewer)&&time(now)&&time(a.expiresAt)&&a.expiresAt>=now&&a.expiresAt-now<=900000&&a.maintenanceVerified===true&&a.paymentNeverActivated===true,'fiscal-authorization-required');
}
async function guardDataset(tx,a){
 const m=await tx.get(paths.dataset);
 ok(m?.kind==='production'&&m.version===1&&m.state==='active'&&m.authority==='firestore'&&m.legacyWritesFrozen===true&&m.cutoverId===a.cutoverId&&m.sourceSha256===a.sourceSha256&&Number.isSafeInteger(m.documents)&&m.documents>0&&m.payme===undefined,'fiscal-cash-only-required');
}
function validProduct(p,now){
 return rec(p)&&(p.archived===false||!Object.hasOwn(p,'archived'))&&Number.isSafeInteger(p.revision)&&p.revision>=0&&p.revision<Number.MAX_SAFE_INTEGER-1&&Number.isSafeInteger(p.narxi)&&p.narxi>=0&&p.narxi<=1000000000&&Number.isSafeInteger(p.qoldiq)&&p.qoldiq>=0&&p.qoldiq<=1000000&&(p.updatedAt===undefined||(time(p.updatedAt)&&p.updatedAt<=now));
}
function row(r){
 const parts=r.path.split('/');
 ok(parts.length===4&&parts[0]==='n99Categories'&&parts[2]==='products','invalid-product-path');
 const cat=decodeURIComponent(parts[1]),id=decodeURIComponent(parts[3]);ok(paths.product(cat,id)===r.path,'invalid-product-path');
 return {cat,id,data:r.value};
}
export async function applyFiscalImport(run,{batchId,review,authorization:a,now}){
 const digest=fiscalDigest(review);guardAuth(a,'apply',batchId,digest,now);
 return run(async tx=>{
  await guardDataset(tx,a);
  const existing=await tx.get(auditPath(batchId)), rollback=await tx.get(rollbackPath(batchId));
  ok(rollback===null,'fiscal-batch-rolled-back');
  if(existing!==null){
   ok(existing.version===(a.governance?2:1)&&existing.governance===a.governance&&existing.batchId===batchId&&existing.reviewSha256===digest&&existing.approvalId===a.approvalId&&existing.operator===a.operator&&existing.reviewer===a.reviewer&&existing.backupSha256===a.backupSha256&&existing.cutoverId===a.cutoverId&&Array.isArray(existing.changes)&&existing.changes.length<=20,'fiscal-batch-conflict');
   return {applied:existing.changes.length,auditSha256:fiscalDigest(existing),replayed:true};
  }
  const rows=await tx.query(query);
  ok(Array.isArray(rows)&&rows.length>=1&&rows.length<=20,'fiscal-catalog-scope');
  const items=rows.map(row);
  ok(items.every(r=>validProduct(r.data,now)),'invalid-fiscal-product');
  const plan=reviewProductionFiscalCatalog({items,next:null},review);
  ok(plan.ready,'fiscal-review-blocked');
  const products=new Map(items.map(r=>[paths.product(r.cat,r.id),r.data]));
  const writes=plan.patches.map(p=>{
   const path=paths.product(p.cat,p.id),before=products.get(path);
   ok(before.fiscal===undefined||before.fiscal===null,'fiscal-existing-conflict');
   const after={...before,fiscal:p.patch.fiscal,revision:before.revision+1,updatedAt:now};
   return {path,after,change:{cat:p.cat,id:p.id,previousFiscal:before.fiscal===null?'null':'absent',beforeRevision:before.revision,afterRevision:after.revision,afterSha256:fiscalDigest(after),fiscal:after.fiscal}};
  });
  const record={version:a.governance?2:1,...(a.governance?{governance:a.governance}:{}),batchId,reviewSha256:digest,cutoverId:a.cutoverId,backupSha256:a.backupSha256,approvalId:a.approvalId,operator:a.operator,reviewer:a.reviewer,accountantApprovalRef:review.accountantApprovalRef,catalogSourceRef:review.catalogSourceRef,at:now,changes:writes.map(w=>w.change)};
  for(const w of writes)tx.set(w.path,w.after);
  tx.set(auditPath(batchId),record);
  return {applied:writes.length,auditSha256:fiscalDigest(record),replayed:false};
 });
}
export async function rollbackFiscalImport(run,{batchId,auditSha256,authorization:a,now}){
 guardAuth(a,'rollback',batchId,auditSha256,now);
 return run(async tx=>{
  await guardDataset(tx,a);
  const record=await tx.get(auditPath(batchId)), prior=await tx.get(rollbackPath(batchId));
  ok(rec(record)&&record.version===(a.governance?2:1)&&record.governance===a.governance&&record.batchId===batchId&&record.cutoverId===a.cutoverId&&fiscalDigest(record)===auditSha256&&time(record.at)&&now>=record.at&&id(record.approvalId)&&a.approvalId!==record.approvalId&&Array.isArray(record.changes)&&record.changes.length<=20,'fiscal-rollback-audit-conflict');
  if(prior!==null){
   ok(prior.version===(a.governance?2:1)&&prior.governance===a.governance&&prior.auditSha256===auditSha256&&prior.approvalId===a.approvalId&&prior.operator===a.operator&&prior.reviewer===a.reviewer&&prior.backupSha256===a.backupSha256&&prior.count===record.changes.length,'fiscal-rollback-conflict');
   return {rolledBack:prior.count,replayed:true};
  }
  const seen=new Set(),writes=[];
  for(const c of record.changes){
   ok(exact(c,['cat','id','previousFiscal','beforeRevision','afterRevision','afterSha256','fiscal'])&&['absent','null'].includes(c.previousFiscal)&&Number.isSafeInteger(c.beforeRevision)&&c.beforeRevision>=0&&c.afterRevision===c.beforeRevision+1&&sha(c.afterSha256),'invalid-fiscal-audit');
   validateProductFiscal(c.fiscal);
   const path=paths.product(c.cat,c.id);ok(!seen.has(path),'invalid-fiscal-audit');seen.add(path);
   const current=await tx.get(path);
   ok(validProduct(current,now)&&current.revision===c.afterRevision&&equal(current.fiscal,c.fiscal)&&fiscalDigest(current)===c.afterSha256,'fiscal-rollback-product-changed');
   const next={...current,revision:current.revision+1,updatedAt:now};
   if(c.previousFiscal==='null')next.fiscal=null;else delete next.fiscal;
   writes.push({path,next});
  }
  for(const w of writes)tx.set(w.path,w.next);
  tx.set(rollbackPath(batchId),{version:a.governance?2:1,...(a.governance?{governance:a.governance}:{}),batchId,auditSha256,approvalId:a.approvalId,operator:a.operator,reviewer:a.reviewer,backupSha256:a.backupSha256,at:now,count:writes.length});
  return {rolledBack:writes.length,replayed:false};
 });
}
