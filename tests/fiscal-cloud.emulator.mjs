// Local Workerd Durable Objects and a disposable Firestore emulator.
// All identity provider replies and approval keys are fixtures generated in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, randomBytes, createHash, sign} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isLocalFirestoreHost, localFirestoreRunner, productionFirestoreFiscalRunner, productionFirestoreReadOnlyRunner} from '../backend/firestore-rest.mjs';
import {createFiscalControlClient, createFiscalWifCredentials, loadFiscalActionsOperation, openFiscalCloudArchive,
 reconcileFiscalActionsAttempt, requestGitHubFiscalIdentity, sealCloudFiscalPacket} from '../backend/production-fiscal-cloud-runtime.mjs';
import {fiscalPrincipals, fiscalRepo, fiscalWifPolicy, githubIssuer} from '../backend/production-fiscal-cloud-policy.mjs';
import {createFiscalOperator} from '../backend/production-fiscal-operator.mjs';
import {finalFiscalCliFixture} from './final-fiscal-cli-fixture.mjs';
import {windowProofNames, cleanupProofNames} from '../backend/final-fiscal-window.mjs';
import {fiscalRequiredPermissions} from '../backend/production-fiscal-readiness-gate.mjs';
import {fiscalEvidenceNames, fiscalLeaseSigningMessages, finalizeFiscalPacket, prepareFiscalPacket} from '../backend/production-fiscal-packet.mjs';
import {captureFiscalSnapshot, sealFiscalSnapshot} from '../backend/production-fiscal-backup.mjs';
import {fiscalDigest} from '../backend/production-fiscal-import.mjs';

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!isLocalFirestoreHost(host) || !process.env.N99_MINIFLARE_ENTRY) throw Error('Local emulator and Workerd required');
const {Miniflare, convertV4MiniflareOptions} = await import(process.env.N99_MINIFLARE_ENTRY);
const workerConfig = JSON.parse(await readFile(new URL('../backend/wrangler.fiscal-control.jsonc', import.meta.url)));
const origin = 'https://fiscal-control.synthetic.test';
const commit = 'a'.repeat(40);
const projectNumber = '123456789012';
const single=process.env.N99_TEST_GOVERNANCE==='single-owner-v2';
const governance=single?'single-owner-v2':'independent';
const executeActorId=single?'274799966':'100001', readbackActorId=single?executeActorId:'100002';
const adminToken = randomBytes(32).toString('hex');
const markerPath = 'n99Settings/dataset';
const productPath = 'n99Categories/synthetic/products/item';
const batch = 'b'.repeat(32);
const dataset = {
 kind:'production', version:1, state:'active', authority:'firestore', legacyWritesFrozen:true,
 cutoverId:'c'.repeat(32), sourceSha256:'d'.repeat(64), documents:1,
};
const product = {nomi:'Synthetic lamp', artikul:'SYN', birlik:'dona', revision:1, narxi:150, qoldiq:6};
const review = {
 version:1, project:'optovikn99', catalogSourceRef:'synthetic', accountantApprovalRef:'synthetic',
 products:[{cat:'synthetic', id:'item', expectedName:product.nomi, expectedRevision:product.revision,
  article:product.artikul, unit:product.birlik, catalogEvidenceRef:'synthetic', reviewed:true,
  fiscal:{mxik:'00000000000000001', packageCode:'1', vatPercent:0}}],
};
const finalOnly = process.env.N99_TEST_FINAL_ONLY === '1';
if (finalOnly && !single) throw Error('final test requires single-owner-v2');
if (single) {
 const [item] = review.products;
 for (let index = 2; index <= 5; index++) review.products.push({...item, id:'item' + index});
}
const syntheticProofs = names => Object.fromEntries(names.map(name =>
 [name, createHash('sha256').update('test fixture: ' + name).digest('hex')]));
const runLocal = (task, options) => localFirestoreRunner({host, deadline:Date.now() + 30000})(task, options);
const readLocal = task => runLocal(task, {readOnly:true});

const {privateKey:githubKey, publicKey:githubPublic} = generateKeyPairSync('rsa', {modulusLength:2048});
const jwk = {...githubPublic.export({format:'jwk'}), alg:'RS256', kid:'fixture'};
const roleKeys = Object.fromEntries((single?['owner']:['owner','accountant','securityReviewer']).map(role => [role, generateKeyPairSync('ed25519')]));
const trust = {operator:single?'synthetic-owner':'synthetic-operator',...(single?{governance}:{}), trustedKeys:Object.fromEntries(Object.entries(roleKeys).map(([role, pair]) => [role, {
 identity:'synthetic-' + role, publicKeyPem:pair.publicKey.export({format:'pem', type:'spki'}),
 fingerprint:createHash('sha256').update(pair.publicKey.export({format:'der', type:'spki'})).digest('hex'),
}]))};
const approvals = messages => messages.map(({role, messageBase64}) => ({
 role, identity:trust.trustedKeys[role].identity,
 signature:sign(null, Buffer.from(messageBase64,'base64'), roleKeys[role].privateKey).toString('base64'),
}));
const evidenceDocuments = Object.fromEntries(fiscalEvidenceNames.map(name =>
 [name, name === 'auditRetention' ? Buffer.alloc(900000, 7) : Buffer.from('synthetic ' + name)]));

function jwt(mode, intentSha256, extras = {}) {
 const now = Math.floor(Date.now()/1000);
 const environment = 'n99-fiscal-' + mode;
 const ref = `refs/tags/${environment}-${intentSha256}`;
 const claims = {
  iss:githubIssuer, aud:origin, repository:fiscalRepo, repository_id:'1445511995', repository_owner_id:'274799966',
  sha:commit, workflow_sha:commit, workflow_ref:`${fiscalRepo}/.github/workflows/fiscal-operator.yml@${ref}`,
  ref, ref_type:'tag', event_name:'push', runner_environment:'github-hosted', environment,
  sub:`repo:anvarjonaxtamov70@274799966/optovik-n99@1445511995:environment:${environment}`,
  actor_id:mode==='execute'?executeActorId:readbackActorId,
  run_id:'12345', run_attempt:'1', iat:now-1, nbf:now-1, exp:now+240,
  ...extras,
 };
 const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
 const unsigned = encode({alg:'RS256', kid:jwk.kid}) + '.' + encode(claims);
 return unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), githubKey).toString('base64url');
}

async function prepare(operation, batchId = batch, auditSha256) {
 const now = Date.now(), key = randomBytes(32);
 const {envelope} = sealFiscalSnapshot(await captureFiscalSnapshot(readLocal, batchId), key);
 const manifest = {operation, commit,...(single?{governance,riskAccepted:true}:{}), expiresAt:now+300000, ...(operation==='apply'?{review}:{auditSha256}),
  effectiveIam:{project:'optovikn99', reviewedAt:now, effectivePolicyRef:'synthetic-only', inheritedAndDenyReviewed:true,
   impersonationReviewed:true, credentialLifetimeReviewed:true,
   reader:{principal:fiscalPrincipals.reader, effectivePermissions:fiscalRequiredPermissions.reader},
   writer:{principal:fiscalPrincipals.writer, effectivePermissions:fiscalRequiredPermissions.writer}},
 };
 const documents = {...evidenceDocuments};
 if (single && operation === 'apply') {
  documents.maintenancePlan = Buffer.from(JSON.stringify({
   format:'n99-final-window-v1', project:'optovikn99', batchId, commit, windowId:randomBytes(16).toString('hex'),
   snapshotSha256:createHash('sha256').update(envelope).digest('hex'), fullBackupSha256:createHash('sha256').update('test fixture: full backup').digest('hex'),
   frozenAt:now-10, drainedAt:now-9, backupStartedAt:now-8, backupCompletedAt:now-7,
   snapshotStartedAt:now-6, snapshotCompletedAt:now, inFlight:0, allWritersFrozen:true, holdUntilCloseout:true,
   fullBackupVerified:true, keyHeldSeparately:true, authRestore:'unverified-outside-approved-fiscal-scope', authRequiredForRecovery:false,
   proofs:syntheticProofs(windowProofNames)
  }));
 }
 const fields = {envelope, key, evidenceDocuments:documents, trustedKeys:trust.trustedKeys, now};
 const draft = prepareFiscalPacket({manifest, ...fields});
 const {bundle} = finalizeFiscalPacket({draft, approvals:approvals(draft.signingMessages), ...fields});
 const grant = {version:single?2:1, leaseId:randomBytes(16).toString('hex'), intentSha256:fiscalDigest(bundle.intent),
  project:'optovikn99', commit, operator:trust.operator, readerPrincipal:fiscalPrincipals.reader,
  writerPrincipal:fiscalPrincipals.writer, issuedAt:now, expiresAt:now+240000,
  ownerExecutionApproved:true, effectiveIamVerified:true, fullBackupVerified:true, maintenanceVerified:true, paymentNeverActivated:true,
 };
 const lease = {grant, approvals:approvals(fiscalLeaseSigningMessages(grant))};
 return {...sealCloudFiscalPacket({bundle, lease, envelope, key, evidenceDocuments:documents, trust, now}), key, fixture:{manifest, draft, bundle, lease, fields}};
}

// Validate the fixed production runner protocol, then translate to loopback.
// This adapter has no path that can send credentials to Google or Payme.
const production = 'projects/optovikn99/';
const demo = 'projects/demo-n99-firestore/';
const firestoreFetch = async (url, options) => {
 assert.ok(url.startsWith('https://firestore.googleapis.com/v1/' + production));
 const role = options.headers.Authorization === 'Bearer access-reader' ? 'reader' : 'writer';
 assert.equal(options.headers.Authorization, 'Bearer access-' + role);
 if (role === 'reader') {
  assert.ok(!url.endsWith(':commit'));
  if (url.endsWith(':beginTransaction')) assert.deepEqual(JSON.parse(options.body), {options:{readOnly:{}}});
 }
 const path = new URL(url).pathname.replace(production, demo);
 const response = await fetch('http://' + host + path, {
  ...options, headers:{...options.headers, Authorization:'Bearer owner'}, body:options.body.replaceAll(production, demo),
 });
 return new Response((await response.text()).replaceAll(demo, production), {status:response.status});
};
const adapters = {
 makeReader:args=>productionFirestoreReadOnlyRunner({...args, fetcher:firestoreFetch}),
 makeWriter:args=>productionFirestoreFiscalRunner({...args, fetcher:firestoreFetch}),
};

function wifCredentials(mode, staged, tokens) {
 const auth = {ACTIONS_ID_TOKEN_REQUEST_URL:'https://pipelines.actions.githubusercontent.com/fixture?api-version=2.0',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN:'fixture-request'};
 const policy = role => fiscalWifPolicy(role, projectNumber, commit, staged.intentSha256, executeActorId, readbackActorId, governance);
 return createFiscalWifCredentials({projectNumber,
  identity:audience=>requestGitHubFiscalIdentity(audience, {env:auth, fetcher:async (url, options) => {
   assert.equal(options.headers.Authorization, 'Bearer fixture-request');
   assert.equal(options.redirect, 'error');
   const role = String(url.searchParams.get('audience')).includes('n99-fiscal-writer') ? 'writer' : 'reader';
   assert.equal(url.searchParams.get('audience'), policy(role).oidcAudience);
   assert.ok(mode === 'execute' || role === 'reader');
   return Response.json({value:'assertion-' + role});
  }}),
  async fetcher(url, options) {
   assert.equal(options.redirect, 'error');
   if (url === 'https://sts.googleapis.com/v1/token') {
    const role = options.body.get('subject_token').slice('assertion-'.length);
    assert.equal(options.body.get('audience'), policy(role).audience);
    return Response.json({access_token:'source-' + role, token_type:'Bearer', expires_in:300});
   }
   const role = options.headers.Authorization.slice('Bearer source-'.length);
   assert.equal(url, 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' + encodeURIComponent(fiscalPrincipals[role]) + ':generateAccessToken');
   const request = JSON.parse(options.body), ttl = Number(request.lifetime.slice(0,-1));
   assert.deepEqual(request.scope, ['https://www.googleapis.com/auth/datastore']);
   assert.ok(ttl > 0 && ttl <= 60);
   tokens.push(role);
   return Response.json({accessToken:'access-' + role, expireTime:new Date(Date.now() + ttl*1000 + 50).toISOString()});
  },
 });
}

test(finalOnly ? 'final fiscal import holds the window across lost outcome, restart, cleanup, expiry and separate readback' :
 'serverless operator persists claims through restart and uses independent readback and rollback', async t => {
 assert.equal(await readLocal(tx=>tx.get(markerPath)), null, 'fresh disposable emulator required');
 await runLocal(tx=>{tx.set(markerPath,dataset);for (const row of review.products) tx.set('n99Categories/synthetic/products/' + row.id,product);});
 const directory = await mkdtemp(join(tmpdir(), 'n99-do-test-'));
 let mf, namespace = 0;
 const start = async (enabled='enabled') => {
  if (mf) await mf.dispose();
  mf = new Miniflare(convertV4MiniflareOptions({
   modules:['production-fiscal-cloud-control','production-fiscal-cloud-policy','final-fiscal-window'].map(file=>({type:'ESModule',
    path:fileURLToPath(new URL('../backend/'+file+'.mjs', import.meta.url))})),
   compatibilityDate:workerConfig.compatibility_date, compatibilityFlags:workerConfig.compatibility_flags,
   durableObjects:{FISCAL_JOURNAL:{className:'FiscalCloudJournal', useSQLite:true}}, resourcePersistencePath:join(directory,String(namespace)),
   bindings:{N99_FISCAL_CONTROL_ORIGIN:origin, N99_FISCAL_REVIEWED_COMMIT:commit,
    N99_FISCAL_EXECUTE_ACTOR_ID:executeActorId, N99_FISCAL_READBACK_ACTOR_ID:readbackActorId,
    N99_FISCAL_CONTROL_ADMIN_TOKEN:adminToken, N99_FISCAL_CONTROL_TRUST:JSON.stringify(trust), N99_FISCAL_GOVERNANCE:governance, N99_FISCAL_EXECUTION_ENABLED:enabled},
   outboundService(request) {
    assert.equal(request.url, githubIssuer + '/.well-known/jwks');
    return Response.json({keys:[jwk]});
   },
  }));
  await mf.ready;
 };
 t.after(async()=>{if (mf) await mf.dispose();await rm(directory,{recursive:true,force:true});});
 const client = (staged, token) => createFiscalControlClient({origin, token, intentSha256:staged.intentSha256,
  fetcher:(url, options)=>mf.dispatchFetch(url, options)});
 const stage = async staged => {
  const admin = client(staged,adminToken);
  assert.equal((await admin('stage', {method:'POST', body:staged.bytes, headers:{'N99-Fiscal-Meta':JSON.stringify(staged.meta)}})).status, 201);
  return admin;
 };
 const execute = (staged, controls, credentials) => loadFiscalActionsOperation({...staged, commit, governance, control:controls, credentials});
 const readback = (staged, control, credentials) => reconcileFiscalActionsAttempt({...staged, governance, control, credentials, fetcher:firestoreFetch});

 if (finalOnly) {
  // Separate synthetic journal: cancellation must win or lose atomically against stage.
  await start('disabled');
  const sealedBatch='6'.repeat(32),sealedWindow='7'.repeat(32);
  const sealBody={batchId:sealedBatch,windowId:sealedWindow,commit};
  const abortRequest=(action,body=sealBody,token=adminToken)=>mf.dispatchFetch(origin+'/'+action+'/'+body.batchId+body.windowId,{
   method:action==='abortseal'?'POST':'GET',headers:{Authorization:'Bearer '+token},
   ...(action==='abortseal'?{body:JSON.stringify(body)}:{})});
  const syntheticStage=(batchId,windowId,intent='a'.repeat(64))=>{
   const bytes=Buffer.from('synthetic abort race packet');
   const meta={governance,operation:'apply',batchId,windowId,commit,leaseSha256:'b'.repeat(64),
    packetSha256:createHash('sha256').update(bytes).digest('hex'),expiresAt:Date.now()+60000};
   return mf.dispatchFetch(origin+'/stage/'+intent,{method:'POST',headers:{Authorization:'Bearer '+adminToken,'N99-Fiscal-Meta':JSON.stringify(meta)},body:bytes});
  };
  assert.equal((await abortRequest('abortseal',sealBody,'0'.repeat(64))).status,403);
  assert.equal((await abortRequest('abortstatus')).status,404);
  assert.equal((await abortRequest('abortseal',{...sealBody,commit:'0'.repeat(40)})).status,400);
  const sealed=await abortRequest('abortseal');assert.equal(sealed.status,201);
  const receipt=await sealed.json();assert.equal(receipt.state,'SEALED_NEVER_STAGED');assert.equal(receipt.releasePermitted,false);
  assert.deepEqual(await (await abortRequest('abortseal')).json(),receipt);
  assert.equal((await syntheticStage(sealedBatch,sealedWindow)).status,409);
  assert.equal((await syntheticStage(sealedBatch,'8'.repeat(32))).status,409);
  assert.equal((await syntheticStage('9'.repeat(32),sealedWindow)).status,409);
  assert.equal((await abortRequest('abortseal',{...sealBody,windowId:'8'.repeat(32)})).status,409);
  const ready=await abortRequest('abortready');assert.equal(ready.status,200);
  const readyReceipt=await ready.json();assert.equal(readyReceipt.noOpenFinalWindow,true);assert.equal(readyReceipt.noActivePacket,true);assert.equal(readyReceipt.releasePermitted,false);
  assert.equal((await abortRequest('abortready',sealBody,'0'.repeat(64))).status,403);
  const race={batchId:'8'.repeat(32),windowId:'9'.repeat(32),commit};
  const raced=await Promise.all([abortRequest('abortseal',race),syntheticStage(race.batchId,race.windowId)]);
  assert.deepEqual(raced.map(r=>r.status).sort(),[201,409]);
  const stagedBatch='a'.repeat(32),stagedWindow='b'.repeat(32);
  assert.equal((await syntheticStage(stagedBatch,stagedWindow,'c'.repeat(64))).status,201);
  assert.equal((await abortRequest('abortready')).status,409);
  assert.equal((await abortRequest('abortseal',{batchId:stagedBatch,windowId:stagedWindow,commit})).status,409);
  await start('disabled');
  assert.deepEqual(await (await abortRequest('abortstatus')).json(),receipt);
  assert.equal((await syntheticStage(sealedBatch,sealedWindow)).status,409);
  await start();
  assert.equal((await abortRequest('abortseal',{batchId:'d'.repeat(32),windowId:'e'.repeat(32),commit})).status,409);
  assert.equal((await abortRequest('abortready')).status,409);
  // Do not reuse synthetic test journal for the normal final import scenario.
  namespace++;
  await start();
  const interrupted = await prepare('apply','4'.repeat(32));
  const admin = await stage(interrupted);
  const control = client(interrupted,jwt('execute',interrupted.intentSha256));
  let requests = 0;
  const unknownMint = async ({role,principal,intentSha256,deadline}) => {
   if (role === 'writer') { requests++; throw Error('simulated lost issuer reply'); }
   return {principal,intentSha256,expiresAt:deadline,token:'access-reader'};
  };
  const operation = await execute(interrupted,control,unknownMint);
  const outcome = await createFiscalOperator(operation.runtime,adapters)(operation.input);
  assert.equal(outcome.status,'STOPPED_BEFORE_WRITE');
  assert.equal(outcome.automaticRetryAllowed,false);
  await assert.rejects(createFiscalOperator(operation.runtime,adapters)(operation.input), /already-claimed/);
  assert.equal(requests,1);
  await admin('revoke',{method:'POST'});
  await start('disabled');
  const held = await (await admin('status')).json();
  assert.equal(held.mint,'PENDING');
  assert.equal(held.writerExpiresAt,null);
  assert.equal(held.maintenance,'HELD');
  assert.equal((await admin('close',{method:'POST'})).status,409);
  assert.equal(await readLocal(tx=>tx.get('n99FiscalImports/'+interrupted.meta.batchId)),null);
 }
 if (!finalOnly) {
  await start('disabled');
  const canceled = await prepare('apply', '1'.repeat(32));
  const adminCanceled = await stage(canceled);
  const canceledControl = client(canceled, jwt('execute',canceled.intentSha256));
  assert.equal((await canceledControl('lease')).status,403);
  await start();
  assert.equal((await canceledControl('lease')).status,200);
  for (const invalid of [{aud:'https://elsewhere.test'}, {repository_id:'000000'}, {workflow_sha:'0'.repeat(40)},
   {event_name:'pull_request'}, {run_id:'bad'}, {actor_id:single?'999999':readbackActorId}, {sub:`repo:${fiscalRepo}:environment:n99-fiscal-execute`}]) {
   assert.equal((await client(canceled,jwt('execute',canceled.intentSha256,invalid))('lease')).status,403);
  }
  assert.equal((await client(canceled,jwt('execute','2'.repeat(64)))('lease')).status,403);
  const invalidSignature = jwt('execute',canceled.intentSha256);
  assert.equal((await client(canceled,invalidSignature.slice(0,-12)+'111111111111')('lease')).status,403);
  const prematureReader = client(canceled, jwt('readback',canceled.intentSha256));
  assert.equal((await prematureReader('claim',{method:'POST', body:'fixture'})).status,403);
  assert.equal((await prematureReader('packet')).status,404);
  const racing = await prepare('apply', '2'.repeat(32));
  await stage(racing);
  const contenders = ['1','2'].map(run_attempt=>client(racing,jwt('execute',racing.intentSha256,{run_attempt})));
  const claims = await Promise.all(contenders.map(control=>control('claim',{method:'POST',
   body:Buffer.from('opaque journal fixture'), headers:{'N99-Claim-Sha256':'e'.repeat(64)}})));
  assert.deepEqual(claims.map(response=>response.status).sort(),[201,409]);
  if (single) {
   namespace++; await start(); await stage(canceled);
  }
  const stoppedTokens = [];
  const stopAtClaim = async (action, options) => {
   const response = await canceledControl(action,options);
   if (action === 'claim') {
    assert.equal(response.status,201);
    assert.equal((await adminCanceled('revoke',{method:'POST'})).status,204);
   }
   return response;
  };
  const stopped = await execute(canceled,stopAtClaim,wifCredentials('execute',canceled,stoppedTokens));
  assert.equal((await createFiscalOperator(stopped.runtime,adapters)(stopped.input)).status,'STOPPED_BEFORE_WRITE');
  assert.deepEqual(stoppedTokens,['reader']);
  assert.deepEqual(await readLocal(tx=>tx.get(productPath)), product);
  assert.equal((await canceledControl('lease')).status,409);

 }
 if (single) namespace++;
 await start();
 const staged = await prepare('apply');
 if (!finalOnly) {
  const readerPolicy=fiscalWifPolicy('reader',projectNumber,commit,staged.intentSha256,executeActorId,readbackActorId,governance);
  const writerPolicy=fiscalWifPolicy('writer',projectNumber,commit,staged.intentSha256,executeActorId,readbackActorId,governance);
  assert.ok(readerPolicy.attributeCondition.includes(`assertion.actor_id == '${readbackActorId}'`));
  assert.ok(writerPolicy.attributeCondition.includes(`assertion.actor_id == '${executeActorId}'`));
  assert.ok(writerPolicy.attributeCondition.includes(staged.intentSha256));
  assert.ok(writerPolicy.members[0].endsWith('repo:anvarjonaxtamov70@274799966/optovik-n99@1445511995:environment:n99-fiscal-execute'));
  assert.ok(!writerPolicy.attributeCondition.includes('n99-fiscal-readback'));
  assert.throws(()=>fiscalWifPolicy('writer',projectNumber,commit,staged.intentSha256,executeActorId,executeActorId));
  assert.throws(()=>fiscalWifPolicy('writer',projectNumber,commit,staged.intentSha256,'100001','100001','single-owner-v2'));
  assert.ok(staged.bytes.length > 1024 * 1024, 'exercises multi-row SQLite packet');
 }
 const cli = single ? await finalFiscalCliFixture({t,directory,staged,origin,adminToken,trust,firestoreFetch,
  dispatch:(url,init)=>mf.dispatchFetch(url,init)}) : null;
 const admin = cli ? client(staged,adminToken) : await stage(staged);
 if (cli) {
  assert.equal((await cli.capture()).products,5);
  assert.equal((await cli.run('stage')).intentSha256,staged.intentSha256);
 }
 let rivalControl;
 if (single) {
  const rival = await prepare('apply','3'.repeat(32));
  await stage(rival);
  rivalControl = client(rival,jwt('execute',rival.intentSha256));
 }
 const control = client(staged,jwt('execute',staged.intentSha256)), tokens=[];
 const reader = client(staged,jwt('readback',staged.intentSha256));
 // Local interval is deliberately short. No token service is contacted in the final-only test.
 const simulatedCredential = async ({role,principal,intentSha256,deadline}) => {
  tokens.push(role);
  return {principal,intentSha256,expiresAt:deadline,token:'access-' + role};
 };
 const credential = finalOnly ? simulatedCredential : wifCredentials('execute',staged,tokens);
 const afterClaim = async (request) => {
  if (request.role === 'writer') assert.equal((await reader('original')).status,200);
  return credential(request);
 };
 const operation = await execute(staged,control,afterClaim);
 const failToReport = {...operation.runtime, async recordOutcome(){throw Error('simulated loss after commit');}};
 await assert.rejects(createFiscalOperator(failToReport,adapters)(operation.input), /fiscal-outcome-journal-failed-stop/);
 assert.deepEqual(tokens,['reader','writer']);
 assert.equal((await admin('result')).status,404);
 const updated = await readLocal(tx=>tx.get(productPath));
 assert.deepEqual({...updated, updatedAt:undefined}, {...product, updatedAt:undefined, revision:2, fiscal:review.products[0].fiscal});

 await start();
 const readerCredential = finalOnly ? simulatedCredential : wifCredentials('readback',staged,tokens);
 const {status, automaticRetryAllowed} = await readback(staged,reader,readerCredential);
 assert.equal(status,'COMMIT_VERIFIED');
 assert.equal(automaticRetryAllowed,false);
 assert.deepEqual(tokens,['reader','writer','reader']);
 const again = client(staged,jwt('execute',staged.intentSha256,{run_attempt:'2'}));
 const claim = await reader('original');
 const claimBytes = Buffer.from(await claim.arrayBuffer()), claimSha256 = claim.headers.get('N99-Claim-Sha256');
 const archived = {packet:staged.bytes, claim:claimBytes, key:staged.key, manifest:{
  intentSha256:staged.intentSha256, packetSha256:staged.meta.packetSha256, claimSha256,
  encryptedClaimSha256:createHash('sha256').update(claimBytes).digest('hex'),
 }};
 assert.equal(JSON.parse(openFiscalCloudArchive(archived).claimBytes).batchId,batch);
 assert.throws(()=>openFiscalCloudArchive({...archived,key:randomBytes(32)}));
 const duplicate = await again('claim',{method:'POST', body:claimBytes, headers:{'N99-Claim-Sha256':claimSha256}});
 assert.equal(duplicate.status,409);
 assert.equal((await again('outcome',{method:'POST',body:'{}'})).status,409);

 if (single) {
  const state = async () => cli ? cli.run('status') : (await admin('status')).json();
  const held = await state();
  assert.equal(held.maintenance,'HELD');
  assert.equal(held.mint,'ISSUED');
  assert.equal(held.readback,null); // incident readback cannot satisfy closeout
  const clash = await rivalControl('claim',{method:'POST', body:Buffer.from('synthetic'),
   headers:{'N99-Claim-Sha256':'e'.repeat(64)}});
  assert.equal(clash.status,409);
  assert.equal((await control('close',{method:'POST'})).status,403);
  assert.equal((await admin('close',{method:'POST'})).status,409);
  if (cli) {
   assert.equal((await cli.run('archive')).intentSha256,staged.intentSha256);
   assert.equal((await cli.run('revoke')).revoked,true);
  } else assert.equal((await admin('revoke',{method:'POST'})).status,204);
  await start('disabled');
  assert.equal((await reader('readpermit',{method:'POST'})).status,409);
  const receipt = {format:'n99-final-cleanup-v1',project:'optovikn99',intentSha256:staged.intentSha256,
   windowId:held.windowId,batchId:batch,latestWriterExpiresAt:held.writerExpiresAt,
   verifiedAt:Date.now(),freezeStillHeld:true,executionDisabled:true,writerWifDisabled:true,
   impersonationRemoved:true,iamPropagationVerified:true,issuanceInventoryComplete:true,
   packetAndClaimArchived:true,proofs:syntheticProofs(cleanupProofNames)};
  const cleanup = () => admin('cleanup',{method:'POST',body:JSON.stringify(receipt)});
  assert.equal((await cleanup()).status,409);
  await new Promise(resolve => setTimeout(resolve, Math.max(0,held.writerExpiresAt-Date.now()+25)));
  receipt.verifiedAt = Date.now();
  if (cli) assert.equal((await cli.cleanup(receipt)).cleanupVerified,true);
  else assert.equal((await cleanup()).status,201);
  assert.equal((await admin('close',{method:'POST'})).status,409);
  const unavailableReader = await reconcileFiscalActionsAttempt({...staged,governance,control:reader,
   credentials:readerCredential,fetcher:async()=>{throw Error('simulated readback outage');}});
  assert.equal(unavailableReader.status,'INDETERMINATE');
  assert.equal((await admin('close',{method:'POST'})).status,409);
  const observed = await readback(staged,reader,readerCredential);
  assert.equal(observed.status,'COMMIT_VERIFIED');
  assert.equal(observed.closeoutRead,true);
  await start('disabled');
  if (cli) assert.equal((await cli.run('close')).maintenance,'RELEASE_PERMITTED');
  else assert.equal((await admin('close',{method:'POST'})).status,201);
  assert.equal((await state()).maintenance,'RELEASE_PERMITTED');
  assert.equal((await admin('close',{method:'POST'})).status,409);
  if (finalOnly) return;
  await start();
 }
 const audit = await readLocal(tx=>tx.get('n99FiscalImports/'+batch));
 const undo = await prepare('rollback',batch,fiscalDigest(audit));
 const undoAdmin = await stage(undo);
 const undoControl = client(undo,jwt('execute',undo.intentSha256));
 const reversed = await execute(undo,undoControl,wifCredentials('execute',undo,tokens));
 assert.equal((await createFiscalOperator(reversed.runtime,adapters)(reversed.input)).status,'COMMIT_VERIFIED');
 assert.equal((await (await undoAdmin('result')).json()).status,'COMMIT_VERIFIED');
 const restored = await readLocal(tx=>tx.get(productPath));
 assert.deepEqual({...restored,updatedAt:undefined},{...product,updatedAt:undefined,revision:3});
 assert.deepEqual(await readLocal(tx=>tx.get('n99FiscalImports/'+batch)),audit);
});
