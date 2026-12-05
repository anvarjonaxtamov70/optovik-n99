// Offline operator CLI. No network, credentials, file writes or ledger mutations.
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {reconcileFiscalReceipts} from '../backend/payme-receipt-reconciliation.mjs';
const MAX=16*1024*1024;
async function read(path){
 const file=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
 try{
  const before=await file.stat({bigint:true});
  if(!before.isFile()||before.size>BigInt(MAX))throw Error('invalid-input');
  const buf=Buffer.alloc(Number(before.size)+1);let used=0;
  while(used<buf.length){
   const {bytesRead}=await file.read(buf,used,buf.length-used,null);
   if(!bytesRead)break;used+=bytesRead;
  }
  const after=await file.stat({bigint:true});
  if(BigInt(used)!==before.size||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs)throw Error('unstable-input');
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,used)));
  return {data,dev:before.dev,ino:before.ino};
 }finally{await file.close();}
}
try{
 if(process.argv.length!==4)throw Error('invalid-input');
 const a=await read(process.argv[2]),b=await read(process.argv[3]);
 if(a.dev===b.dev&&a.ino===b.ino)throw Error('same-input');
 const out=reconcileFiscalReceipts({merchant:a.data,provider:b.data});
 console.log(JSON.stringify(out,null,2));
 process.exitCode=out.readyForReview?0:2;
}catch{
 console.error('FISCAL RECONCILIATION INPUT INVALID OR UNAVAILABLE');
 process.exitCode=1;
}
