// Local operator CLI: normalized JSON snapshots only; read-only, no network.
import {open} from 'node:fs/promises';
import {reconcilePaymeStatements} from '../backend/payme-reconciliation.mjs';
async function read(path){
 const file=await open(path,'r');
 try{
  const info=await file.stat();
  if(!info.isFile()||info.size>4*1024*1024)throw Error('invalid-input');
  const buffer=Buffer.alloc(4*1024*1024+1);
  let used=0;
  while(used<buffer.length){
   const {bytesRead}=await file.read(buffer,used,buffer.length-used,null);
   if(!bytesRead)break;
   used+=bytesRead;
  }
  if(used>=buffer.length)throw Error('invalid-input');
  return JSON.parse(buffer.subarray(0,used).toString('utf8'));
 }finally{await file.close();}
}
try{
 if(process.argv.length!==4)throw Error('invalid-input');
 const merchant=await read(process.argv[2]),provider=await read(process.argv[3]);
 const result=reconcilePaymeStatements({merchant,provider});
 console.log(JSON.stringify(result,null,2));
 process.exitCode=result.equal?0:2;
}catch{
 console.error('RECONCILIATION INPUT INVALID OR UNAVAILABLE');
 process.exitCode=1;
}
