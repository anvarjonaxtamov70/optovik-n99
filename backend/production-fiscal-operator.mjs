// Node-only fiscal operator. Never import into a Worker, route or client.
// The runtime is an independently installed trusted control plane, NOT request data.
// No default runtime, credential acquisition, IAM grants or live CLI are provided.
import {createHash} from 'node:crypto';
import {reviewFiscalReadiness,SINGLE_OWNER} from './production-fiscal-readiness-gate.mjs';
import {fiscalDigest} from './production-fiscal-import.mjs';
import {openFiscalSnapshot,executeBackedFiscalOperation,verifyFiscalReadback,reconcileFiscalOutcome} from './production-fiscal-backup.mjs';
import {productionFirestoreReadOnlyRunner,productionFirestoreFiscalRunner} from './firestore-rest.mjs';

const ok=(v,reason)=>{if(!v)throw Error(reason);};
const hash=b=>createHash('sha256').update(b).digest('hex');
const copy=v=>structuredClone(v);
const identity=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=160;
const methods=['loadTrust','authorize','confirmCurrent','credential','claimAttempt','recordOutcome'];

function checkCredential(c,principal,digest,deadline){
 ok(c?.principal===principal&&c.intentSha256===digest&&typeof c.token==='string'&&c.token.length>0&&Number.isSafeInteger(c.expiresAt)&&c.expiresAt>=deadline,'fiscal-credential-binding');
 return c.token;
}

// These are process-local capability parameters, never Cloudflare/Firebase flags.
function writerEnv(intent){
 return {
  FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_FIRESTORE_CANDIDATE:'disabled',
  N99_PRODUCTION_FISCAL_IMPORT:'enabled',N99_PAYME_MODE:'disabled',N99_PRODUCTION_PAYME:'disabled',
  N99_PAYME_FISCAL:'disabled',N99_PAYME_RECEIPTS:'disabled',N99_PRODUCTION_PAYME_EXPIRY:'disabled',
  N99_PRODUCTION_PAYME_AUTH_PROBE:'disabled',N99_PRODUCTION_CUTOVER_ID:intent.cutoverId,
  N99_PRODUCTION_SOURCE_SHA256:intent.sourceSha256
 };
}

export function createFiscalOperator(runtime,{
 clock=Date.now,makeReader=productionFirestoreReadOnlyRunner,makeWriter=productionFirestoreFiscalRunner
}={}){
 ok(runtime&&methods.every(k=>typeof runtime[k]==='function'),'trusted-fiscal-runtime-required');
 // Runner injection is for isolated tests only. A live host must use the defaults.
 return async function execute(input){
  ok(Buffer.isBuffer(input?.envelope)&&input.envelope.length<=8*1024*1024+64&&Buffer.isBuffer(input.key)&&input.key.length===32,'fiscal-operator-input');
  const {intent,effectiveIam,evidence,approvals,review,auditSha256}=copy({
   intent:input.intent,effectiveIam:input.effectiveIam,evidence:input.evidence,approvals:input.approvals,
   review:input.review,auditSha256:input.auditSha256
  });
  const key=Buffer.from(input.key),envelope=Buffer.from(input.envelope);
  try{
   const digest=fiscalDigest(intent);
   // loadTrust obtains independently pinned public keys and actual evidence bytes.
   const trust=await runtime.loadTrust(digest);
   ok(trust?.commit===intent.commit,'fiscal-source-commit-mismatch');
   const gate=reviewFiscalReadiness({intent,effectiveIam,evidence,approvals,trustedKeys:trust.trustedKeys,now:clock(),governance:trust.governance});
   ok(gate.offlineEvidenceReady&&gate.intentSha256===digest,'fiscal-evidence-blocked');
   for(const [name,sha] of Object.entries(evidence)){
    const bytes=trust.evidenceDocuments?.[name];
    ok(Buffer.isBuffer(bytes)&&hash(bytes)===sha,'fiscal-evidence-document-mismatch');
   }
   const operation=intent.operation;
   ok(operation==='apply'?review!==undefined&&auditSha256===undefined&&fiscalDigest(review)===intent.reviewSha256:
    review===undefined&&auditSha256===intent.reviewSha256,'fiscal-subject-mismatch');
   const backup=openFiscalSnapshot(envelope,key,intent.backupSha256);
   ok(backup.batchId===intent.batchId&&backup.marker.cutoverId===intent.cutoverId&&backup.marker.sourceSha256===intent.sourceSha256,'fiscal-backup-binding');
   const grant=copy(await runtime.authorize({intent:copy(intent),intentSha256:digest}));
   const single=trust.governance===SINGLE_OWNER;
   const reviewer=single?null:trust.trustedKeys.securityReviewer.identity;
   ok(grant?.intentSha256===digest&&grant.project===intent.project&&grant.commit===intent.commit&&
    identity(grant.operator)&&(single?grant.version===2&&grant.operator===trust.trustedKeys.owner.identity:grant.version!==2&&grant.operator!==reviewer)&&grant.readerPrincipal===effectiveIam.reader.principal&&
    grant.writerPrincipal===effectiveIam.writer.principal&&grant.ownerExecutionApproved===true&&
    grant.effectiveIamVerified===true&&grant.fullBackupVerified===true&&grant.maintenanceVerified===true&&
    grant.paymentNeverActivated===true&&Number.isSafeInteger(grant.expiresAt)&&grant.expiresAt<=intent.expiresAt&&
    grant.expiresAt>clock(),'fiscal-live-authorization-required');
   const now=clock(),deadline=Math.min(grant.expiresAt,now+60000);
   ok(Number.isSafeInteger(now)&&deadline>now,'fiscal-authorization-expired');
   const request={batchId:intent.batchId,now,authorization:{
    operation,batchId:intent.batchId,subjectSha256:intent.reviewSha256,cutoverId:intent.cutoverId,
    sourceSha256:intent.sourceSha256,backupSha256:intent.backupSha256,approvalId:digest.slice(0,32),
    operator:grant.operator,reviewer,...(single?{governance:SINGLE_OWNER}:{}),expiresAt:grant.expiresAt,maintenanceVerified:true,paymentNeverActivated:true
   },...(operation==='apply'?{review}:{auditSha256})};
   const credential=async(role,principal)=>{
    const c=await runtime.credential({role,principal,intentSha256:digest,deadline});
    return checkCredential(c,principal,digest,deadline);
   };
   const assertCurrent=async()=>{
    ok(clock()<deadline&&await runtime.confirmCurrent({intentSha256:digest,grant:copy(grant)})===true&&clock()<deadline,'fiscal-maintenance-or-authorization-lost');
   };
   await assertCurrent();
   const readerToken=await credential('reader',grant.readerPrincipal);
   const readOnlyRun=makeReader({token:readerToken,deadline,clock});
   const reconcile=()=>reconcileFiscalOutcome({readOnlyRun,operation,request,envelope,key});
   // Reconstruct expected effects in memory, verify complete current preimage.
   // No writer credential has been requested at this point.
   const preflight=await reconcile();
   ok(preflight.status==='NO_COMMIT_OBSERVED','fiscal-preflight-not-clean');
   await assertCurrent();
   // Durable atomic claim MUST refuse prior attempts for batch+operation, including
   // ambiguous ones. Store exact request privately for independent reconciliation.
   ok(await runtime.claimAttempt({intentSha256:digest,operation,batchId:intent.batchId,request:copy(request)})===true,'fiscal-attempt-already-claimed');
   let status='STOPPED_BEFORE_WRITE',writeAttempted=false;
   try{
    await assertCurrent();
    const writerToken=await credential('writer',grant.writerPrincipal);
    ok(writerToken!==readerToken,'fiscal-credential-not-independent');
    await assertCurrent();
    const writer=makeWriter({env:writerEnv(intent),token:writerToken,deadline,clock,operation,batchId:intent.batchId,productPaths:backup.products.map(p=>p.path),governance:trust.governance});
    const run=async task=>{await assertCurrent();return writer(async tx=>{
     // Also recheck lease on explicitly aborted transaction retries.
     await assertCurrent();const result=await task(tx);await assertCurrent();return result;
    });};
    writeAttempted=true;
    const result=await executeBackedFiscalOperation({run,operation,request,envelope,key});
    await verifyFiscalReadback({readOnlyRun,operation,batchId:intent.batchId,envelope,key,backupSha256:intent.backupSha256,result});
    status='COMMIT_VERIFIED';
   }catch{
    if(writeAttempted){
     status='INDETERMINATE';
     try{status=(await reconcile()).status;}catch{/* never infer failure or retry */}
    }
   }
   const outcome={intentSha256:digest,batchId:intent.batchId,operation,status,writeAttempted,automaticRetryAllowed:false};
   // A journal failure must stop the caller; never replay an operation on that basis.
   try{await runtime.recordOutcome(copy(outcome));}catch{throw Error('fiscal-outcome-journal-failed-stop');}
   return outcome;
  }finally{key.fill(0);}
 };
}
