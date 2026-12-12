// One read-only operator command for the encrypted RTDB backup; no network.
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {parseBackupKey,MAX_BACKUP_BYTES} from './backup-crypto.mjs';
import {reviewProductionReadiness} from './production-readiness-review.mjs';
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
let key,keyBytes,envelope;
try{
 const [keyFile,backupFile,manifestFile,...extra]=process.argv.slice(2);
 if(!keyFile?.endsWith('.key')||!backupFile?.endsWith('.n99backup')||extra.length)throw Error('invalid-input');
 keyBytes=await bounded(keyFile,100);key=parseBackupKey(keyBytes.toString('utf8'));
 envelope=await bounded(backupFile,MAX_BACKUP_BYTES+64);
 const manifest=manifestFile===undefined?undefined:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await bounded(manifestFile,16*1024*1024)));
 const report=reviewProductionReadiness(envelope,key,manifest);
 console.log(JSON.stringify(report,null,2));process.exitCode=report.offlineReviewPassed?0:2;
}catch{console.error('PRODUCTION READINESS INPUT INVALID OR UNAVAILABLE');process.exitCode=1;}
finally{key?.fill(0);keyBytes?.fill(0);envelope?.fill(0);}
