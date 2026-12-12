// Local read-only command. Never prints private bytes or file paths.
import {join} from 'node:path';
import {readPrivateHostFile} from '../backend/production-fiscal-host.mjs';
import {inventoryFiscalInputs} from '../backend/production-fiscal-input-inventory.mjs';
try{
 const a=process.argv.slice(2);
 if(process.platform!=='linux'||process.getuid()===0||![1,3].includes(a.length)||a.some(v=>!v))throw Error('usage');
 const [dir,envelope,key]=a;
 const report=await inventoryFiscalInputs({
  readEvidence:(name,max)=>readPrivateHostFile(join(dir,name+'.bin'),max),
  ...(a.length===3?{readEnvelope:max=>readPrivateHostFile(envelope,max),readKey:max=>readPrivateHostFile(key,max)}:{})
 });
 console.log(JSON.stringify(report,null,2));
 if(!report.inputsReadable)process.exitCode=2;
}catch{
 console.error('FISCAL INPUT INVENTORY STOP — use Linux non-root and private input paths');
 process.exitCode=1;
}
