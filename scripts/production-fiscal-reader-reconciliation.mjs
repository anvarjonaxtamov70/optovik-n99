// Independent Reader token on stdin. Never invokes the fiscal host or changes its journal.
import {readPrivateHostFile} from '../backend/production-fiscal-host.mjs';
import {reconcileReaderAttempt} from '../backend/production-fiscal-reader-reconciliation.mjs';

let key;
try{
 const [claimPath,expectedClaimSha256,envelopePath,keyPath,confirm,...extra]=process.argv.slice(2);
 if(process.platform!=='linux'||process.getuid()===0||process.stdin.isTTY||extra.length||
    !claimPath||!/^[a-f0-9]{64}$/.test(expectedClaimSha256??'')||!envelopePath||!keyPath||
    confirm!=='RECONCILE_READ_ONLY')throw Error('usage');

 const claimBytes=await readPrivateHostFile(claimPath,2*1024*1024);
 const envelope=await readPrivateHostFile(envelopePath,8*1024*1024+64);
 key=await readPrivateHostFile(keyPath,32);
 if(key.length!==32)throw Error('key');

 let token='';
 for await(const chunk of process.stdin){
  token+=chunk.toString('utf8');
  if(token.length>16384)throw Error('token-limit');
 }
 const report=await reconcileReaderAttempt({claimBytes,expectedClaimSha256,envelope,key,token:token.trim(),deadline:Date.now()+45000});
 console.log(JSON.stringify(report,null,2));
 if(report.status!=='COMMIT_VERIFIED')process.exitCode=2;
}catch{
 console.error('FISCAL READER RECONCILIATION STOP — preserve the original claim; never replay');
 process.exitCode=1;
}finally{key?.fill(0);}
