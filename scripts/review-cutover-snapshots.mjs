import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {parseBackupKey,MAX_BACKUP_BYTES} from './backup-crypto.mjs';
import {reviewCutoverSnapshots} from './cutover-snapshot-review.mjs';
async function bounded(path,max){
 const f=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
 try{
  const a=await f.stat({bigint:true});if(!a.isFile()||a.size>BigInt(max))throw Error('invalid-input');
  const b=Buffer.alloc(Number(a.size)+1);let n=0;
  while(n<b.length){const {bytesRead}=await f.read(b,n,b.length-n,null);if(!bytesRead)break;n+=bytesRead;}
  const z=await f.stat({bigint:true});if(BigInt(n)!==a.size||a.size!==z.size||a.mtimeNs!==z.mtimeNs||a.ctimeNs!==z.ctimeNs)throw Error('unstable-input');
  return b.subarray(0,n);
 }finally{await f.close();}
}
const sensitive=[];
async function read(path,max){const b=await bounded(path,max);sensitive.push(b);return b;}
async function key(path){const k=parseBackupKey((await read(path,100)).toString('utf8'));sensitive.push(k);return k;}
try{
 const [oldKey,oldBackup,newKey,newBackup,draftPath,...extra]=process.argv.slice(2);
 if(extra.length||!oldKey?.endsWith('.key')||!newKey?.endsWith('.key')||!oldBackup?.endsWith('.n99backup')||!newBackup?.endsWith('.n99backup')||!draftPath?.endsWith('.json'))throw Error('invalid-input');
 const result=reviewCutoverSnapshots(await read(oldBackup,MAX_BACKUP_BYTES+64),await key(oldKey),await read(newBackup,MAX_BACKUP_BYTES+64),await key(newKey),JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await read(draftPath,1024*1024))));
 console.log(JSON.stringify(result,null,2));process.exitCode=result.draftStillMatches?0:2;
}catch{console.error('CUTOVER SNAPSHOT REVIEW REFUSED');process.exitCode=1;}
finally{for(const b of sensitive)b.fill(0);}
