import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {sealFiscalSnapshot} from '../backend/production-fiscal-backup.mjs';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';
import {fiscalRequiredPermissions} from '../backend/production-fiscal-readiness-gate.mjs';
import {fiscalEvidenceNames,prepareFiscalPacket,finalizeFiscalPacket,inspectFiscalPacketLease,fiscalLeaseSigningMessages} from '../backend/production-fiscal-packet.mjs';
const now=1800000000000,project='optovikn99',commit='d'.repeat(40),batchId='a'.repeat(32);
const reader='n99-fiscal-reader@'+project+'.iam.gserviceaccount.com',writer='n99-fiscal-operator@'+project+'.iam.gserviceaccount.com';
function fixture(){
 const roles=['owner','accountant','securityReviewer'],trustedKeys={},privateKeys={};
 for(const role of roles){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  privateKeys[role]=privateKey;
  trustedKeys[role]={identity:'test-'+role,publicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString(),fingerprint:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')};
 }
 const products=Array.from({length:5},(_,i)=>({path:'n99Categories/synthetic/products/item-'+i,value:{nomi:'Synthetic item '+i,artikul:'SYN-'+i,birlik:'dona',revision:1,narxi:100+i,qoldiq:6,...(i%2?{archived:false}:{})}}));
 const snapshot={format:'n99-fiscal-snapshot-v1',batchId,marker:{kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:'b'.repeat(32),sourceSha256:'c'.repeat(64)},audit:null,rollback:null,products};
 const key=Buffer.alloc(32,7),{envelope}=sealFiscalSnapshot(snapshot,key);
 const review={version:1,project,catalogSourceRef:'synthetic only',accountantApprovalRef:'synthetic only',products:products.map(({value},i)=>({cat:'synthetic',id:'item-'+i,expectedName:value.nomi,expectedRevision:value.revision,article:value.artikul,unit:value.birlik,catalogEvidenceRef:'synthetic only',reviewed:true,fiscal:{mxik:'08512001010000000',packageCode:'1350743',units:1350743,vatPercent:0}}))};
 const effectiveIam={project,reader:{principal:reader,effectivePermissions:[...fiscalRequiredPermissions.reader]},writer:{principal:writer,effectivePermissions:[...fiscalRequiredPermissions.writer]},reviewedAt:now-1,effectivePolicyRef:'synthetic only',inheritedAndDenyReviewed:true,impersonationReviewed:true,credentialLifetimeReviewed:true};
 const manifest={operation:'apply',commit,effectiveIam,expiresAt:now+120000,review};
 const evidenceDocuments=Object.fromEntries(fiscalEvidenceNames.map(n=>[n,Buffer.from('synthetic '+n)]));
 const args={envelope,key,evidenceDocuments,trustedKeys,now};
 const signatures=messages=>messages.map(({role,messageBase64})=>({role,identity:trustedKeys[role].identity,signature:sign(null,Buffer.from(messageBase64,'base64'),privateKeys[role]).toString('base64')}));
 const prepare=()=>prepareFiscalPacket({...args,manifest});
 const signed=()=>{const draft=prepare();return {draft,approvals:signatures(draft.signingMessages)};};
 return {args,manifest,snapshot,prepare,signed,signatures};
}
test('unsigned draft binds real evidence bytes, exact snapshot and reviewed commit; no key or execution authorization',()=>{
 const s=fixture(),d=s.prepare();
 assert.equal(d.bundle.intent.batchId,batchId);assert.equal(d.bundle.intent.commit,commit);
 assert.equal(d.signingMessages.length,3);assert.deepEqual(d.bundle.approvals,[]);
 assert.equal(d.bundle.intent.evidenceSha256,fiscalDigest(d.bundle.evidence));
 assert.equal(d.productionAuthorized,false);assert.equal(d.productionWrites,0);
 assert.equal(Object.hasOwn(d.bundle,'key'),false);assert.equal(Object.hasOwn(d.bundle,'envelope'),false);
 const f=finalizeFiscalPacket({...s.args,...s.signed()});
 assert.equal(f.preview.products,5);assert.equal(f.preview.plannedChanges,5);assert.equal(f.preview.productionAuthorized,false);
});
test('missing or altered external evidence, wrong IAM or catalog revisions refuse unsigned packet',()=>{
 for(const kind of ['missing','empty','extra','iam','catalog','unreviewed','expiry']){
  const s=fixture();
  if(kind==='missing')delete s.args.evidenceDocuments.taxStatus;
  if(kind==='empty')s.args.evidenceDocuments.taxStatus=Buffer.alloc(0);
  if(kind==='extra')s.args.evidenceDocuments.extra=Buffer.from('x');
  if(kind==='iam')s.manifest.effectiveIam.writer.principal=reader;
  if(kind==='catalog')s.manifest.review.products[0].expectedRevision=9;
  if(kind==='unreviewed')s.manifest.review.products[0].reviewed=false;
  if(kind==='expiry')s.manifest.expiresAt=now+900001;
  assert.throws(()=>s.prepare(),kind);
 }
});
test('missing, duplicate or changed signatures, tampered draft, evidence or expired packet never finalize',()=>{
 for(const kind of ['missing','duplicate','sig','review','message','evidence','expiry','envelope','key']){
  const s=fixture(),v=s.signed();
  if(kind==='missing')v.approvals.pop();
  if(kind==='duplicate')v.approvals[2]=v.approvals[0];
  if(kind==='sig')v.approvals[0].signature=Buffer.alloc(64).toString('base64');
  if(kind==='review')v.draft.bundle.review.products[0].fiscal.packageCode='999';
  if(kind==='message')v.draft.signingMessages[0].messageBase64='YQ==';
  if(kind==='evidence')s.args.evidenceDocuments.taxStatus=Buffer.from('changed');
  if(kind==='expiry')s.args.now=v.draft.bundle.intent.expiresAt;
  if(kind==='envelope')s.args.envelope=Buffer.from(s.args.envelope),s.args.envelope[50]^=1;
  if(kind==='key')s.args.key=Buffer.alloc(32,8);
  assert.throws(()=>finalizeFiscalPacket({...s.args,...v}),kind);
 }
});
test('rollback must have a fresh snapshot with matching audit and no existing rollback',()=>{
 const s=fixture(),audit={batchId,changes:[]};
 const manifest={operation:'rollback',commit,effectiveIam:s.manifest.effectiveIam,expiresAt:now+120000,auditSha256:fiscalDigest(audit)};
 assert.throws(()=>prepareFiscalPacket({...s.args,manifest}));
 const {envelope}=sealFiscalSnapshot({...s.snapshot,audit},s.args.key);
 const d=prepareFiscalPacket({...s.args,envelope,manifest});
 const f=finalizeFiscalPacket({...s.args,envelope,draft:d,approvals:s.signatures(d.signingMessages)});
 assert.equal(f.bundle.intent.operation,'rollback');assert.equal(f.preview.plannedChanges,null);
 assert.throws(()=>prepareFiscalPacket({...s.args,envelope,manifest:{...manifest,auditSha256:'e'.repeat(64)}}));
});
test('separate owner and security lease signatures only produce offline verification',()=>{
 const s=fixture(),{bundle}=finalizeFiscalPacket({...s.args,...s.signed()});
 const operator='test-operator';
 const grant={version:1,leaseId:'f'.repeat(32),intentSha256:fiscalDigest(bundle.intent),project,commit,operator,readerPrincipal:reader,writerPrincipal:writer,issuedAt:now,expiresAt:now+50000,ownerExecutionApproved:true,effectiveIamVerified:true,fullBackupVerified:true,maintenanceVerified:true,paymentNeverActivated:true};
 const lease={grant,approvals:s.signatures(fiscalLeaseSigningMessages(grant))};
 const v=inspectFiscalPacketLease({...s.args,bundle,lease,operator});
 assert.equal(v.productionAuthorized,false);assert.equal(v.productionWrites,0);
 assert.throws(()=>inspectFiscalPacketLease({...s.args,bundle,lease,operator:'other'}));
 lease.grant.maintenanceVerified=false;
 assert.throws(()=>inspectFiscalPacketLease({...s.args,bundle,lease,operator}));
});

test('single owner is explicit, requires real evidence and separate owner lease; no independent claims',()=>{
 const s=fixture();s.manifest.governance='single-owner-v2';s.manifest.riskAccepted=true;
 delete s.args.trustedKeys.accountant;delete s.args.trustedKeys.securityReviewer;
 const d=s.prepare();assert.equal(d.bundle.intent.version,2);assert.equal(d.signingMessages.length,1);
 const {bundle,preview}=finalizeFiscalPacket({...s.args,draft:d,approvals:s.signatures(d.signingMessages)});
 assert.equal(preview.productionAuthorized,false);assert.equal(preview.plannedChanges,5);
 const operator=s.args.trustedKeys.owner.identity;
 const grant={version:2,leaseId:'f'.repeat(32),intentSha256:fiscalDigest(bundle.intent),project,commit,operator,readerPrincipal:reader,writerPrincipal:writer,issuedAt:now,expiresAt:now+50000,ownerExecutionApproved:true,effectiveIamVerified:true,fullBackupVerified:true,maintenanceVerified:true,paymentNeverActivated:true};
 const messages=fiscalLeaseSigningMessages(grant);assert.equal(messages.length,1);assert.notEqual(messages[0].messageBase64,d.signingMessages[0].messageBase64);
 const lease={grant,approvals:s.signatures(messages)};
 assert.equal(inspectFiscalPacketLease({...s.args,bundle,lease,operator}).productionAuthorized,false);
 assert.throws(()=>inspectFiscalPacketLease({...s.args,bundle,lease:{grant,approvals:s.signatures(d.signingMessages)},operator}));
 assert.throws(()=>inspectFiscalPacketLease({...s.args,bundle,lease,operator:'other'}));
 delete s.args.evidenceDocuments.taxStatus;assert.throws(()=>s.prepare());
});
test('single-owner missing risk acceptance and owner-only v1 packets are rejected',()=>{
 const s=fixture();delete s.args.trustedKeys.accountant;delete s.args.trustedKeys.securityReviewer;
 assert.throws(()=>s.prepare());s.manifest.governance='single-owner-v2';assert.throws(()=>s.prepare());s.manifest.riskAccepted=false;assert.throws(()=>s.prepare());
});
