// Synthetic Workerd + disposable Firestore. No remote requests or real data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {drainEvidenceMessage} from '../backend/production-drain-evidence.mjs';
import {readDrainCommitReceipt} from '../backend/production-drain-readback.mjs';
import {trackedRunner} from '../backend/production-drain.mjs';
import {isLocalFirestoreHost,localFirestoreRunner,productionFirestoreBusinessRunner} from '../backend/firestore-rest.mjs';
const host=process.env.FIRESTORE_EMULATOR_HOST;
if(!isLocalFirestoreHost(host)||!process.env.N99_MINIFLARE_ENTRY)throw Error('Disposable Firestore and Workerd required');
const {Miniflare,convertV4MiniflareOptions}=await import(process.env.N99_MINIFLARE_ENTRY);
const fixture="import {N99DrainJournal,N99DrainAnchor,drainClient} from './production-drain.mjs'; export {N99DrainJournal,N99DrainAnchor}; export default {async fetch(request,env){try{return Response.json(await drainClient(env)(await request.json()));}catch{return new Response(null,{status:503});}}};";
const production='projects/optovikn99/',demo='projects/demo-n99-firestore/';
const endpoint='https://firestore.googleapis.com/v1/'+production;
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_FIRESTORE_CANDIDATE:'disabled',N99_PRODUCTION_AUTH:'enabled',N99_PRODUCTION_WRITES:'enabled',N99_PAYME_MODE:'disabled',N99_PRODUCTION_CUTOVER_ID:'c'.repeat(32),N99_PRODUCTION_SOURCE_SHA256:'d'.repeat(64)};
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:env.N99_PRODUCTION_CUTOVER_ID,sourceSha256:env.N99_PRODUCTION_SOURCE_SHA256,documents:1};
const path='n99Categories/drainfixture/products/item';
const product={nomi:'Synthetic lamp',artikul:'SYN',birlik:'dona',revision:1,narxi:150,qoldiq:6};
const local=()=>localFirestoreRunner({host,deadline:Date.now()+30000});
const adapter=async(url,options)=>{
 assert.ok(url.startsWith(endpoint));
 assert.equal(options.headers.Authorization,'Bearer synthetic-writer');
 const target=new URL(url).pathname.replace(production,demo);
 const response=await fetch('http://'+host+target,{...options,redirect:'error',headers:{...options.headers,Authorization:'Bearer owner'},body:options.body.replaceAll(production,demo)});
 return new Response((await response.text()).replaceAll(demo,production),{status:response.status});
};
test('real transaction is counted, concurrent freeze denies admission, ambiguous commit persists across Workerd restart',{timeout:120000},async t=>{
 // Workerd resolves module paths relative to the repository working directory.
 // Keep the disposable module files inside that root, not in the OS temp directory.
 const dir=await mkdtemp(join(fileURLToPath(new URL('../',import.meta.url)),'.n99-drain-fixture-'));let mf;
 t.after(async()=>{if(mf)await mf.dispose();await rm(dir,{recursive:true,force:true});});
 await writeFile(join(dir,'fixture.mjs'),fixture);
 await writeFile(join(dir,'production-drain.mjs'),await readFile(new URL('../backend/production-drain.mjs',import.meta.url)));
 await writeFile(join(dir,'production-drain-evidence.mjs'),await readFile(new URL('../backend/production-drain-evidence.mjs',import.meta.url)));
 const readerKey=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']),ownerKey=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
 const rawHex=bytes=>Buffer.from(bytes).toString('hex');
 const reviewedCommit='a'.repeat(40);
 const start=async(bootstrap='disabled',reconciliation='disabled')=>{
  mf=new Miniflare(convertV4MiniflareOptions({
   modules:['fixture','production-drain','production-drain-evidence'].map(x=>({type:'ESModule',path:join(dir,x+'.mjs')})),
   compatibilityDate:'2026-11-27',durableObjects:{N99_DRAIN_JOURNAL:{className:'N99DrainJournal',useSQLite:true},N99_DRAIN_ANCHOR:{className:'N99DrainAnchor',useSQLite:true}},
   bindings:{N99_DRAIN_EPOCH:'f'.repeat(64),N99_DRAIN_INTERNAL_ADMIN_TOKEN:'9'.repeat(64),N99_DRAIN_BOOTSTRAP:bootstrap,N99_DRAIN_RECONCILIATION_ENABLED:reconciliation,N99_DRAIN_REVIEWED_COMMIT:reviewedCommit,N99_DRAIN_READER_PUBLIC_KEY:rawHex(await crypto.subtle.exportKey('raw',readerKey.publicKey)),N99_DRAIN_OWNER_PUBLIC_KEY:rawHex(await crypto.subtle.exportKey('raw',ownerKey.publicKey))},
   resourcePersistencePath:join(dir,'state'),outboundService(){throw Error('Unexpected external network');}
  }));await mf.ready;
 };
 await start();
 const gate=async op=>{
  const r=await mf.dispatchFetch('https://fixture.invalid/',{method:'POST',body:JSON.stringify(op)});
  if(r.status!==200)throw Error('gate blocked');return r.json();
 };
 const tracked=(fetcher=adapter)=>trackedRunner(f=>productionFirestoreBusinessRunner({env,token:'synthetic-writer',deadline:Date.now()+30000,fetcher:f}),{gate,fetcher});
 await assert.rejects(tracked()(()=>assert.fail('Uninitialized journal admitted work')));
 await mf.dispose();mf=null;await start('enabled');
 await assert.rejects(gate({type:'admit',id:'0'.repeat(32)}));
 await gate({type:'provision'});
 await mf.dispose();mf=null;await start();
 await assert.rejects(gate({type:'provision'}));
 await local()(async tx=>{tx.set('n99Settings/dataset',marker);tx.set(path,product);});
 const hold={type:'hold',windowId:'a'.repeat(32),batchId:'b'.repeat(32)};
 let entered,release;
 const atCommit=new Promise(r=>entered=r),resume=new Promise(r=>release=r);
 const work=tracked(async(url,opt)=>{if(url.endsWith(':commit')){entered();await resume;}return adapter(url,opt);})(async tx=>{const p=await tx.get(path);tx.set(path,{...p,qoldiq:5});});
 try{
  await Promise.race([atCommit,work.then(()=>{throw Error('Expected commit not reached');})]);
  const held=await gate(hold);assert.equal(held.trackedInFlight,1);assert.equal(held.controlledDrain,false);
  await assert.rejects(tracked()(()=>assert.fail('Held journal admitted work')));
 }finally{release();await work;}
 assert.equal((await gate({type:'status'})).controlledDrain,true);
 assert.equal((await local()(tx=>tx.get(path),{readOnly:true})).qoldiq,5);
 // The test fixture calls the private DO directly. Real release goes through
 // authenticated exact-intent Control Worker verification, covered by unit tests.
 await gate({type:'release',windowId:hold.windowId,batchId:hold.batchId});
 await assert.rejects(gate(hold));
 await assert.rejects(tracked(async(url,opt)=>{
  const r=await adapter(url,opt);
  if(url.endsWith(':commit')){assert.equal(r.status,200);throw Error('Simulated lost commit response');}
  return r;
 })(async tx=>{const p=await tx.get(path);tx.set(path,{...p,qoldiq:4});}));
 assert.equal((await local()(tx=>tx.get(path),{readOnly:true})).qoldiq,4);
 const hold2={type:'hold',windowId:'e'.repeat(32),batchId:'f'.repeat(32)};
 const before=await gate(hold2);assert.equal(before.uncertain,1);assert.equal(before.controlledDrain,false);
 await mf.dispose();mf=null;await start();
 assert.deepEqual(await gate({type:'status'}),before);
 const [operation]=(await gate({type:'inspect'})).unresolved;
 const independentRead=async(url,opt)=>{
  assert.equal(opt.headers.Authorization,'Bearer synthetic-reader');
  assert.ok(!url.endsWith(':commit'));
  return adapter(url,{...opt,headers:{...opt.headers,Authorization:'Bearer synthetic-writer'}});
 };
 const verify=record=>readDrainCommitReceipt({token:'synthetic-reader',deadline:Date.now()+30000,epoch:before.epoch,operation:record,fetcher:independentRead});
 const observed=await verify(operation);
 assert.equal(observed.status,'COMMIT_RECEIPT_VERIFIED');assert.equal(observed.settlementPermitted,false);
 assert.equal((await verify({...operation,commitSha256:'0'.repeat(64)})).status,'RECEIPT_CONFLICT');
 assert.equal((await verify({...operation,operationId:'0'.repeat(32)})).status,'NO_RECEIPT_OBSERVED');
 assert.deepEqual(await gate({type:'status'}),before);
 await assert.rejects(gate({type:'release',windowId:hold2.windowId,batchId:hold2.batchId}));
 await mf.dispose();mf=null;await start('enabled');
 await assert.rejects(gate({type:'provision'}));
 await mf.dispose();mf=null;await start();
 assert.deepEqual(await gate({type:'status'}),before);
 const checkedAt=observed.checkedAt,record={format:'n99-drain-reconciliation-v1',project:'optovikn99',reviewedCommit,epoch:before.epoch,batchId:hold2.batchId,windowId:hold2.windowId,operationId:operation.operationId,attempt:operation.attempt,commitSha256:operation.commitSha256,checkedAt,expiresAt:checkedAt+120000,status:observed.status,evidenceSha256:rawHex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(observed)))),action:'SETTLE_CONFIRMED_OPERATION'};
 const sign=async(role,key)=>{
  const prefix=new TextEncoder().encode('N99-DRAIN-EVIDENCE-V1:'+role+':'),message=drainEvidenceMessage(record);
  const signed=new Uint8Array(prefix.length+message.length);signed.set(prefix);signed.set(message,prefix.length);
  return rawHex(await crypto.subtle.sign('Ed25519',key.privateKey,signed));
 };
 const reconcile={type:'reconcile',record,readerSignature:await sign('reader',readerKey),ownerSignature:await sign('owner',ownerKey)};
 await assert.rejects(gate(reconcile)); // default disabled
 await mf.dispose();mf=null;await start('disabled','enabled');
 await assert.rejects(gate({...reconcile,ownerSignature:reconcile.readerSignature}));
 const reconciled=await gate(reconcile);
 assert.equal(reconciled.mode,'held');assert.equal(reconciled.controlledDrain,true);assert.equal(reconciled.releasePermitted,false);
 await mf.dispose();mf=null;await start('disabled','enabled');
 assert.equal((await gate({type:'status'})).mode,'held');
 assert.equal((await gate({type:'status'})).trackedInFlight,0);
 await assert.rejects(gate(reconcile));await assert.rejects(gate({type:'admit',id:'1'.repeat(32)}));
});
