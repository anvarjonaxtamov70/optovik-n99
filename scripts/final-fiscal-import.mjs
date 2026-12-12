// One operator front door. Write-capable Firestore adapters run exclusively in the
// existing protected Actions job, after verification of both real Owner signatures.
import {execFileSync} from 'node:child_process';
import {open, link, unlink, realpath, lstat, mkdtemp, rename, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import {hashPrivateRecoveryFile, readPrivateHostFile} from '../backend/production-fiscal-host.mjs';
import {prepareFiscalPacket, finalizeFiscalPacket, fiscalEvidenceNames, inspectFiscalPacketLease,
 fiscalLeaseSigningMessages} from '../backend/production-fiscal-packet.mjs';
import {verifyDrainedWindow, verifyFinalWindow, verifyPrivateArtifacts, verifyCleanupReceipt} from '../backend/final-fiscal-window.mjs';
import {createFiscalControlClient, openFiscalCloudArchive, sealCloudFiscalPacket} from '../backend/production-fiscal-cloud-runtime.mjs';
import {fiscalClaimLimit, fiscalPacketLimit, hex} from '../backend/production-fiscal-cloud-policy.mjs';
import {prepareReaderSnapshot} from '../backend/production-fiscal-reader-snapshot.mjs';
import {openFiscalSnapshot} from '../backend/production-fiscal-backup.mjs';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';
import {reviewProductionFiscalCatalog} from '../backend/production-fiscal-review.mjs';

const [mode, directory, trustPath, ...extra] = process.argv.slice(2);
const path = name => join(directory, name);
const limit = 2 * 1024 * 1024;
async function privateDirectory(location) {
 const absolute = resolve(location), stat = await lstat(absolute);
 ensure(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077) &&
  await realpath(absolute) === absolute, 'private-directory');
}
const read = async (name, size=limit) => {
 await privateDirectory(dirname(path(name)));
 return readPrivateHostFile(path(name),size);
};
const json = async name => JSON.parse(await read(name));
const ensure = (ok, reason) => { if (!ok) throw Error('final-fiscal-' + reason); };
async function output(name, value) {
 const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
 const temp = path('.final-' + randomUUID());
 const file = await open(temp, 'wx', 0o600);
 try {
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  try { await link(temp, path(name)); }
  catch (error) {
   if (error.code !== 'EEXIST' || !(await read(name)).equals(bytes)) throw error;
  }
 } finally { await unlink(temp); }
 const dir = await open(directory, 'r');
 try { await dir.sync(); } finally { await dir.close(); }
}
function adminCommand(mode, args) {
 execFileSync(process.execPath, [fileURLToPath(new URL('./production-fiscal-cloud-admin.mjs', import.meta.url)),
  mode, ...args], {stdio:'inherit'});
}
async function inputToken(max) {
 ensure(!process.stdin.isTTY, 'credential-stdin');
 let bytes = '';
 for await (const chunk of process.stdin) {
  bytes += chunk.toString();
  ensure(bytes.length <= max, 'credential-stdin');
 }
 return bytes.trim();
}
async function controlClient(origin, digest) {
 const token = await inputToken(128);
 ensure(hex(token,64), 'admin-stdin');
 return createFiscalControlClient({origin, intentSha256:digest, token});
}
async function exists(name) {
 try { await lstat(path(name)); return true; }
 catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function verifyRecovery(window) {
 await verifyPrivateArtifacts(window.proofs, name => read('proofs/' + name + '.bin'));
 ensure(await hashPrivateRecoveryFile(path('full-backup.bin')) === window.fullBackupSha256, 'full-backup-digest');
}
async function captureWindow(key) {
 ensure(!(await exists('reader-capture')) && !(await exists('snapshot.bin')) && !(await exists('evidence/maintenancePlan.bin')), 'capture-exists');
 const window = await json('freeze.json'), manifest = await json('manifest.json');
 ensure(manifest.governance === 'single-owner-v2' && manifest.operation === 'apply' && manifest.riskAccepted === true, 'scope');
 verifyDrainedWindow(window, {batchId:window.batchId, commit:manifest.commit}, Date.now());
 await verifyRecovery(window);
 const token = await inputToken(16385), snapshotStartedAt = Date.now();
 const {envelope,report} = await prepareReaderSnapshot({token,key,batchId:window.batchId,operation:'apply',
  expectedProducts:5,deadline:snapshotStartedAt+45000});
 const completed = {...window,snapshotStartedAt,snapshotCompletedAt:Date.now(),snapshotSha256:report.sha256};
 const temp = await mkdtemp(path('.reader-capture-'));
 try {
  for (const [name,bytes] of [['snapshot.bin',envelope],['maintenancePlan.bin',JSON.stringify(completed)]]) {
   const file = await open(join(temp,name),'wx',0o600);
   try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  }
  const folder = await open(temp,'r');
  try { await folder.sync(); } finally { await folder.close(); }
  await rename(temp,path('reader-capture'));
  const parent = await open(directory,'r');
  try { await parent.sync(); } finally { await parent.close(); }
 } finally { envelope.fill(0); await rm(temp,{force:true,recursive:true}); }
 console.log(JSON.stringify({...report,windowId:window.windowId,authRestore:window.authRestore,maintenance:'HELD'}));
}

async function outsideBatch(file, reason) {
 ensure(typeof file === 'string' && file.length > 0, reason);
 const location = relative(await realpath(directory), await realpath(file));
 ensure(location.startsWith('../') || isAbsolute(location), reason);
 return file;
}
async function snapshotKey() {
 const file = await outsideBatch(process.env.N99_FINAL_SNAPSHOT_KEY_FILE, 'separate-snapshot-key');
 await privateDirectory(dirname(file));
 return readPrivateHostFile(file, 32);
}

let key;
try {
 ensure(process.platform === 'linux' && process.getuid() !== 0 && directory && trustPath && !extra.length, 'usage');
 process.umask(0o077);
 await privateDirectory(directory);
 const trust = JSON.parse(await readPrivateHostFile(await outsideBatch(trustPath, 'separate-trust'), 65536));
 ensure(trust.governance === 'single-owner-v2' && trust.operator === trust.trustedKeys?.owner?.identity, 'trust');
 if (mode === 'capture') {
  key = await snapshotKey();
  await captureWindow(key);
 } else if (['prepare','finalize','verify','stage'].includes(mode)) {
  const captured = await exists('reader-capture');
  ensure(!captured || !(await exists('snapshot.bin')) && !(await exists('evidence/maintenancePlan.bin')), 'ambiguous-snapshot');
  const evidenceDocuments = Object.fromEntries(await Promise.all(fiscalEvidenceNames.map(async name =>
   [name, await read(captured && name === 'maintenancePlan' ? 'reader-capture/maintenancePlan.bin' : 'evidence/' + name + '.bin')])));
  key = await snapshotKey();
  const envelope = await read(captured ? 'reader-capture/snapshot.bin' : 'snapshot.bin', 8 * 1024 * 1024 + 64);
  const manifest = await json('manifest.json');
  ensure(manifest.governance === trust.governance && manifest.operation === 'apply', 'scope');
  const window = JSON.parse(evidenceDocuments.maintenancePlan);
  const fields = {evidenceDocuments, key, envelope, trustedKeys:trust.trustedKeys, now:Date.now()};
  const draft = mode === 'prepare' ? prepareFiscalPacket({...fields, manifest}) : await json('draft.json');
  const {intent, review} = draft.bundle;
  const snapshot = openFiscalSnapshot(envelope, key, intent.backupSha256);
  const items = snapshot.products.map(({path,value}) => {
   const [,cat,,id] = path.split('/');
   return {cat:decodeURIComponent(cat), id:decodeURIComponent(id), data:value};
  });
  const plan = reviewProductionFiscalCatalog({items,next:null}, review);
  ensure(plan.ready && intent.commit === manifest.commit && intent.expiresAt === manifest.expiresAt &&
   fiscalDigest(manifest.effectiveIam) === intent.iamSha256 && fiscalDigest(manifest.review) === intent.reviewSha256 &&
   manifest.riskAccepted === true, 'manifest-binding');
  verifyFinalWindow(window, {intent, products:items.length, plannedChanges:plan.patches.length});
  await verifyRecovery(window);
  fields.now = Date.now();
  ensure(fields.now < intent.expiresAt, 'expired');
  if (mode === 'prepare') {
   await output('draft.json', draft);
  } else if (mode === 'finalize') {
   const {bundle} = finalizeFiscalPacket({...fields, draft, approvals:await json('readiness-signatures.json')});
   const grant = await json('grant.json');
   ensure(grant.version === 2 && grant.intentSha256 === fiscalDigest(bundle.intent) &&
    grant.operator === trust.operator && grant.commit === bundle.intent.commit, 'grant-binding');
   await output('bundle.json', bundle);
   await output('lease-messages.json', fiscalLeaseSigningMessages(grant));
  } else {
   const bundle = await json('bundle.json'), lease = await json('lease.json');
   ensure(fiscalDigest(bundle.intent) === fiscalDigest(intent), 'draft-binding');
   const result = inspectFiscalPacketLease({...fields, bundle, lease, operator:trust.operator});
   if (mode === 'stage') {
    const packet = sealCloudFiscalPacket({...fields, bundle, lease, trust, now:Date.now()});
    const control = await controlClient(trust.origin, packet.intentSha256);
    const response = await control('stage', {method:'POST', body:packet.bytes, timeout:30000,
     headers:{'N99-Fiscal-Meta':JSON.stringify(packet.meta)}});
    ensure(response.status === 201, 'stage-stop');
    console.log(JSON.stringify({batchId:intent.batchId, intentSha256:packet.intentSha256, maintenance:'HELD'}));
   } else {
    console.log(JSON.stringify({...result, batchId:intent.batchId, authRestore:window.authRestore, maintenance:'HELD'}));
   }
  }
 } else {
  const {intent} = await json('bundle.json'), digest = fiscalDigest(intent);
  ensure(intent?.operation === 'apply' && intent.governance === 'single-owner-v2', 'scope');
  if (mode === 'archive') adminCommand('archive', [trust.origin,digest,path('archive')]);
  else if (mode === 'revoke') adminCommand('revoke', [trust.origin,digest]);
  else {
   ensure(['status','cleanup','close'].includes(mode), 'usage');
   const control = await controlClient(trust.origin, digest);
   const status = async () => {
    const response = await control('status');
    ensure(response.ok, 'no-final-record-hold');
    return response.json();
   };
   const state = await status();
   ensure(state.batchId === intent.batchId && state.intentSha256 === digest, 'status-binding');
   if (mode === 'cleanup') {
    const receipt = await json('cleanup.json');
    const manifest = await json('archive/manifest.json');
    ensure(manifest.intentSha256 === digest, 'archive-binding');
    key = await snapshotKey();
    const archive = openFiscalCloudArchive({manifest, key, packet:await read('archive/packet.bin', fiscalPacketLimit),
     claim:await read('archive/claim.bin', fiscalClaimLimit)});
    const claim = JSON.parse(archive.claimBytes);
    ensure(claim.batchId === intent.batchId && claim.operation === 'apply' && claim.intentSha256 === digest &&
     claim.request?.authorization?.backupSha256 === intent.backupSha256, 'archived-claim');
    verifyCleanupReceipt(receipt, {...state, now:Date.now()});
    await verifyPrivateArtifacts(receipt.proofs, name => read('cleanup/' + name + '.bin'));
    ensure((await control('cleanup', {method:'POST',body:JSON.stringify(receipt)})).status === 201, 'cleanup-held');
   }
   if (mode === 'close') ensure((await control('close', {method:'POST'})).status === 201, 'close-held');
   console.log(JSON.stringify(mode === 'status' ? state : await status()));
  }
 }
} catch (error) {
 console.error(/^final-fiscal-[a-zA-Z-]+$/.test(error.message) ? error.message : 'FINAL FISCAL STOP');
 process.exitCode = 1;
} finally {key?.fill(0);}
