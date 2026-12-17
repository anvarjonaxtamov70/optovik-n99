// Offline verification only. No deployment, restore, credentials or network.
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {verifyLogicalBackup} from '../backend/production-drain-backup-review.mjs';
const LIMIT=9*1024*1024;
async function privateJson(path,limit){
 const handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{
  const s=await handle.stat();
  if(!s.isFile()||s.size<=0||s.size>limit)throw Error('INVALID_FILE');
  if(process.platform!=='win32'&&(s.mode&0o077)!==0)throw Error('PRIVATE_FILE_REQUIRED');
  const data=Buffer.alloc(s.size+1);let offset=0;
  while(offset<data.length){
   const {bytesRead}=await handle.read(data,offset,data.length-offset,offset);
   if(bytesRead===0)break;offset+=bytesRead;
  }
  const after=await handle.stat();
  if(offset!==s.size||after.size!==s.size||after.mtimeMs!==s.mtimeMs||after.ctimeMs!==s.ctimeMs)throw Error('FILE_CHANGED');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,offset)));
 }finally{await handle.close();}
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
