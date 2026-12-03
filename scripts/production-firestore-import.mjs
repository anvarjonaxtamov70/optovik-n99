// Operator-only, fixed production destination. Offline review is the default.
import {readFile,stat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseBackupKey,openBackup,MAX_BACKUP_BYTES} from './backup-crypto.mjs';
import {planFirestoreImport} from '../backend/firestore-migration.mjs';
import {documentFields} from '../backend/firestore-rest.mjs';
import {paths} from '../backend/firestore-orders.mjs';
const target='projects/optovikn99/databases/(default)/documents';
const base='https://firestore.googleapis.com/v1/'+target;
const ok=(v,message='migration-refused')=>{if(!v)throw Error(message);};
export function buildProductionImport(bytes){
 ok(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=MAX_BACKUP_BYTES);
 const root=JSON.parse(bytes.toString('utf8'));
 const plan=planFirestoreImport(root);
 ok(plan.excludedRoots.every(k=>k==='backup_tovarlar_namuna')&&plan.excludedSettings.every(k=>k==='private'),'unreviewed-exclusions');
 const shop=plan.docs.get(paths.settings);
 ok(Object.keys(root.settings.shop).every(k=>Object.hasOwn(shop,k)),'unreviewed-shop-fields');
 // Legacy Payme orders require their transaction ledger to be reconciled separately.
 for(const group of Object.values(root.orders??{}))for(const order of Object.values(group))ok(order.tolov!=='payme','legacy-payme-order');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 ok(!plan.docs.has(paths.dataset));
 plan.docs.set(paths.dataset,{kind:'production',version:1,state:'imported-not-active',sourceSha256:sha256,documents:plan.counts.documents});
 const expected=new Map([...plan.docs].map(([path,value])=>[target+'/'+path,documentFields(path,value)]));
 const writes=[...expected].map(([name,fields])=>({update:{name,fields},currentDocument:{exists:false}}));
 ok(writes.length>1&&writes.length<=500);
 const body=JSON.stringify({writes});
 ok(Buffer.byteLength(body)<=4*1024*1024,'migration-size-limit');
 return {sha256,expected,body,report:{...plan.counts,markerDocuments:1,totalWrites:writes.length,excludedRoots:plan.excludedRoots,excludedSettings:plan.excludedSettings,omittedShopFields:0,sourceSha256:sha256,project:'optovikn99',activation:false}};
}
export async function runProductionImport(bytes,{mode='review',approvedSha256,confirmation,token,fetcher=fetch,emulatorHost=process.env.FIRESTORE_EMULATOR_HOST}={}){
 const plan=buildProductionImport(bytes);
 if(mode==='review')return {...plan.report,mode,productionWrites:0};
 ok(!emulatorHost&&['apply','verify'].includes(mode)&&approvedSha256===plan.sha256,'approval-required');
 ok(typeof token==='string'&&token.length>0&&token.length<=16384&&!/\s/.test(token),'operator-token-required');
 if(mode==='apply')ok(confirmation==='IMPORT_OPTOVIKN99_FROZEN_SOURCE','approval-required');
 async function post(method,body){
  const response=await fetcher(base+':'+method,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body,signal:AbortSignal.timeout(30000)});
  ok(response.ok);
  return response.json();
 }
 const verify=async()=>{
  const rows=await post('batchGet',JSON.stringify({documents:[...plan.expected.keys()]}));
  const remaining=new Map(plan.expected);
  ok(Array.isArray(rows)&&rows.length===remaining.size);
  for(const row of rows){
   const d=row?.found;
   ok(d&&remaining.has(d.name)&&isDeepStrictEqual(d.fields,remaining.get(d.name)));
   remaining.delete(d.name);
  }
  ok(remaining.size===0);
 };
 if(mode==='verify'){
  await verify();
  return {...plan.report,mode,verified:plan.expected.size,productionWrites:0};
 }
 // Source must be frozen and the target's write identity exclusive. This check
 // is not a lock against unrelated concurrent privileged writers.
 const collections=await post('listCollectionIds',JSON.stringify({pageSize:1}));
 ok(collections&&typeof collections==='object'&&!Array.isArray(collections)&&
 (collections.collectionIds===undefined||(Array.isArray(collections.collectionIds)&&collections.collectionIds.length===0))&&!collections.nextPageToken,'target-not-empty');
 try{
  // Single atomic commit; every document including the marker is create-only.
  // Do not retry an ambiguous response or delete documents automatically.
  const committed=await post('commit',plan.body);
  ok(Array.isArray(committed.writeResults)&&committed.writeResults.length===plan.expected.size);
  await verify();
 }catch{throw Error('commit-outcome-uncertain-run-verify-only');}
 return {...plan.report,mode,verified:plan.expected.size,productionWrites:plan.expected.size};
}
async function bounded(path,max){
 const info=await stat(path);ok(info.isFile()&&info.size<=max);
 const data=await readFile(path);ok(data.length<=max);return data;
}
async function main(){
 let key,bytes;
 try{
  const [mode,keyFile,backup,approvedSha256,confirmation,...extra]=process.argv.slice(2);
  ok(['review','apply','verify'].includes(mode)&&keyFile?.endsWith('.key')&&backup?.endsWith('.n99backup')&&!extra.length);
  ok(mode!=='review'||(!approvedSha256&&!confirmation));
  key=parseBackupKey((await bounded(keyFile,100)).toString('utf8'));
  bytes=openBackup(await bounded(backup,MAX_BACKUP_BYTES+64),key).bytes;
  console.log(JSON.stringify(await runProductionImport(bytes,{mode,approvedSha256,confirmation,token:process.env.N99_IMPORT_ACCESS_TOKEN})));
 }catch(e){
  const safe=new Set(['approval-required','operator-token-required','unreviewed-exclusions','unreviewed-shop-fields','legacy-payme-order','migration-size-limit','target-not-empty','commit-outcome-uncertain-run-verify-only']);
  console.error(safe.has(e.message)?e.message:'migration-refused');
  process.exitCode=1;
 }finally{key?.fill(0);bytes?.fill(0);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
