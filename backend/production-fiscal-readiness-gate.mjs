// Offline evidence review only. No token, network, IAM change or execution capability.
import {createPublicKey,createHash,verify} from 'node:crypto';
import {fiscalDigest} from './production-fiscal-import.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const text=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=160;
const independentRoles=['owner','accountant','securityReviewer'];
export const SINGLE_OWNER='single-owner-v2';
export function fiscalApprovalRoles(intent){return intent?.version===2?['owner']:independentRoles;}
const read=['datastore.databases.get','datastore.entities.get','datastore.entities.list'];
const write=[...read,'datastore.entities.create','datastore.entities.update'];
export const fiscalRequiredPermissions=Object.freeze({reader:Object.freeze([...read]),writer:Object.freeze([...write])});
function sameSet(a,b){return Array.isArray(a)&&a.length===b.length&&new Set(a).size===b.length&&b.every(x=>a.includes(x));}
const evidenceNames=['iamEffectiveAccess','catalogClassification','taxStatus','providerFiscalContract','maintenancePlan','backupRetention','readbackIdentity','auditRetention','dependencyTriage','credentialRevocationPlan'];
const fail=()=>{throw Error('invalid-fiscal-readiness-input');};
function keyInfo(pem){
 if(typeof pem!=='string'||pem.length>4096||!pem.startsWith('-----BEGIN PUBLIC KEY-----'))fail();
 const key=createPublicKey(pem);if(key.asymmetricKeyType!=='ed25519')fail();
 return {key,fingerprint:createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex')};
}
export function fiscalApprovalMessage(intent,role){
 if(!fiscalApprovalRoles(intent).includes(role))fail();
 return Buffer.from((intent.version===2?'N99-FISCAL-SINGLE-OWNER-READINESS-V2':'N99-FISCAL-READINESS-V1')+'\n'+role+'\n'+fiscalDigest(intent),'utf8');
}
export function reviewFiscalReadiness({intent,effectiveIam,evidence,approvals,trustedKeys,now,governance}){
 const single=governance===SINGLE_OWNER;
 if(governance!==undefined&&governance!=='independent'&&!single)fail();
 const roles=single?['owner']:independentRoles;
 if(!exact(intent,[...(single?['governance','riskAccepted']:[]),'version','project','operation','batchId','reviewSha256','backupSha256','cutoverId','sourceSha256','commit','iamSha256','evidenceSha256','issuedAt','expiresAt'])||intent.version!==(single?2:1)||(single&&(intent.governance!==SINGLE_OWNER||intent.riskAccepted!==true))||intent.project!=='optovikn99'||!['apply','rollback'].includes(intent.operation)||!hex(intent.batchId,32)||!hex(intent.cutoverId,32)||!hex(intent.commit,40)||!['reviewSha256','backupSha256','sourceSha256','iamSha256','evidenceSha256'].every(k=>hex(intent[k],64))||!Number.isSafeInteger(now)||!Number.isSafeInteger(intent.issuedAt)||!Number.isSafeInteger(intent.expiresAt)||!exact(trustedKeys,roles)||!Array.isArray(approvals)||approvals.length>roles.length)fail();
 const blockers=[];
 if(intent.issuedAt>now||intent.expiresAt<now||intent.expiresAt<=intent.issuedAt||intent.expiresAt-intent.issuedAt>900000)blockers.push('approval-window-invalid');
 if(fiscalDigest(effectiveIam)!==intent.iamSha256||fiscalDigest(evidence)!==intent.evidenceSha256)blockers.push('evidence-digest-mismatch');
 if(!exact(effectiveIam,['project','reader','writer','reviewedAt','effectivePolicyRef','inheritedAndDenyReviewed','impersonationReviewed','credentialLifetimeReviewed'])||effectiveIam.project!==intent.project||!Number.isSafeInteger(effectiveIam.reviewedAt)||effectiveIam.reviewedAt>now||now-effectiveIam.reviewedAt>3600000||!text(effectiveIam.effectivePolicyRef)||effectiveIam.inheritedAndDenyReviewed!==true||effectiveIam.impersonationReviewed!==true||effectiveIam.credentialLifetimeReviewed!==true)blockers.push('iam-evidence-incomplete');
 else{
  const r=effectiveIam.reader,w=effectiveIam.writer;
  const principal=p=>exact(p,['principal','effectivePermissions'])&&typeof p.principal==='string'&&/^[a-z0-9-]+@optovikn99\.iam\.gserviceaccount\.com$/.test(p.principal);
  if(!principal(r)||!principal(w)||r.principal===w.principal||!sameSet(r.effectivePermissions,read)||!sameSet(w.effectivePermissions,write))blockers.push('iam-scope-invalid');
 }
 if(!exact(evidence,evidenceNames)||!evidenceNames.every(k=>hex(evidence[k],64)))blockers.push('external-evidence-incomplete');
 const infos=new Map(),people=new Set(),fingerprints=new Set();
 for(const role of roles){
  const p=trustedKeys[role];
  if(!exact(p,['identity','publicKeyPem','fingerprint'])||!text(p.identity)||!hex(p.fingerprint,64))fail();
  const info=keyInfo(p.publicKeyPem);
  if(info.fingerprint!==p.fingerprint||people.has(p.identity)||fingerprints.has(info.fingerprint))blockers.push('independent-trust-invalid');
  people.add(p.identity);fingerprints.add(info.fingerprint);infos.set(role,{...info,identity:p.identity});
 }
 const seen=new Set();
 for(const a of approvals){
  if(!exact(a,['role','identity','signature'])||!roles.includes(a.role)||seen.has(a.role)||typeof a.signature!=='string'||! /^[A-Za-z0-9+/]{86}==$/.test(a.signature)) {blockers.push('invalid-approval');continue;}
  seen.add(a.role);const p=infos.get(a.role),sig=Buffer.from(a.signature,'base64');
  if(sig.length!==64||sig.toString('base64')!==a.signature||p.identity!==a.identity||!verify(null,fiscalApprovalMessage(intent,a.role),p.key,sig))blockers.push('invalid-approval');
 }
 if(seen.size!==roles.length)blockers.push(single?'owner-approval-missing':'independent-approvals-missing');
 return {offlineEvidenceReady:blockers.length===0,blockers:[...new Set(blockers)],intentSha256:fiscalDigest(intent),productionAuthorized:false,productionWrites:0};
}
