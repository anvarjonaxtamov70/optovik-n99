import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {createFiscalOperator} from '../backend/production-fiscal-operator.mjs';
import {captureFiscalSnapshot,sealFiscalSnapshot} from '../backend/production-fiscal-backup.mjs';
import {fiscalTransactionScope} from '../backend/firestore-rest.mjs';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';
import {fiscalApprovalMessage,fiscalRequiredPermissions} from '../backend/production-fiscal-readiness-gate.mjs';

const now=1800000000000,batchId='a'.repeat(32),cutoverId='b'.repeat(32),sourceSha256='c'.repeat(64),commit='d'.repeat(40);
const markerPath='n99Settings/dataset',auditPath='n99FiscalImports/'+batchId;
const roles=['owner','accountant','securityReviewer'];
const names=['iamEffectiveAccess','catalogClassification','taxStatus','providerFiscalContract','maintenancePlan','backupRetention','readbackIdentity','auditRetention','dependencyTriage','credentialRevocationPlan'];
// Candidate values only, not actual classification/approval evidence.
const fiscal={mxik:'08512001010000000',packageCode:'1350743',units:1350743,vatPercent:0};
const hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(single=false){
 const roles=single?['owner']:['owner','accountant','securityReviewer'];
 const governance=single?'single-owner-v2':undefined;
 const paths=Array.from({length:5},(_,i)=>'n99Categories/synthetic/products/item-'+i);
 const initial=paths.map((_,i)=>({nomi:'Synthetic headlight '+i,artikul:'SYN-'+i,birlik:'dona',...(i%2?{archived:false}:{}),revision:1,narxi:100+i,qoldiq:6,updatedAt:now-10}));
 const db=new Map([[markerPath,{kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId,sourceSha256,documents:5}],...paths.map((p,i)=>[p,initial[i]])]);
 let writerCalls=0,readerCalls=0,commits=0,loseResponse=false,readFailure=false;
 const outcomes=[],claims=new Set();
 const run=async(task,readOnly=false)=>{
  if(readOnly&&readFailure)throw Error('synthetic-read-failed');
  const writes=new Map();
  const result=await task({get:async p=>structuredClone(db.get(p)??null),query:async q=>q.from[0].collectionId==='n99PaymeTransactions'?[]:paths.map(path=>({path,value:structuredClone(db.get(path))})),set:(p,v)=>{assert.equal(readOnly,false);writes.set(p,structuredClone(v));}});
  if(writes.size){for(const [p,v] of writes)db.set(p,v);commits++;if(loseResponse)throw Error('synthetic-lost-response');}
  return result;
 };
 const key=Buffer.alloc(32,7);
 const snapshot=await captureFiscalSnapshot(task=>run(task,true),batchId);
 const {envelope,sha256}=sealFiscalSnapshot(snapshot,key);
 const review={version:1,project:'optovikn99',catalogSourceRef:'synthetic only',accountantApprovalRef:'synthetic only',products:initial.map((p,i)=>({cat:'synthetic',id:'item-'+i,expectedName:p.nomi,expectedRevision:p.revision,article:p.artikul,unit:p.birlik,catalogEvidenceRef:'synthetic only',reviewed:true,fiscal:{...fiscal}}))};
 const trustedKeys={},privateKeys={};
 for(const role of roles){const {publicKey,privateKey}=generateKeyPairSync('ed25519');privateKeys[role]=privateKey;trustedKeys[role]={identity:'synthetic-'+role,publicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString(),fingerprint:hash(publicKey.export({type:'spki',format:'der'}))};}
 const effectiveIam={project:'optovikn99',reader:{principal:'synthetic-read@optovikn99.iam.gserviceaccount.com',effectivePermissions:[...fiscalRequiredPermissions.reader]},writer:{principal:'synthetic-write@optovikn99.iam.gserviceaccount.com',effectivePermissions:[...fiscalRequiredPermissions.writer]},reviewedAt:now-1,effectivePolicyRef:'synthetic only',inheritedAndDenyReviewed:true,impersonationReviewed:true,credentialLifetimeReviewed:true};
 const evidenceDocuments=Object.fromEntries(names.map(n=>[n,Buffer.from('synthetic '+n)]));
 const evidence=Object.fromEntries(names.map(n=>[n,hash(evidenceDocuments[n])]));
 const intent={version:single?2:1,...(single?{governance,riskAccepted:true}:{}),project:'optovikn99',operation:'apply',batchId,reviewSha256:fiscalDigest(review),backupSha256:sha256,cutoverId,sourceSha256,commit,iamSha256:fiscalDigest(effectiveIam),evidenceSha256:fiscalDigest(evidence),issuedAt:now-1,expiresAt:now+10000};
 const input={intent,effectiveIam,evidence,approvals:[],review,envelope,key};
 const resign=()=>{input.approvals=roles.map(role=>({role,identity:trustedKeys[role].identity,signature:sign(null,fiscalApprovalMessage(intent,role),privateKeys[role]).toString('base64')}));};
 resign();
 const grant={intentSha256:fiscalDigest(intent),project:intent.project,commit,operator:single?trustedKeys.owner.identity:'synthetic-operator',...(single?{version:2}:{}),readerPrincipal:effectiveIam.reader.principal,writerPrincipal:effectiveIam.writer.principal,ownerExecutionApproved:true,effectiveIamVerified:true,fullBackupVerified:true,maintenanceVerified:true,paymentNeverActivated:true,expiresAt:intent.expiresAt};
 const runtime={loadTrust:async()=>({commit,trustedKeys,evidenceDocuments,governance}),authorize:async()=>grant,confirmCurrent:async()=>true,credential:async({role,principal,intentSha256,deadline})=>{if(role==='writer')writerCalls++;else readerCalls++;return {principal,intentSha256,expiresAt:deadline,token:'synthetic-'+role};},claimAttempt:async({operation,batchId})=>{const k=operation+':'+batchId;if(claims.has(k))return false;claims.add(k);return true;},recordOutcome:async o=>outcomes.push(o)};
 const execute=createFiscalOperator(runtime,{clock:()=>now,makeReader:()=>task=>run(task,true),makeWriter:({operation,batchId,productPaths,governance})=>task=>run(async tx=>{const marker=await tx.get(markerPath);return fiscalTransactionScope({operation,batchId,productPaths,governance})(task,tx,marker);})});
 return {input,runtime,execute,db,paths,initial,grant,evidenceDocuments,outcomes,stats:()=>({writerCalls,readerCalls,commits}),lose:()=>{loseResponse=true;},failRead:()=>{readFailure=true;},resign,prepareRollback:async()=>{
  const snapshot=await captureFiscalSnapshot(task=>run(task,true),batchId),next=sealFiscalSnapshot(snapshot,key);
  delete input.review;input.auditSha256=fiscalDigest(db.get(auditPath));input.envelope=next.envelope;
  intent.operation='rollback';intent.reviewSha256=input.auditSha256;intent.backupSha256=next.sha256;
  resign();grant.intentSha256=fiscalDigest(intent);
 }};
}
test('no default runtime or live CLI',()=>assert.throws(()=>createFiscalOperator(),/trusted-fiscal-runtime-required/));
test('signed evidence, independent reader and writer, exact five-product import',async()=>{
 const s=await fixture(),r=await s.execute(s.input);
 assert.equal(r.status,'COMMIT_VERIFIED');assert.equal(r.automaticRetryAllowed,false);
 assert.deepEqual(s.stats(),{writerCalls:1,readerCalls:1,commits:1});
 for(let i=0;i<5;i++)assert.deepEqual(s.db.get(s.paths[i]),{...s.initial[i],fiscal,revision:2,updatedAt:now});
 assert.equal(s.db.get(auditPath).changes.length,5);assert.equal(s.outcomes.length,1);
 await assert.rejects(s.execute(s.input),/preflight-not-clean/);assert.equal(s.stats().commits,1);
});
test('missing signature, wrong evidence bytes, mismatched subject and missing owner decision never request writer',async()=>{
 for(const kind of ['signature','evidence','subject','owner','maintenance','backup']){
  const s=await fixture();
  if(kind==='signature')s.input.approvals.pop();
  if(kind==='evidence')s.evidenceDocuments.taxStatus=Buffer.from('altered');
  if(kind==='subject')s.input.review.products[0].fiscal.packageCode='999';
  if(kind==='owner')s.grant.ownerExecutionApproved=false;
  if(kind==='maintenance')s.grant.maintenanceVerified=false;
  if(kind==='backup')s.grant.fullBackupVerified=false;
  await assert.rejects(s.execute(s.input));assert.equal(s.stats().writerCalls,0);assert.equal(s.stats().commits,0);
 }
});
test('stale preimage, read failure and claimed attempt stop before writer',async()=>{
 for(const kind of ['stale','read','claim']){
  const s=await fixture();if(kind==='stale')s.db.set(s.paths[0],{...s.initial[0],qoldiq:7});
  if(kind==='read')s.failRead();if(kind==='claim')s.runtime.claimAttempt=async()=>false;
  await assert.rejects(s.execute(s.input));assert.equal(s.stats().writerCalls,0);assert.equal(s.stats().commits,0);
 }
});
test('lost commit response is reconciled, never repeated',async()=>{
 const s=await fixture();s.lose();const r=await s.execute(s.input);
 assert.equal(r.status,'COMMIT_VERIFIED');assert.equal(r.automaticRetryAllowed,false);assert.equal(s.stats().commits,1);
});
test('lease lost after claim prevents writer credential and records stopped outcome',async()=>{
 const s=await fixture();let checks=0;s.runtime.confirmCurrent=async()=>++checks<3;
 const r=await s.execute(s.input);assert.equal(r.status,'STOPPED_BEFORE_WRITE');assert.equal(s.stats().writerCalls,0);assert.equal(s.stats().commits,0);assert.equal(s.outcomes.length,1);
});
test('credential identity mismatch stops before writer execution and journal failure does not grant retry',async()=>{
 const s=await fixture(),original=s.runtime.credential;s.runtime.credential=async p=>{const c=await original(p);return p.role==='writer'?{...c,principal:'wrong'}:c;};
 const r=await s.execute(s.input);assert.equal(r.status,'STOPPED_BEFORE_WRITE');assert.equal(s.stats().commits,0);
 const t=await fixture();t.runtime.recordOutcome=async()=>{throw Error('synthetic');};
 await assert.rejects(t.execute(t.input),/journal-failed-stop/);assert.equal(t.stats().commits,1);await assert.rejects(t.execute(t.input));assert.equal(t.stats().commits,1);
});

test('separately signed rollback restores all five products through the nested scoped writer',async()=>{
 const s=await fixture();assert.equal((await s.execute(s.input)).status,'COMMIT_VERIFIED');
 await s.prepareRollback();const r=await s.execute(s.input);
 assert.equal(r.status,'COMMIT_VERIFIED');assert.equal(s.stats().commits,2);
 for(let i=0;i<5;i++)assert.deepEqual(s.db.get(s.paths[i]),{...s.initial[i],revision:3,updatedAt:now});
 assert.equal(s.db.get(auditPath).changes.length,5);assert.equal(s.db.get('n99FiscalRollbacks/'+batchId).count,5);
 await assert.rejects(s.execute(s.input));assert.equal(s.stats().commits,2);
});

test('single owner applies and rolls back with honest versioned audit and scoped writer',async()=>{
 const s=await fixture(true);assert.equal((await s.execute(s.input)).status,'COMMIT_VERIFIED');
 const a=s.db.get(auditPath);assert.equal(a.version,2);assert.equal(a.governance,'single-owner-v2');assert.equal(a.reviewer,null);assert.equal(a.operator,'synthetic-owner');
 for(let i=0;i<5;i++)assert.deepEqual(s.db.get(s.paths[i]),{...s.initial[i],fiscal,revision:2,updatedAt:now});
 await s.prepareRollback();assert.equal((await s.execute(s.input)).status,'COMMIT_VERIFIED');
 const undo=s.db.get('n99FiscalRollbacks/'+batchId);assert.equal(undo.version,2);assert.equal(undo.governance,'single-owner-v2');assert.equal(undo.reviewer,null);
 assert.equal(s.stats().commits,2);
});
test('single owner cannot downgrade independent runtime or omit evidence, owner approval, or risk acceptance',async()=>{
 for(const kind of ['default','evidence','owner','risk']){
  const s=await fixture(true);
  if(kind==='default'){const load=s.runtime.loadTrust;s.runtime.loadTrust=async()=>({...await load(),governance:undefined});}
  if(kind==='evidence')delete s.evidenceDocuments.taxStatus;
  if(kind==='owner')s.input.approvals=[];
  if(kind==='risk'){s.input.intent.riskAccepted=false;s.resign();}
  await assert.rejects(s.execute(s.input));assert.equal(s.stats().writerCalls,0);assert.equal(s.stats().commits,0);
 }
});
