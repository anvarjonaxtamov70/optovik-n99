import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,chmod,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hostLeaseMessage,verifyHostLease,openFiscalJournal,mintFiscalCredential} from '../backend/production-fiscal-host.mjs';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';
const now=1800000000000,project='optovikn99',reader='n99-fiscal-reader@'+project+'.iam.gserviceaccount.com',writer='n99-fiscal-operator@'+project+'.iam.gserviceaccount.com';
function fixture(){
 const intent={commit:'a'.repeat(40),issuedAt:now-100,expiresAt:now+120000},trustedKeys={},keys={};
 for(const role of ['owner','securityReviewer']){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  keys[role]=privateKey;trustedKeys[role]={identity:'test-'+role,publicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString(),fingerprint:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')};
 }
 const grant={version:1,leaseId:'b'.repeat(32),intentSha256:fiscalDigest(intent),project,commit:intent.commit,operator:'test-operator',readerPrincipal:reader,writerPrincipal:writer,issuedAt:now-10,expiresAt:now+100000,ownerExecutionApproved:true,effectiveIamVerified:true,fullBackupVerified:true,maintenanceVerified:true,paymentNeverActivated:true};
 const bundle={grant,approvals:[]},resign=()=>{bundle.approvals=['owner','securityReviewer'].map(role=>({role,identity:trustedKeys[role].identity,signature:sign(null,hostLeaseMessage(grant,role),keys[role]).toString('base64')}));};
 resign();return {bundle,resign,context:{intent,trustedKeys,operator:grant.operator,now}};
}
test('host lease requires separate signed execution approval with fixed principals',()=>{
 const s=fixture();assert.deepEqual(verifyHostLease(s.bundle,s.context),s.bundle.grant);
 s.bundle.approvals.pop();assert.throws(()=>verifyHostLease(s.bundle,s.context),/signatures/);
});
test('signed lease refuses tampering, expiry, maintenance loss and business writer substitution',()=>{
 for(const kind of ['tamper','expiry','maintenance','writer']){
  const s=fixture();if(kind==='tamper')s.bundle.grant.leaseId='c'.repeat(32);
  if(kind==='expiry')s.context.now=s.bundle.grant.expiresAt;
  if(kind==='maintenance'){s.bundle.grant.maintenanceVerified=false;s.resign();}
  if(kind==='writer'){s.bundle.grant.writerPrincipal='business@optovikn99.iam.gserviceaccount.com';s.resign();}
  assert.throws(()=>verifyHostLease(s.bundle,s.context));
 }
});
test('journal atomically claims once across runtime instances and retains outcome',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'n99-host-'));await chmod(dir,0o700);
 try{
  const a=await openFiscalJournal(dir),b=await openFiscalJournal(dir),batchId='a'.repeat(32),intentSha256='b'.repeat(64);
  const claim={batchId,operation:'apply',intentSha256,request:{batchId,authorization:{operation:'apply'}}};
  const results=await Promise.all([a.claimAttempt(claim),b.claimAttempt(claim)]);assert.equal(results.filter(Boolean).length,1);
  const outcome={batchId,operation:'apply',intentSha256,status:'INDETERMINATE',automaticRetryAllowed:false};
  await a.recordOutcome(outcome);assert.deepEqual(JSON.parse(await readFile(join(dir,batchId+'-apply.outcome.json'),'utf8')),outcome);
  await assert.rejects(b.recordOutcome(outcome),/outcome-exists/);assert.equal(await b.claimAttempt(claim),false);
  assert.equal(await b.claimAttempt({...claim,operation:'rollback',request:{batchId,authorization:{operation:'rollback'}}}),true);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('IAM token request targets exact service account with datastore-only scope and bounded lifetime',async()=>{
 const r=await mintFiscalCredential({role:'reader',principal:reader,intentSha256:'a'.repeat(64),deadline:now+50000,sourceToken:'synthetic',clock:()=>now,fetcher:async(url,options)=>{
  assert.equal(url,'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+encodeURIComponent(reader)+':generateAccessToken');
  assert.equal(options.redirect,'error');assert.deepEqual(JSON.parse(options.body),{scope:['https://www.googleapis.com/auth/datastore'],lifetime:'50s'});
  return {ok:true,json:async()=>({accessToken:'fixture',expireTime:new Date(now+50000).toISOString()})};
 }});
 assert.equal(r.principal,reader);assert.equal(r.expiresAt,now+50000);
});
test('wrong principal, expired or oversized token lifetime fail closed',async()=>{
 const args={role:'writer',principal:writer,intentSha256:'a'.repeat(64),deadline:now+50000,sourceToken:'synthetic',clock:()=>now};
 await assert.rejects(mintFiscalCredential({...args,principal:reader,fetcher:()=>{throw Error('must not call');}}),/credential/);
 for(const expiresAt of [now+1000,now+3600000])await assert.rejects(mintFiscalCredential({...args,fetcher:async()=>({ok:true,json:async()=>({accessToken:'fixture',expireTime:new Date(expiresAt).toISOString()})})}),/token-expiry/);
 await assert.rejects(mintFiscalCredential({...args,fetcher:async()=>({ok:false})}),/token-denied/);
});
