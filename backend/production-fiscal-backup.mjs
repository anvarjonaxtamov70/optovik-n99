// Node-only offline backup and independently verified readback. Never imported by a Worker.
import {randomBytes,createCipheriv,createDecipheriv,createHash} from 'node:crypto';
import {fiscalDigest,applyFiscalImport,rollbackFiscalImport} from './production-fiscal-import.mjs';
import {assertNoPaymeHistory,fiscalTransactionScope} from './firestore-rest.mjs';
import {validateProductFiscal} from './payme-fiscal.mjs';
const markerPath='n99Settings/dataset',magic=Buffer.from('N99FISCAL1'),max=8*1024*1024;
const id=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const ok=(v,msg='invalid-fiscal-backup')=>{if(!v)throw Error(msg);};
const query={from:[{collectionId:'products',allDescendants:true}],where:{fieldFilter:{field:{fieldPath:'archived'},op:'EQUAL',value:{booleanValue:false}}},orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:21};
const auditPath=b=>'n99FiscalImports/'+b,undoPath=b=>'n99FiscalRollbacks/'+b;
const envelopeHash=b=>createHash('sha256').update(b).digest('hex');
function validate(s){
 ok(s?.format==='n99-fiscal-snapshot-v1'&&id(s.batchId)&&s.marker?.kind==='production'&&s.marker.version===1&&s.marker.state==='active'&&s.marker.authority==='firestore'&&s.marker.legacyWritesFrozen===true&&s.marker.payme===undefined&&id(s.marker.cutoverId)&&/^[a-f0-9]{64}$/.test(s.marker.sourceSha256??'')&&Array.isArray(s.products)&&s.products.length>=1&&s.products.length<=20&&Object.hasOwn(s,'audit')&&Object.hasOwn(s,'rollback'));
 const seen=new Set();
 for(const p of s.products){ok(typeof p.path==='string'&&/^n99Categories\/[^/]+\/products\/[^/]+$/.test(p.path)&&!seen.has(p.path)&&p.value!==null&&typeof p.value==='object'&&!Array.isArray(p.value)&&(p.value.archived===false||!Object.hasOwn(p.value,'archived'))&&Number.isSafeInteger(p.value.revision)&&p.value.revision>=0);seen.add(p.path);}
 return s;
}
async function capture(tx,batchId){
 const marker=await tx.get(markerPath),audit=await tx.get(auditPath(batchId)),rollback=await tx.get(undoPath(batchId)),products=await tx.query(query);
 return validate({format:'n99-fiscal-snapshot-v1',batchId,marker,audit,rollback,products});
}
export async function captureFiscalSnapshot(readOnlyRun,batchId){
 ok(id(batchId));
 return readOnlyRun(async tx=>{
  await assertNoPaymeHistory(tx);
  return capture(tx,batchId);
 },{readOnly:true});
}
export function sealFiscalSnapshot(snapshot,key){
 validate(snapshot);ok(Buffer.isBuffer(key)&&key.length===32);
 const data=Buffer.from(JSON.stringify(snapshot));ok(data.length<=max);
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(magic);
 const ciphertext=Buffer.concat([cipher.update(data),cipher.final()]);
 const envelope=Buffer.concat([magic,nonce,cipher.getAuthTag(),ciphertext]);
 return {envelope,sha256:envelopeHash(envelope)};
}
export function openFiscalSnapshot(envelope,key,expectedSha256){
 const n=magic.length;ok(Buffer.isBuffer(envelope)&&envelope.length>n+28&&envelope.length<=max+n+28&&envelope.subarray(0,n).equals(magic)&&Buffer.isBuffer(key)&&key.length===32&&envelopeHash(envelope)===expectedSha256);
 const decipher=createDecipheriv('aes-256-gcm',key,envelope.subarray(n,n+12));decipher.setAAD(magic);decipher.setAuthTag(envelope.subarray(n+12,n+28));
 return validate(JSON.parse(Buffer.concat([decipher.update(envelope.subarray(n+28)),decipher.final()]).toString('utf8')));
}
const same=(a,b)=>fiscalDigest(a)===fiscalDigest(b);
// A trusted caller supplies preverified operator context and narrowly scoped runner.
// Compare the entire backup inside the same transaction, not only revisions.
export async function executeBackedFiscalOperation({run,operation,request,envelope,key}){
 const a=request?.authorization,backup=openFiscalSnapshot(envelope,key,a?.backupSha256);
 ok(backup.batchId===request.batchId&&backup.marker.cutoverId===a.cutoverId&&backup.marker.sourceSha256===a.sourceSha256,'fiscal-backup-scope');
 ok(operation==='apply'?backup.audit===null&&backup.rollback===null:operation==='rollback'&&backup.audit!==null&&backup.rollback===null,'fiscal-backup-state');
 const scope=fiscalTransactionScope({operation,batchId:request.batchId,productPaths:backup.products.map(p=>p.path),governance:a.governance});
 const guarded=task=>run(async tx=>{
  const live=await capture(tx,request.batchId);
  ok(same(live,backup),'fiscal-backup-stale');
  return scope(task,tx,live.marker);
 });
 return operation==='apply'?applyFiscalImport(guarded,request):rollbackFiscalImport(guarded,request);
}
// Read-only independent post-operation verification. Reports mismatch, never retries writes.
export async function verifyFiscalReadback({readOnlyRun,operation,batchId,envelope,key,backupSha256,result}){
 const before=openFiscalSnapshot(envelope,key,backupSha256),after=await captureFiscalSnapshot(readOnlyRun,batchId);
 ok(before.batchId===batchId&&same(before.marker,after.marker)&&before.products.length===after.products.length,'fiscal-readback-mismatch');
 const record=after.audit;
 ok(record?.batchId===batchId&&(record.version===1&&!Object.hasOwn(record,'governance')||record.version===2&&record.governance==='single-owner-v2'&&record.reviewer===null)&&Array.isArray(record.changes)&&record.changes.length<=20,'fiscal-readback-mismatch');
 const byPath=new Map(after.products.map(p=>[p.path,p.value])),changes=new Map(record.changes.map(c=>['n99Categories/'+encodeURIComponent(c.cat)+'/products/'+encodeURIComponent(c.id),c]));
 ok(changes.size===record.changes.length,'fiscal-readback-mismatch');
 if(operation==='apply'){
  ok(before.audit===null&&after.rollback===null&&record.backupSha256===backupSha256&&fiscalDigest(record)===result.auditSha256&&record.changes.length===result.applied,'fiscal-readback-mismatch');
 }else{
  ok(operation==='rollback'&&same(before.audit,record)&&before.rollback===null&&after.rollback?.auditSha256===fiscalDigest(record)&&after.rollback.backupSha256===backupSha256&&after.rollback.count===result.rolledBack&&record.changes.length===result.rolledBack,'fiscal-readback-mismatch');
 }
 for(const p of before.products){
  const current=byPath.get(p.path),change=changes.get(p.path);
  ok(current,'fiscal-readback-mismatch');
  if(!change){ok(same(current,p.value),'fiscal-readback-mismatch');continue;}
  validateProductFiscal(change.fiscal);
  const expected={...p.value,revision:p.value.revision+1,updatedAt:operation==='apply'?record.at:after.rollback.at};
  if(operation==='apply'){expected.fiscal=change.fiscal;ok(change.beforeRevision===p.value.revision&&change.afterRevision===expected.revision&&fiscalDigest(expected)===change.afterSha256,'fiscal-readback-mismatch');}
  else{ok(fiscalDigest(p.value)===change.afterSha256,'fiscal-readback-mismatch');if(change.previousFiscal==='null')expected.fiscal=null;else if(change.previousFiscal==='absent')delete expected.fiscal;else ok(false);}
  ok(same(current,expected),'fiscal-readback-mismatch');
  changes.delete(p.path);
 }
 ok(changes.size===0,'fiscal-readback-mismatch');
 return {verified:true,products:before.products.length,changed:record.changes.length,operation};
}

// Reconcile a lost commit response using the exact original request and backup.
// Rebuild the expected transaction only in memory, then compare one independent
// read-only snapshot. Never grant retry permission, even if no commit is observed.
export async function reconcileFiscalOutcome({readOnlyRun,operation,request,envelope,key}){
 const a=request?.authorization;
 ok(['apply','rollback'].includes(operation)&&a?.operation===operation,'fiscal-reconciliation-input');
 const backup=openFiscalSnapshot(envelope,key,a.backupSha256);
 ok(backup.batchId===request.batchId,'fiscal-reconciliation-input');
 const docs=new Map([[markerPath,structuredClone(backup.marker)],[auditPath(backup.batchId),structuredClone(backup.audit)],[undoPath(backup.batchId),structuredClone(backup.rollback)],...backup.products.map(p=>[p.path,structuredClone(p.value)])]);
 const memoryRun=async task=>{
  const staged=new Map();
  const result=await task({
   get:async p=>{ok(!staged.size&&docs.has(p),'fiscal-reconciliation-path');return structuredClone(docs.get(p));},
   query:async q=>{ok(!staged.size&&same(q,query),'fiscal-reconciliation-query');return backup.products.map(p=>({path:p.path,value:structuredClone(docs.get(p.path))}));},
   set:(p,v)=>{ok(docs.has(p),'fiscal-reconciliation-path');staged.set(p,structuredClone(v));}
  });
  for(const [p,v] of staged)docs.set(p,v);
  return result;
 };
 // Historical request time is intentional: this reconstructs expected effects,
 // not current authorization. Expiration never grants permission to write.
 await executeBackedFiscalOperation({run:memoryRun,operation,request,envelope,key});
 const expected={...backup,marker:docs.get(markerPath),audit:docs.get(auditPath(backup.batchId)),rollback:docs.get(undoPath(backup.batchId)),products:backup.products.map(p=>({path:p.path,value:docs.get(p.path)}))};
 let status='INDETERMINATE';
 try{
  const current=await captureFiscalSnapshot(readOnlyRun,backup.batchId);
  if(same(current,expected))status='COMMIT_VERIFIED';
  else if(same(current,backup))status='NO_COMMIT_OBSERVED';
  else status='CONFLICT';
 }catch{/* read failure is not proof of a failed commit */}
 return {status,operation,automaticRetryAllowed:false,productionAuthorized:false,productionWrites:0};
}
