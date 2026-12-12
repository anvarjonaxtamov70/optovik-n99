import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';
import {reviewFiscalReadiness,fiscalApprovalMessage,fiscalRequiredPermissions} from '../backend/production-fiscal-readiness-gate.mjs';
const now=1800000000000;
function fixture(){
 const roles=['owner','accountant','securityReviewer'],keys={},trustedKeys={};
 for(const role of roles){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');keys[role]=privateKey;
  trustedKeys[role]={identity:'synthetic-'+role,publicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString(),fingerprint:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')};
 }
 const effectiveIam={project:'optovikn99',reader:{principal:'synthetic-read@optovikn99.iam.gserviceaccount.com',effectivePermissions:[...fiscalRequiredPermissions.reader]},writer:{principal:'synthetic-write@optovikn99.iam.gserviceaccount.com',effectivePermissions:[...fiscalRequiredPermissions.writer]},reviewedAt:now-1,effectivePolicyRef:'synthetic only',inheritedAndDenyReviewed:true,impersonationReviewed:true,credentialLifetimeReviewed:true};
 const evidence=Object.fromEntries(['iamEffectiveAccess','catalogClassification','taxStatus','providerFiscalContract','maintenancePlan','backupRetention','readbackIdentity','auditRetention','dependencyTriage','credentialRevocationPlan'].map(k=>[k,fiscalDigest('synthetic '+k)]));
 const intent={version:1,project:'optovikn99',operation:'apply',batchId:'a'.repeat(32),reviewSha256:'b'.repeat(64),backupSha256:'c'.repeat(64),cutoverId:'d'.repeat(32),sourceSha256:'e'.repeat(64),commit:'f'.repeat(40),iamSha256:fiscalDigest(effectiveIam),evidenceSha256:fiscalDigest(evidence),issuedAt:now-1,expiresAt:now+10000};
 const args={intent,effectiveIam,evidence,trustedKeys,approvals:[],now};
 const resign=()=>{intent.iamSha256=fiscalDigest(effectiveIam);intent.evidenceSha256=fiscalDigest(evidence);args.approvals=roles.map(role=>({role,identity:trustedKeys[role].identity,signature:sign(null,fiscalApprovalMessage(intent,role),keys[role]).toString('base64')}));};
 resign();return {args,resign};
}
test('three independent pinned signatures and narrow IAM pass offline only',()=>{const {args}=fixture();const r=reviewFiscalReadiness(args);assert.equal(r.offlineEvidenceReady,true);assert.equal(r.productionAuthorized,false);assert.equal(r.productionWrites,0);});
test('missing accountant approval and tampered operation or digest blocked',()=>{const {args}=fixture();args.approvals.pop();assert.ok(reviewFiscalReadiness(args).blockers.includes('independent-approvals-missing'));args.intent.operation='rollback';assert.ok(reviewFiscalReadiness(args).blockers.includes('invalid-approval'));});
test('broader reader or writer permissions and shared identity refused even with valid signatures',()=>{const {args,resign}=fixture();args.effectiveIam.reader.effectivePermissions.push('datastore.entities.update');resign();assert.ok(reviewFiscalReadiness(args).blockers.includes('iam-scope-invalid'));args.effectiveIam.reader.effectivePermissions.pop();args.effectiveIam.writer.effectivePermissions.push('datastore.entities.delete');resign();assert.ok(reviewFiscalReadiness(args).blockers.includes('iam-scope-invalid'));args.effectiveIam.writer.effectivePermissions.pop();args.effectiveIam.reader.principal=args.effectiveIam.writer.principal;resign();assert.ok(reviewFiscalReadiness(args).blockers.includes('iam-scope-invalid'));});
test('incomplete effective policy and missing evidence blocked',()=>{const {args,resign}=fixture();args.effectiveIam.inheritedAndDenyReviewed=false;delete args.evidence.taxStatus;resign();const r=reviewFiscalReadiness(args);assert.ok(r.blockers.includes('iam-evidence-incomplete'));assert.ok(r.blockers.includes('external-evidence-incomplete'));});
test('expiry, stale IAM evidence, and altered evidence fail closed',()=>{const {args,resign}=fixture();args.now+=20000;assert.ok(reviewFiscalReadiness(args).blockers.includes('approval-window-invalid'));args.effectiveIam.reviewedAt=now-3600001;resign();assert.ok(reviewFiscalReadiness(args).blockers.includes('iam-evidence-incomplete'));args.evidence.backupRetention='0'.repeat(64);assert.ok(reviewFiscalReadiness(args).blockers.includes('evidence-digest-mismatch'));});
test('reused key or claimed identity cannot satisfy independent review',()=>{const {args}=fixture();args.trustedKeys.accountant={...args.trustedKeys.owner};assert.ok(reviewFiscalReadiness(args).blockers.includes('independent-trust-invalid'));});
test('malformed signature rejected, foreign project rejected, no production authorization',()=>{const {args}=fixture();args.approvals[0].signature='invalid';assert.ok(reviewFiscalReadiness(args).blockers.includes('invalid-approval'));args.intent.project='optovik-n99-staging';assert.throws(()=>reviewFiscalReadiness(args));});
