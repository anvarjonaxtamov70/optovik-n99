import {open} from 'node:fs/promises';
import {auditFiscalCatalog} from '../backend/payme-fiscal-audit.mjs';
try{
 if(process.argv.length!==3)throw Error('invalid-input');
 const file=await open(process.argv[2],'r');
 let raw;
 try{
  const max=16*1024*1024;
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>max)throw Error('invalid-input');
  const b=Buffer.alloc(max+1);
  let n=0;
  while(n<b.length){const r=await file.read(b,n,b.length-n,null);if(!r.bytesRead)break;n+=r.bytesRead;}
  if(n>max)throw Error('invalid-input');
  raw=JSON.parse(b.subarray(0,n).toString('utf8'));
 }finally{await file.close();}
 const result=auditFiscalCatalog(raw);
 console.log(JSON.stringify(result,null,2));
 process.exitCode=result.formatReady?0:2;
}catch{
 console.error('FISCAL CATALOG INPUT INVALID OR UNAVAILABLE');
 process.exitCode=1;
}
