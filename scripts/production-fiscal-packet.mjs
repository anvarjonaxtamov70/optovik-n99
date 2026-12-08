// Local-only helper: no network, signing keys, token acquisition or execution mode.
import {open} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {readPrivateHostFile} from '../backend/production-fiscal-host.mjs';
import {fiscalEvidenceNames,prepareFiscalPacket,finalizeFiscalPacket,inspectFiscalPacketLease,fiscalLeaseSigningMessages} from '../backend/production-fiscal-packet.mjs';
const max=2*1024*1024;
const json=async path=>JSON.parse((await readPrivateHostFile(path,max)).toString('utf8'));
async function output(path,value){
 const f=await open(resolve(path),'wx',0o600);
 try{await f.writeFile(JSON.stringify(value,null,2)+'\n');await f.sync();}finally{await f.close();}
}
let key;
try{
 const [mode,...a]=process.argv.slice(2);
 if(process.platform!=='linux'||process.getuid()===0)throw Error('fiscal-packet-linux-nonroot');
 process.umask(0o077);
 const count={prepare:6,finalize:7,'lease-messages':2,'verify-lease':8}[mode];
 if(!Number.isInteger(count)||a.length!==count||a.some(v=>!v))throw Error('fiscal-packet-usage');
 if(mode==='lease-messages'){
  await output(a[1],{signingMessages:fiscalLeaseSigningMessages(await json(a[0])),productionAuthorized:false,productionWrites:0});
 }else{
  const [subject,second,third,fourth,fifth,sixth,seventh,eighth]=a;
  const [dir,envelopePath,keyPath,trustPath]=mode==='prepare'?[second,third,fourth,fifth]:[third,fourth,fifth,sixth];
  key=await readPrivateHostFile(keyPath,32);
  const envelope=await readPrivateHostFile(envelopePath,8*1024*1024+64);
  const trustedKeys=await json(trustPath);
  const evidenceDocuments=Object.fromEntries(await Promise.all(fiscalEvidenceNames.map(async n=>[n,await readPrivateHostFile(join(dir,n+'.bin'),max)])));
  const args={envelope,key,trustedKeys,evidenceDocuments,now:Date.now()};
  if(mode==='prepare'){
   const result=prepareFiscalPacket({...args,manifest:await json(subject)});
   await output(sixth,result);
  }else if(mode==='finalize'){
   const result=finalizeFiscalPacket({...args,draft:await json(subject),approvals:await json(second)});
   await output(seventh,result.bundle);
  }else{
   const identity=await json(seventh);
   if(!identity||Object.keys(identity).length!==1||typeof identity.operator!=='string'||!identity.operator)throw Error('fiscal-packet-operator');
   const result=inspectFiscalPacketLease({...args,bundle:await json(subject),lease:await json(second),operator:identity.operator});
   await output(eighth,result);
  }
 }
 console.log('OFFLINE ONLY — no production authorization or database writes');
}catch(e){
 console.error(/^fiscal-packet-[a-z-]+$/.test(e?.message)?e.message:'FISCAL PACKET STOP — inspect private inputs; no output is execution authorization');
 process.exitCode=1;
}finally{key?.fill(0);}
