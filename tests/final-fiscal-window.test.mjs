// Ephemeral fixtures only. No persistent evidence or credentials are generated.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, randomBytes, sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sealFiscalSnapshot} from '../backend/production-fiscal-backup.mjs';
import {fiscalPrincipals} from '../backend/production-fiscal-cloud-policy.mjs';
import {fiscalRequiredPermissions} from '../backend/production-fiscal-readiness-gate.mjs';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';
import {fiscalEvidenceNames} from '../backend/production-fiscal-packet.mjs';
import {windowProofNames, cleanupProofNames, verifyFinalWindow, verifyCleanupReceipt} from '../backend/final-fiscal-window.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const proofs = names => Object.fromEntries(names.map(name => [name,hash('synthetic ' + name)]));
const batchId = 'a'.repeat(32), commit = 'b'.repeat(40), windowId = 'c'.repeat(32), project = 'optovikn99';
const now = Date.now(), governance = 'single-owner-v2';
const window = {
 format:'n99-final-window-v1', project, batchId, commit, windowId, fullBackupSha256:hash('synthetic backup'),
 snapshotSha256:hash('synthetic envelope'), frozenAt:now-10, drainedAt:now-8, inFlight:0, backupStartedAt:now-7,
 backupCompletedAt:now-4, snapshotStartedAt:now-6, snapshotCompletedAt:now-2, allWritersFrozen:true,
 holdUntilCloseout:true, fullBackupVerified:true, keyHeldSeparately:true, authRequiredForRecovery:false,
 authRestore:'unverified-outside-approved-fiscal-scope', proofs:proofs(windowProofNames)
};
const intent = {project, batchId, commit, version:2, operation:'apply', governance, riskAccepted:true,
 issuedAt:now, backupSha256:window.snapshotSha256};
const scope = {intent, products:5, plannedChanges:5};
test('freeze, drain, full backup and snapshot must describe one ordered window', () => {
 assert.equal(verifyFinalWindow(window,scope).authRestore,window.authRestore);
 for (const change of [{batchId:windowId},{commit:'f'.repeat(40)},{inFlight:1},{allWritersFrozen:false},
  {drainedAt:now-11},{backupStartedAt:now-9},{backupCompletedAt:now+1},{snapshotCompletedAt:now+1},
  {snapshotSha256:'0'.repeat(64)},{fullBackupSha256:window.snapshotSha256},{keyHeldSeparately:false},
  {holdUntilCloseout:false},{proofs:{}},{fullBackupVerified:false}]) {
  assert.throws(()=>verifyFinalWindow({...window,...change},scope));
 }
 for (const change of [{products:4},{plannedChanges:0},{intent:{...intent,riskAccepted:false}}]) {
  assert.throws(()=>verifyFinalWindow(window,{...scope,...change}));
 }
});
test('an unverified Auth restore blocks any recovery scope that depends on Auth', () => {
 assert.throws(()=>verifyFinalWindow({...window,authRequiredForRecovery:true},scope), /auth-restore/);
 assert.throws(()=>verifyFinalWindow({...window,authRestore:'assumed-restorable'},scope), /auth-restore/);
 assert.doesNotThrow(()=>verifyFinalWindow({...window,authRequiredForRecovery:true,authRestore:'separately-verified'},scope));
});
test('cleanup requires the exact window, inventory expiry, retained proofs and propagated withdrawal', () => {
 const binding = {batchId,windowId,intentSha256:fiscalDigest(intent),writerExpiresAt:now-50,now};
 const receipt = {format:'n99-final-cleanup-v1',project,batchId,windowId,intentSha256:binding.intentSha256,
  latestWriterExpiresAt:now-25,verifiedAt:now,freezeStillHeld:true,executionDisabled:true,writerWifDisabled:true,
  impersonationRemoved:true,iamPropagationVerified:true,issuanceInventoryComplete:true,packetAndClaimArchived:true,proofs:proofs(cleanupProofNames)};
 assert.doesNotThrow(()=>verifyCleanupReceipt(receipt,binding));
 for (const change of [{windowId:batchId},{latestWriterExpiresAt:now-51},{verifiedAt:now-30},{latestWriterExpiresAt:now+1},
  {verifiedAt:now+1},{iamPropagationVerified:false},{writerWifDisabled:false},{impersonationRemoved:false},
  {issuanceInventoryComplete:false},{packetAndClaimArchived:false},{freezeStillHeld:false},{proofs:{}},{extra:'reject'}]) {
  assert.throws(()=>verifyCleanupReceipt({...receipt,...change},binding));
 }
});
test('private CLI prepares and verifies two signatures, and refuses changed bytes, swapped leases and colocated keys', async t => {
 const root = await mkdtemp(join(tmpdir(),'n99-final-test-')), dir = join(root,'batch');
 t.after(()=>rm(root,{recursive:true,force:true}));
 for (const d of [dir, join(dir,'evidence'), join(dir,'proofs')]) await mkdir(d,{mode:0o700});
 const save = (path, value) => writeFile(path, Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value),{mode:0o600});
 const load = async name => JSON.parse(await readFile(join(dir,name)));
 const key = randomBytes(32), keyPath = join(root,'test.key'), trustPath = join(root,'trust.json');
 const {publicKey,privateKey} = generateKeyPairSync('ed25519'), operator = 'synthetic owner';
 const trustedKeys = {owner:{identity:operator,publicKeyPem:publicKey.export({format:'pem',type:'spki'}),
  fingerprint:hash(publicKey.export({format:'der',type:'spki'}))}};
 const signatures = messages => messages.map(({messageBase64,role})=>({role,identity:operator,
  signature:sign(null,Buffer.from(messageBase64,'base64'),privateKey).toString('base64')}));
 const products = Array.from({length:5},(_,i)=>({path:'n99Categories/synthetic/products/test'+i,
  value:{nomi:'TEST '+i,artikul:'test',birlik:'unit',revision:1,narxi:100,qoldiq:5}}));
 const {envelope,sha256} = sealFiscalSnapshot({format:'n99-fiscal-snapshot-v1',batchId,
  marker:{kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,
   cutoverId:windowId,sourceSha256:'d'.repeat(64)},products,audit:null,rollback:null},key);
 const review = {version:1,project,catalogSourceRef:'test',accountantApprovalRef:'test',
  products:products.map(({value},i)=>({cat:'synthetic',id:'test'+i,expectedName:value.nomi,expectedRevision:1,
   article:value.artikul,unit:value.birlik,catalogEvidenceRef:'test',reviewed:true,
   fiscal:{mxik:'00000000000000001',packageCode:'1',vatPercent:0}}))};
 const effectiveIam = {project,reviewedAt:now,effectivePolicyRef:'test',inheritedAndDenyReviewed:true,
  impersonationReviewed:true,credentialLifetimeReviewed:true,reader:{principal:fiscalPrincipals.reader,effectivePermissions:fiscalRequiredPermissions.reader},
  writer:{principal:fiscalPrincipals.writer,effectivePermissions:fiscalRequiredPermissions.writer}};
 await save(trustPath,{operator,trustedKeys,governance}); await save(keyPath,key);
 await save(join(dir,'manifest.json'),{operation:'apply',commit,governance,riskAccepted:true,review,effectiveIam,expiresAt:now+240000});
 await save(join(dir,'full-backup.bin'),'synthetic backup'); await save(join(dir,'snapshot.bin'),envelope);
 for (const name of windowProofNames) await save(join(dir,'proofs',name+'.bin'),'synthetic '+name);
 for (const name of fiscalEvidenceNames) await save(join(dir,'evidence',name+'.bin'),
  name === 'maintenancePlan' ? {...window,snapshotSha256:sha256} : 'synthetic '+name);
 const cli = (mode, overrides={}) => spawnSync(process.execPath,['scripts/final-fiscal-import.mjs',mode,dir,trustPath],
  {encoding:'utf8',env:{...process.env,N99_FINAL_SNAPSHOT_KEY_FILE:keyPath,...overrides}});
 const pass = mode => {const r=cli(mode);assert.equal(r.status,0,r.stderr);return r.stdout;};
 pass('prepare');
 const draft = await load('draft.json');
 const grant = {version:2,leaseId:'e'.repeat(32),intentSha256:fiscalDigest(draft.bundle.intent),project,commit,operator,
  readerPrincipal:fiscalPrincipals.reader,writerPrincipal:fiscalPrincipals.writer,issuedAt:Date.now(),expiresAt:now+120000,
  ownerExecutionApproved:true,effectiveIamVerified:true,fullBackupVerified:true,maintenanceVerified:true,paymentNeverActivated:true};
 await save(join(dir,'readiness-signatures.json'),signatures(draft.signingMessages));
 await save(join(dir,'grant.json'),grant);
 pass('finalize'); pass('finalize');
 const lease = {grant,approvals:signatures(await load('lease-messages.json'))};
 await save(join(dir,'lease.json'),lease);
 const checked = JSON.parse(pass('verify'));
 assert.equal(checked.batchId,batchId); assert.equal(checked.preview.products,5);
 assert.equal(checked.productionAuthorized,false);
 await save(join(dir,'lease.json'),{...lease,grant:{...grant,intentSha256:'0'.repeat(64)}});
 assert.equal(cli('verify').status,1);
 await save(join(dir,'lease.json'),lease);
 await save(join(dir,'proofs','drainReadback.bin'),'changed'); assert.equal(cli('verify').status,1);
 await save(join(dir,'proofs','drainReadback.bin'),'synthetic drainReadback');
 await save(join(dir,'full-backup.bin'),'changed'); assert.equal(cli('verify').status,1);
 await save(join(dir,'bad.key'),key);
 assert.match(cli('verify',{N99_FINAL_SNAPSHOT_KEY_FILE:join(dir,'bad.key')}).stderr,/separate-snapshot-key/);
});
