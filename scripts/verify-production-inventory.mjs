import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {parseBackupKey,openBackup,MAX_BACKUP_BYTES} from './backup-crypto.mjs';
import {verifyProductionInventory} from './production-target-inventory.mjs';
const sensitive=[];
async function read(path,max){
 const f=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
 try{
  const a=await f.stat({bigint:true});if(!a.isFile()||a.size>BigInt(max))throw Error('inventory-refused');
  const b=Buffer.alloc(Number(a.size)+1);sensitive.push(b);let n=0;
  while(n<b.length){const {bytesRead}=await f.read(b,n,b.length-n,null);if(!bytesRead)break;n+=bytesRead;}
  const z=await f.stat({bigint:true});if(BigInt(n)!==a.size||a.size!==z.size||a.mtimeNs!==z.mtimeNs||a.ctimeNs!==z.ctimeNs)throw Error('inventory-refused');
  return b.subarray(0,n);
 }finally{await f.close();}
}
try{
 const [keyFile,backup,approvedSha256,...extra]=process.argv.slice(2);
 if(extra.length||!keyFile?.endsWith('.key')||!backup?.endsWith('.n99backup')||!(/^[a-f0-9]{64}$/).test(approvedSha256??''))throw Error('inventory-refused');
 const key=parseBackupKey((await read(keyFile,100)).toString('utf8'));sensitive.push(key);
 const {bytes}=openBackup(await read(backup,MAX_BACKUP_BYTES+64),key);sensitive.push(bytes);
 const result=await verifyProductionInventory(bytes,{approvedSha256,token:process.env.N99_IMPORT_ACCESS_TOKEN});
 console.log(JSON.stringify(result,null,2));
}catch(e){
 const safe=new Set(['inventory-source-mismatch','inventory-token-required','inventory-http-failed','inventory-limit','inventory-unexpected-collection','inventory-missing-collection','inventory-unexpected-document','inventory-missing-document','inventory-field-mismatch']);
 console.error(safe.has(e?.message)?e.message:'inventory-refused');process.exitCode=1;
}finally{for(const b of sensitive)b.fill(0);}
