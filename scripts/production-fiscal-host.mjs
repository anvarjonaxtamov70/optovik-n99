// Explicit offline preview or separately authorized live invocation. No deploy/IAM changes.
import {execFileSync} from 'node:child_process';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createFiscalOperator} from '../backend/production-fiscal-operator.mjs';
import {readPrivateHostFile,loadHostTrust,inspectHostInput,createInstalledFiscalRuntime} from '../backend/production-fiscal-host.mjs';

let key;
try{
 const [mode,bundlePath,envelopePath,keyPath,confirmation,...extra]=process.argv.slice(2);
 if(process.platform!=='linux'||process.getuid()===0||extra.length||!['preview','execute'].includes(mode)||
 !bundlePath||!envelopePath||!keyPath||(mode==='preview'?confirmation!==undefined:confirmation!=='EXECUTE_APPROVED_FISCAL_IMPORT'))throw Error('fiscal-host-usage');
 const input=JSON.parse((await readPrivateHostFile(bundlePath,2*1024*1024)).toString('utf8'));
 if(Object.hasOwn(input,'key')||Object.hasOwn(input,'envelope'))throw Error('fiscal-host-input');
 input.envelope=await readPrivateHostFile(envelopePath,8*1024*1024+64);
 key=await readPrivateHostFile(keyPath,32);
 if(key.length!==32)throw Error('fiscal-host-key');
 input.key=key;
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 // Deployment must also protect the code and runtime against the operator.
 const git=(...args)=>execFileSync('/usr/bin/git',['-C',root,...args],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']}).trim();
 if(git('rev-parse','HEAD')!==input.intent.commit||git('status','--porcelain','--untracked-files=all'))throw Error('fiscal-host-checkout');
 const {config,trust}=await loadHostTrust(input.intent);
 const preview=inspectHostInput(input,trust,Date.now());
 if(mode==='preview')console.log(JSON.stringify(preview,null,2));
 else{
  const runtime=await createInstalledFiscalRuntime({input,sourceToken:async()=>{
   // Preinstalled authenticated gcloud on the independently administered host.
   // Source token never enters command arguments, stdout or the journal.
   return execFileSync('/usr/bin/gcloud',['auth','print-access-token','--account='+config.brokerAccount,'--quiet'],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']}).trim();
  }});
  const result=await createFiscalOperator(runtime)(input);
  console.log(JSON.stringify(result,null,2));
  if(result.status!=='COMMIT_VERIFIED')process.exitCode=2;
 }
}catch(e){
 console.error(/^fiscal-host-[a-z-]+$/.test(e?.message)?e.message:'FISCAL HOST STOP — inspect privately; never replay an uncertain attempt');
 process.exitCode=1;
}finally{key?.fill(0);}
