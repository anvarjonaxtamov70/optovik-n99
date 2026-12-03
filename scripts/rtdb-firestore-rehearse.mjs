// Local-only RTDB -> Firestore rehearsal. Never writes to a remote project.
import {readFile,stat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseBackupKey,openBackup,MAX_BACKUP_BYTES} from './backup-crypto.mjs';
import {planFirestoreImport} from '../backend/firestore-migration.mjs';
import {documentFields,isLocalFirestoreHost} from '../backend/firestore-rest.mjs';
const ok=v=>{if(!v)throw new Error('Local migration rehearsal failed');};
export async function rehearseRtdb(root,{host,fetcher=fetch,namespace='demo-n99-restore-'+randomBytes(6).toString('hex')}={}){
 ok(isLocalFirestoreHost(host)&&/^demo-n99-restore-[a-f0-9]{12}$/.test(namespace));
 const plan=planFirestoreImport(root);
 // Only reviewed exclusions are permitted. Private settings and historical backup
 // remain in the original encrypted RTDB envelope; never seed a synthetic marker.
 ok(plan.excludedRoots.every(k=>k==='backup_tovarlar_namuna')&&plan.excludedSettings.every(k=>k==='private'));
 const target='projects/'+namespace+'/databases/(default)/documents';
 const base='http://127.0.0.1:8080/v1/'+target;
 const expected=new Map([...plan.docs].map(([path,value])=>[target+'/'+path,documentFields(path,value)]));
 ok(expected.size>0&&expected.size<=500);
 const writes=[...expected].map(([name,fields])=>({update:{name,fields},currentDocument:{exists:false}}));
 const body=JSON.stringify({writes});
 ok(Buffer.byteLength(body)<=4*1024*1024);
 async function post(method,body){
  const response=await fetcher(base+':'+method,{method:'POST',redirect:'error',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body,signal:AbortSignal.timeout(30000)});
  ok(response.ok);return response.json();
 }
 // Small snapshot: one atomic create-only commit, no overwrite and no automatic replay.
 const result=await post('commit',body);
 ok(Array.isArray(result.writeResults)&&result.writeResults.length===expected.size);
 const rows=await post('batchGet',JSON.stringify({documents:[...expected.keys()]}));
 ok(Array.isArray(rows)&&rows.length===expected.size);
 for(const row of rows){
  const doc=row?.found;
  ok(doc&&expected.has(doc.name)&&isDeepStrictEqual(doc.fields,expected.get(doc.name)));
  expected.delete(doc.name);
 }
 ok(expected.size===0);
 const shop=plan.docs.get('n99Settings/shop');
 return {...plan.counts,restored:writes.length,verified:writes.length,
  excludedRoots:plan.excludedRoots,excludedSettings:plan.excludedSettings,
  omittedShopFields:Object.keys(root.settings.shop).filter(k=>!Object.hasOwn(shop,k)).length,
  environment:'local-emulator',productionWrites:0};
}
async function bounded(path,max){
 const info=await stat(path);ok(info.isFile()&&info.size<=max);
 const data=await readFile(path);ok(data.length<=max);return data;
}
async function main(){
 let key,bytes;
 try{
  const [keyFile,backup,...extra]=process.argv.slice(2);
  ok(!extra.length&&keyFile?.endsWith('.key')&&backup?.endsWith('.n99backup')&&isLocalFirestoreHost(process.env.FIRESTORE_EMULATOR_HOST));
  key=parseBackupKey((await bounded(keyFile,100)).toString('utf8'));
  bytes=openBackup(await bounded(backup,MAX_BACKUP_BYTES+64),key).bytes;
  console.log(JSON.stringify(await rehearseRtdb(JSON.parse(bytes.toString('utf8')),{host:process.env.FIRESTORE_EMULATOR_HOST})));
 }catch{console.error('Local RTDB migration rehearsal failed. No remote writes attempted.');process.exitCode=1;}
 finally{key?.fill(0);bytes?.fill(0);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
