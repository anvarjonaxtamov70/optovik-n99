// Non-root offline-host operator CLI; explicit existing Reader credential only.
// No IAM changes, token generation, imports, deploys or payment configuration.
import {open,lstat,realpath} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {readPrivateHostFile} from '../backend/production-fiscal-host.mjs';
import {prepareReaderSnapshot} from '../backend/production-fiscal-reader-snapshot.mjs';
let key;
async function privateDir(p){
 const s=await lstat(p);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)!==0||await realpath(p)!==p)throw Error('private-directory');
}
try{
 const [operation,batchId,count,outArg,keyArg,confirm,...extra]=process.argv.slice(2);
 if(process.platform!=='linux'||process.getuid()===0||process.stdin.isTTY||extra.length||
    !['apply','rollback'].includes(operation)||!/^[a-f0-9]{32}$/.test(batchId??'')||
    !/^(?:[1-9]|1[0-9]|20)$/.test(count??'')||!outArg||!keyArg||confirm!=='CAPTURE_READ_ONLY')throw Error('usage');
 process.umask(0o077);
 const out=resolve(outArg),keyPath=resolve(keyArg);
 if(dirname(out)===dirname(keyPath))throw Error('separate-key-directory');
 await privateDir(dirname(out));await privateDir(dirname(keyPath));
 try{await lstat(out);throw Error('output-exists');}catch(e){if(e.code!=='ENOENT')throw e;}
 key=await readPrivateHostFile(keyPath,32);
 if(key.length!==32)throw Error('key');
 let token='';
 for await(const chunk of process.stdin){token+=chunk.toString('utf8');if(token.length>16384)throw Error('token-limit');}
 token=token.trim();
 const {envelope,report}=await prepareReaderSnapshot({token,key,batchId,operation,expectedProducts:Number(count),deadline:Date.now()+45000});
 token='';
 const f=await open(out,'wx',0o600);
 try{await f.writeFile(envelope);await f.sync();}finally{await f.close();envelope.fill(0);}
 console.log(JSON.stringify(report,null,2));
}catch{
 console.error('FISCAL READER SNAPSHOT STOP — inspect private inputs; no import authorized');
 process.exitCode=1;
}finally{key?.fill(0);}
