// Offline verification only. No deployment, restore, credentials or network.
import {readFile,lstat} from 'node:fs/promises';
import {verifyLogicalBackup} from '../backend/production-drain-backup-review.mjs';
const LIMIT=9*1024*1024;
async function privateJson(path,limit){
 const s=await lstat(path);
 if(!s.isFile()||s.isSymbolicLink()||s.size<=0||s.size>limit)throw Error('INVALID_FILE');
 if(process.platform!=='win32'&&(s.mode&0o077)!==0)throw Error('PRIVATE_FILE_REQUIRED');
 const data=await readFile(path);
 if(data.length!==s.size||data.length>limit)throw Error('FILE_CHANGED');
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
}
try{
 if(process.argv.length!==4)throw Error('ARGUMENTS');
 const expected=await privateJson(process.argv[2],4096);
 const bundle=await privateJson(process.argv[3],LIMIT);
 const result=await verifyLogicalBackup(bundle,expected);
 console.log(JSON.stringify(result));
}catch{
 console.error('SAFE STOP | LOGICAL BACKUP NOT VERIFIED | NO RELEASE');
 process.exitCode=1;
}
