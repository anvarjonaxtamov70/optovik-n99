// Offline joint fiscal/catalog and migration review. Never authorizes a live write.
import {createHash} from 'node:crypto';
import {openBackup} from './backup-crypto.mjs';
import {verifyRestore} from './restore-integrity.mjs';
import {planFirestoreImport} from '../backend/firestore-migration.mjs';
import {buildProductionImport} from './production-firestore-import.mjs';
import {auditFiscalCatalog} from '../backend/payme-fiscal-audit.mjs';
import {planFiscalAssignments} from '../backend/fiscal-template-planner.mjs';
const safeErrors=new Set(['unreviewed-exclusions','unreviewed-shop-fields','legacy-payme-order','migration-size-limit']);
export function reviewProductionReadiness(envelope,key,manifest){
 const {bytes}=openBackup(envelope,key);
 try{
  const root=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  const backup=verifyRestore(root),fiscal=auditFiscalCatalog(root);
  const active=new Set();let zeroStockActive=0,legacyPaymeOrders=0;
  for(const [cat,group] of Object.entries(root.tovarlar))for(const [id,p] of Object.entries(group)){
   if(p.archived===true)continue;
   active.add(JSON.stringify([cat,id]));
   if(p.qoldiq===0)zeroStockActive++;
  }
  for(const group of Object.values(root.orders??{}))for(const o of Object.values(group))if(o.tolov==='payme')legacyPaymeOrders++;
  const blockers=[];
  if(!fiscal.formatReady)blockers.push('catalog-fiscal-format-incomplete');
  let classification={provided:false,covered:0,uncovered:active.size,planSafe:false};
  if(manifest!==undefined){
   try{
    const p=planFiscalAssignments(root,manifest);
    const covered=manifest.assignments.filter(a=>active.has(JSON.stringify([a.cat,a.id]))).length;
    classification={provided:true,covered,uncovered:active.size-covered,planSafe:p.safe,summary:p.summary};
    if(!p.safe||covered!==active.size)blockers.push('classification-plan-incomplete-or-conflicting');
   }catch{blockers.push('classification-manifest-invalid');}
  }else blockers.push('classification-review-manifest-missing');
  let migration={planValid:false,plannedDocuments:null,totalWrites:null,commitBytes:null};
  try{
   const plan=planFirestoreImport(root);
   migration.plannedDocuments=plan.counts.documents;
   migration.totalWrites=plan.counts.documents+1;
   if(migration.totalWrites>500)blockers.push('migration-write-capacity-exceeded');
   const built=buildProductionImport(bytes);
   migration={...migration,planValid:true,commitBytes:Buffer.byteLength(built.body)};
  }catch(e){blockers.push(safeErrors.has(e.message)?e.message:'migration-plan-refused');}
  // These are hard external gates, not inferred from a local snapshot or reference string.
  return {sourceSha256:createHash('sha256').update(bytes).digest('hex'),backupIntegrity:true,backup:{products:backup.products,orders:backup.orders,linked:backup.linked},fiscal:{...fiscal,zeroStockActive},classification,legacyPaymeOrders,migration,offlineReviewPassed:blockers.length===0,blockers,externalGates:['source-project-and-freshness','merchant-accountant-classification-approval','provider-fiscal-mapping-and-rehearsal','writer-freeze-and-owner-approval','target-empty-rules-indexes-iam','auth-media-and-recovery','production-cutover-and-payment-approval'],productionReady:false,productionWrites:0};
 }finally{bytes.fill(0);}
}
