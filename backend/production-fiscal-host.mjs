// Node-only independently administered Linux host. Never imported by a Worker.
import {constants as C} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {fiscalDigest} from './production-fiscal-import.mjs';
import {reviewFiscalReadiness,SINGLE_OWNER} from './production-fiscal-readiness-gate.mjs';
import {reviewProductionFiscalCatalog} from './production-fiscal-review.mjs';
import {openFiscalSnapshot} from './production-fiscal-backup.mjs';

const ok=(v,reason='fiscal-host-refused')=>{if(!v)throw Error(reason);};
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const hash=b=>createHash('sha256').update(b).digest('hex');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const project='optovikn99',reader='n99-fiscal-reader@'+project+'.iam.gserviceaccount.com',writer='n99-fiscal-operator@'+project+'.iam.gserviceaccount.com';
const evidenceNames=['iamEffectiveAccess','catalogClassification','taxStatus','providerFiscalContract','maintenancePlan','backupRetention','readbackIdentity','auditRetention','dependencyTriage','credentialRevocationPlan'];
const flags=['ownerExecutionApproved','effectiveIamVerified','fullBackupVerified','maintenanceVerified','paymentNeverActivated'];
const leaseFields=['version','leaseId','intentSha256','project','commit','operator','readerPrincipal','writerPrincipal','issuedAt','expiresAt',...flags];

export function hostLeaseMessage(grant,role){
 ok((grant.version===2?['owner']:['owner','securityReviewer']).includes(role));
 return Buffer.from((grant.version===2?'N99-FISCAL-SINGLE-OWNER-LEASE-V2':'N99-FISCAL-HOST-LEASE-V1')+'\n'+role+'\n'+fiscalDigest(grant));
}
export function verifyHostLease(bundle,{intent,trustedKeys,operator,now,governance}){
 const single=governance===SINGLE_OWNER;
 const roles=single?['owner']:['owner','securityReviewer'];
 ok(governance===undefined||governance==='independent'||single,'fiscal-host-governance');
 ok(single?intent.version===2&&intent.governance===SINGLE_OWNER&&intent.riskAccepted===true&&exact(trustedKeys,['owner']):intent.version!==2,'fiscal-host-governance');
 ok(exact(bundle,['grant','approvals']),'fiscal-host-lease-format');
 const {grant:g,approvals}=bundle;
 ok(exact(g,leaseFields)&&g.version===(single?2:1)&&hex(g.leaseId,32)&&g.intentSha256===fiscalDigest(intent)&&g.project===project&&
 g.commit===intent.commit&&g.operator===operator&&typeof operator==='string'&&operator.length>0&&(single?operator===trustedKeys.owner.identity:operator!==trustedKeys.securityReviewer.identity)&&
 g.readerPrincipal===reader&&g.writerPrincipal===writer&&flags.every(k=>g[k]===true)&&
 Number.isSafeInteger(now)&&Number.isSafeInteger(g.issuedAt)&&Number.isSafeInteger(g.expiresAt)&&
 g.issuedAt>=intent.issuedAt&&g.issuedAt<=now&&g.expiresAt>now&&g.expiresAt<=intent.expiresAt&&g.expiresAt-g.issuedAt<=900000,
 'fiscal-host-lease-invalid');
 ok(Array.isArray(approvals)&&approvals.length===roles.length,'fiscal-host-lease-signatures');
 const seen=new Set(),fingerprints=new Set();
 for(const a of approvals){
  ok(exact(a,['role','identity','signature'])&&roles.includes(a.role)&&!seen.has(a.role),'fiscal-host-lease-signatures');
  const pin=trustedKeys[a.role],key=createPublicKey(pin.publicKeyPem),fp=hash(key.export({type:'spki',format:'der'}));
  ok(key.asymmetricKeyType==='ed25519'&&fp===pin.fingerprint&&!fingerprints.has(fp)&&a.identity===pin.identity&&typeof a.signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(a.signature),'fiscal-host-lease-signatures');
  const sig=Buffer.from(a.signature,'base64');
  ok(sig.length===64&&sig.toString('base64')===a.signature&&verify(null,hostLeaseMessage(g,a.role),key,sig),'fiscal-host-lease-signatures');
  seen.add(a.role);fingerprints.add(fp);
 }
 ok(single||trustedKeys.owner.identity!==trustedKeys.securityReviewer.identity,'fiscal-host-lease-signatures');
 return structuredClone(g);
}

// Root-owned trust tree, no symlinks, no operator-writable parent. The OS and
// administrator are part of the trust boundary, not a claim of remote attestation.
async function trustedDir(path){
 ok(path===resolve(path)&&path.startsWith('/'));
 for(let p=path;;p=dirname(p)){
  const s=await lstat(p);
  ok(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&(s.mode&0o022)===0,'fiscal-host-trust-directory');
  if(p==='/')break;
 }
}
async function inspectHostFile(path, {owner,max,privateFile=false}, consume){
 const f=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);
 try{
  const s=await f.stat();
  ok(s.isFile()&&s.uid===owner&&s.nlink===1&&(s.mode&(privateFile?0o077:0o022))===0&&s.size>0&&s.size<=max,'fiscal-host-file');
  const value=await consume(f,s.size);
  const after=await f.stat();
  ok(s.size===after.size&&s.mtimeMs===after.mtimeMs&&s.ctimeMs===after.ctimeMs,'fiscal-host-file-changed');
  return value;
 }finally{await f.close();}
}
function readBounded(path,options){
 return inspectHostFile(path,options,async(f,size)=>{
  const b=Buffer.alloc(size+1);let n=0;
  while(n<b.length){const r=await f.read(b,n,b.length-n,null);if(!r.bytesRead)break;n+=r.bytesRead;}
  ok(n===size,'fiscal-host-file-changed');
  return b.subarray(0,n);
 });
}
export function hashPrivateRecoveryFile(path){
 return inspectHostFile(resolve(path),{owner:process.getuid(),max:Number.MAX_SAFE_INTEGER,privateFile:true},async(f,size)=>{
  const digest=createHash('sha256');let count=0;
  for await(const bytes of f.createReadStream({autoClose:false})){count+=bytes.length;ok(count<=size,'fiscal-host-file-changed');digest.update(bytes);}
  ok(count===size,'fiscal-host-file-changed');
  return digest.digest('hex');
 });
}
const json=b=>JSON.parse(b.toString('utf8'));
export const readPrivateHostFile=(path,max)=>readBounded(resolve(path),{owner:process.getuid(),max,privateFile:true});
const readTrusted=(path,max)=>readBounded(path,{owner:0,max});
const readTrustedJson=async(path,max)=>json(await readTrusted(path,max));
export async function loadHostTrust(intent,root='/etc/n99-fiscal'){
 await trustedDir(root);
 const config=await readTrustedJson(join(root,'host.json'),65536);
 ok(exact(config,['version','executionEnabled','reviewedCommit','operatorUid','operatorIdentity','brokerAccount','trustedKeys'])&&config.version===1&&typeof config.executionEnabled==='boolean'&&
 config.reviewedCommit===intent.commit&&hex(config.reviewedCommit,40)&&Number.isSafeInteger(config.operatorUid)&&config.operatorUid>0&&config.operatorUid===process.getuid()&&
 typeof config.operatorIdentity==='string'&&config.operatorIdentity.length>0&&typeof config.brokerAccount==='string'&&/^[^\s@]+@[^\s@]+$/.test(config.brokerAccount),'fiscal-host-config');
 const dir=join(root,'evidence',fiscalDigest(intent));
 await trustedDir(dir);
 const evidenceDocuments={};
 for(const name of evidenceNames)evidenceDocuments[name]=await readTrusted(join(dir,name+'.bin'),2*1024*1024);
 return {config,trust:{commit:config.reviewedCommit,trustedKeys:config.trustedKeys,evidenceDocuments}};
}

export function inspectHostInput(input,trust,now){
 const {intent,effectiveIam,evidence,approvals,review,auditSha256,envelope,key}=input;
 ok(intent.project===project&&intent.commit===trust.commit&&effectiveIam.reader.principal===reader&&effectiveIam.writer.principal===writer,'fiscal-host-scope');
 const gate=reviewFiscalReadiness({intent,effectiveIam,evidence,approvals,trustedKeys:trust.trustedKeys,now,governance:trust.governance});
 ok(gate.offlineEvidenceReady,'fiscal-host-readiness-blocked');
 for(const name of evidenceNames)ok(Buffer.isBuffer(trust.evidenceDocuments[name])&&hash(trust.evidenceDocuments[name])===evidence[name],'fiscal-host-evidence-mismatch');
 ok(intent.operation==='apply'?review!==undefined&&auditSha256===undefined&&fiscalDigest(review)===intent.reviewSha256:
  review===undefined&&auditSha256===intent.reviewSha256,'fiscal-host-subject');
 const backup=openFiscalSnapshot(envelope,key,intent.backupSha256);
 ok(backup.batchId===intent.batchId&&backup.marker.cutoverId===intent.cutoverId&&backup.marker.sourceSha256===intent.sourceSha256&&
 (intent.operation==='apply'?backup.audit===null&&backup.rollback===null:backup.audit!==null&&backup.rollback===null&&fiscalDigest(backup.audit)===auditSha256),'fiscal-host-backup');
 let plannedChanges=null;
 if(intent.operation==='apply'){
  const items=backup.products.map(p=>{const parts=p.path.split('/');return {cat:decodeURIComponent(parts[1]),id:decodeURIComponent(parts[3]),data:p.value};});
  const plan=reviewProductionFiscalCatalog({items,next:null},review);
  ok(plan.ready,'fiscal-host-catalog-review');
  plannedChanges=plan.patches.length;
 }
 return {mode:'OFFLINE_ONLY',intentSha256:gate.intentSha256,products:backup.products.length,plannedChanges,productionAuthorized:false,productionWrites:0};
}

// Persistent SINGLE HOST journal. The independent admin must prevent multiple
// hosts or journal deletion/rollback. A partial/crashed claim blocks replay.
async function durableCreate(dir,name,data){
 const path=join(dir,name);
 let f;
 try{f=await open(path,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);}
 catch(e){if(e.code==='EEXIST')return false;throw e;}
 try{await f.writeFile(JSON.stringify(data));await f.sync();}finally{await f.close();}
 const d=await open(dir,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);
 try{await d.sync();}finally{await d.close();}
 return true;
}
export async function openFiscalJournal(dir='/var/lib/n99-fiscal'){
 ok(dir===resolve(dir)&&dir.startsWith('/'));
 const s=await lstat(dir);
 ok(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&(s.mode&0o077)===0,'fiscal-host-journal-directory');
 const file=(batchId,operation,suffix)=>{
  ok(hex(batchId,32)&&['apply','rollback'].includes(operation),'fiscal-host-journal-scope');
  return batchId+'-'+operation+'.'+suffix+'.json';
 };
 return {
  async claimAttempt(v){
   ok(hex(v.intentSha256,64)&&v.request?.batchId===v.batchId&&v.request?.authorization?.operation===v.operation,'fiscal-host-journal-claim');
   return durableCreate(dir,file(v.batchId,v.operation,'claim'),v);
  },
  async recordOutcome(v){
   const claim=json(await readBounded(join(dir,file(v.batchId,v.operation,'claim')),{owner:process.getuid(),max:2*1024*1024,privateFile:true}));
   ok(claim.intentSha256===v.intentSha256&&v.automaticRetryAllowed===false,'fiscal-host-journal-outcome');
   ok(await durableCreate(dir,file(v.batchId,v.operation,'outcome'),v),'fiscal-host-outcome-exists');
  }
 };
}

// IAM Credentials returns the actual expiry. No static service account key.
export async function mintFiscalCredential({role,principal,intentSha256,deadline,sourceToken,clock=Date.now,fetcher=fetch}){
 ok((role==='reader'&&principal===reader||role==='writer'&&principal===writer)&&hex(intentSha256,64)&&typeof sourceToken==='string'&&sourceToken.length>0&&!/\s/.test(sourceToken),'fiscal-host-credential');
 const start=clock();
 ok(Number.isSafeInteger(deadline)&&deadline>start&&deadline-start<=60000,'fiscal-host-credential-deadline');
 const lifetime=Math.max(1,Math.ceil((deadline-start)/1000));
 const r=await fetcher('https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+encodeURIComponent(principal)+':generateAccessToken',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(Math.min(10000,deadline-start)),
  headers:{Authorization:'Bearer '+sourceToken,'Content-Type':'application/json'},
  body:JSON.stringify({scope:['https://www.googleapis.com/auth/datastore'],lifetime:lifetime+'s'})
 });
 ok(r.ok,'fiscal-host-token-denied');
 const data=await r.json(),expiresAt=Date.parse(data.expireTime);
 ok(typeof data.accessToken==='string'&&data.accessToken.length>0&&!/\s/.test(data.accessToken)&&Number.isSafeInteger(expiresAt)&&expiresAt>=deadline&&expiresAt<=start+75000&&clock()<deadline,'fiscal-host-token-expiry');
 return {principal,intentSha256,token:data.accessToken,expiresAt};
}

export async function createInstalledFiscalRuntime({input,sourceToken,root='/etc/n99-fiscal',journalDir='/var/lib/n99-fiscal',clock=Date.now}){
 const {intent}=input;
 const {config,trust}=await loadHostTrust(intent,root);
 inspectHostInput(input,trust,clock());
 ok(config.executionEnabled===true,'fiscal-host-disabled');
 await trustedDir(dirname(journalDir));
 const journal=await openFiscalJournal(journalDir);
 const digest=fiscalDigest(intent);
 const leasePath=join(root,'evidence',digest,'lease.json');
 let authorized;
 const current=async()=>{
  const fresh=await loadHostTrust(intent,root);
  ok(fresh.config.executionEnabled===true&&fiscalDigest(fresh.config)===fiscalDigest(config),'fiscal-host-disabled');
  for(const name of evidenceNames)ok(hash(fresh.trust.evidenceDocuments[name])===input.evidence[name],'fiscal-host-evidence-mismatch');
  return verifyHostLease(await readTrustedJson(leasePath,65536),{intent,trustedKeys:trust.trustedKeys,operator:config.operatorIdentity,now:clock()});
 };
 return {
  async loadTrust(d){ok(d===digest);return trust;},
  async authorize(v){ok(v.intentSha256===digest&&fiscalDigest(v.intent)===digest);authorized=await current();return structuredClone(authorized);},
  async confirmCurrent(v){try{return v.intentSha256===digest&&authorized&&fiscalDigest(v.grant)===fiscalDigest(authorized)&&fiscalDigest(await current())===fiscalDigest(authorized);}catch{return false;}},
  async credential(v){ok(v.intentSha256===digest&&authorized&&fiscalDigest(await current())===fiscalDigest(authorized)&&v.deadline<=authorized.expiresAt,'fiscal-host-credential-lease');return mintFiscalCredential({...v,sourceToken:await sourceToken(),clock});},
  async claimAttempt(v){ok(v.intentSha256===digest&&authorized&&fiscalDigest(await current())===fiscalDigest(authorized),'fiscal-host-claim-lease');return journal.claimAttempt(v);},
  async recordOutcome(v){ok(v.intentSha256===digest);return journal.recordOutcome(v);}
 };
}
