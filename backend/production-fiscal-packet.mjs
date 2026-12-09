// Offline preparation only. No network, credentials, signatures or writes to a database.
import {createHash} from 'node:crypto';
import {fiscalDigest} from './production-fiscal-import.mjs';
import {openFiscalSnapshot} from './production-fiscal-backup.mjs';
import {reviewProductionFiscalCatalog} from './production-fiscal-review.mjs';
import {fiscalApprovalMessage,reviewFiscalReadiness,fiscalApprovalRoles,SINGLE_OWNER} from './production-fiscal-readiness-gate.mjs';
import {inspectHostInput,hostLeaseMessage,verifyHostLease} from './production-fiscal-host.mjs';

export const fiscalEvidenceNames=Object.freeze(['iamEffectiveAccess','catalogClassification','taxStatus','providerFiscalContract','maintenancePlan','backupRetention','readbackIdentity','auditRetention','dependencyTriage','credentialRevocationPlan']);
const project='optovikn99';
const reader='n99-fiscal-reader@'+project+'.iam.gserviceaccount.com',writer='n99-fiscal-operator@'+project+'.iam.gserviceaccount.com';
const hash=b=>createHash('sha256').update(b).digest('hex');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const ok=(v,reason='fiscal-packet-invalid')=>{if(!v)throw Error(reason);};
function digestEvidence(documents){
 ok(exact(documents,fiscalEvidenceNames),'fiscal-packet-evidence');
 return Object.fromEntries(fiscalEvidenceNames.map(name=>{
  const b=documents[name];
  ok(Buffer.isBuffer(b)&&b.length>0&&b.length<=2*1024*1024,'fiscal-packet-evidence');
  return [name,hash(b)];
 }));
}
function trustFor(intent,trustedKeys,evidenceDocuments){
 return {commit:intent.commit,trustedKeys,evidenceDocuments,...(intent.version===2?{governance:SINGLE_OWNER}:{})};
}
function signingMessages(intent){
 return fiscalApprovalRoles(intent).map(role=>({role,messageBase64:fiscalApprovalMessage(intent,role).toString('base64')}));
}
// The trusted public keys and evidence originate outside this utility; they are
// not generated or treated as official by this tool. Expiry is deliberately short.
export function prepareFiscalPacket({manifest,envelope,key,evidenceDocuments,trustedKeys,now}){
 const apply=manifest?.operation==='apply';
 const single=manifest?.governance===SINGLE_OWNER;
 ok(!Object.hasOwn(manifest??{},'governance')||single,'fiscal-packet-governance');
 ok(apply||manifest?.operation==='rollback','fiscal-packet-operation');
 ok(exact(manifest,[...(single?['governance','riskAccepted']:[]),'operation','commit','effectiveIam','expiresAt',apply?'review':'auditSha256'])&&(!single||manifest.riskAccepted===true),'fiscal-packet-manifest');
 ok(Number.isSafeInteger(now)&&manifest.expiresAt>now,'fiscal-packet-expiry');
 ok(manifest.effectiveIam?.reader?.principal===reader&&manifest.effectiveIam?.writer?.principal===writer,'fiscal-packet-principals');
 ok(Buffer.isBuffer(envelope)&&Buffer.isBuffer(key)&&key.length===32,'fiscal-packet-backup');
 const backupSha256=hash(envelope),backup=openFiscalSnapshot(envelope,key,backupSha256);
 const evidence=digestEvidence(evidenceDocuments);
 const subject=apply?fiscalDigest(manifest.review):manifest.auditSha256;
 ok(apply?backup.audit===null&&backup.rollback===null:backup.audit!==null&&backup.rollback===null&&fiscalDigest(backup.audit)===subject,'fiscal-packet-backup-state');
 if(apply){
  const items=backup.products.map(p=>{const parts=p.path.split('/');return {cat:decodeURIComponent(parts[1]),id:decodeURIComponent(parts[3]),data:p.value};});
  const plan=reviewProductionFiscalCatalog({items,next:null},manifest.review);
  ok(plan.ready&&plan.patches.length>0,'fiscal-packet-catalog-review');
 }
 const intent={version:single?2:1,...(single?{governance:SINGLE_OWNER,riskAccepted:true}:{}),project,operation:manifest.operation,batchId:backup.batchId,reviewSha256:subject,backupSha256,cutoverId:backup.marker.cutoverId,sourceSha256:backup.marker.sourceSha256,commit:manifest.commit,iamSha256:fiscalDigest(manifest.effectiveIam),evidenceSha256:fiscalDigest(evidence),issuedAt:now,expiresAt:manifest.expiresAt};
 const gate=reviewFiscalReadiness({intent,effectiveIam:manifest.effectiveIam,evidence,approvals:[],trustedKeys,now,governance:single?SINGLE_OWNER:undefined});
 ok(gate.blockers.length===1&&gate.blockers[0]===(single?'owner-approval-missing':'independent-approvals-missing'),'fiscal-packet-readiness');
 const bundle=structuredClone({intent,effectiveIam:manifest.effectiveIam,evidence,approvals:[],...(apply?{review:manifest.review}:{auditSha256:subject})});
 return {bundle,signingMessages:signingMessages(intent),productionAuthorized:false,productionWrites:0};
}
export function finalizeFiscalPacket({draft,approvals,envelope,key,evidenceDocuments,trustedKeys,now}){
 ok(exact(draft,['bundle','signingMessages','productionAuthorized','productionWrites'])&&draft.productionAuthorized===false&&draft.productionWrites===0,'fiscal-packet-draft');
 const b=draft.bundle,apply=b?.intent?.operation==='apply';
 ok(exact(b,['intent','effectiveIam','evidence','approvals',apply?'review':'auditSha256'])&&Array.isArray(b.approvals)&&b.approvals.length===0,'fiscal-packet-bundle');
 ok(fiscalDigest(draft.signingMessages)===fiscalDigest(signingMessages(b.intent)),'fiscal-packet-messages');
 ok(Number.isSafeInteger(now)&&now<b.intent.expiresAt,'fiscal-packet-expiry');
 ok(fiscalDigest(digestEvidence(evidenceDocuments))===fiscalDigest(b.evidence),'fiscal-packet-evidence-mismatch');
 const bundle=structuredClone({...b,approvals});
 const preview=inspectHostInput({...bundle,envelope,key},trustFor(bundle.intent,trustedKeys,evidenceDocuments),now);
 return {bundle,preview,productionAuthorized:false,productionWrites:0};
}
// Verify a separately signed lease offline. Never create or sign one.
export function inspectFiscalPacketLease({bundle,lease,envelope,key,evidenceDocuments,trustedKeys,operator,now}){
 ok(Number.isSafeInteger(now)&&now<bundle?.intent?.expiresAt,'fiscal-packet-expiry');
 const preview=inspectHostInput({...bundle,envelope,key},trustFor(bundle.intent,trustedKeys,evidenceDocuments),now);
 const grant=verifyHostLease(lease,{intent:bundle.intent,trustedKeys,operator,now,governance:bundle.intent.version===2?SINGLE_OWNER:undefined});
 return {preview,leaseSha256:fiscalDigest(grant),expiresAt:grant.expiresAt,productionAuthorized:false,productionWrites:0};
}
export function fiscalLeaseSigningMessages(grant){
 // The independent reviewers must inspect every grant field before signing.
 // Generating these messages is not validation or approval of the grant.
 return (grant.version===2?['owner']:['owner','securityReviewer']).map(role=>({role,messageBase64:hostLeaseMessage(grant,role).toString('base64')}));
}
