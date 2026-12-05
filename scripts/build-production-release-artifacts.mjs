// Build only; no firebase, wrangler, eas publish, or provider commands.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,readdirSync,lstatSync,mkdirSync,existsSync,createReadStream} from 'node:fs';
import {resolve,relative,sep,join} from 'node:path';
import {releaseConfig,releaseBuildEnv} from './production-release-config.mjs';
const refuse=()=>{throw Error('release-build-refused');};
const hash=async p=>{const h=createHash('sha256');for await(const chunk of createReadStream(p))h.update(chunk);return h.digest('hex');};
async function inventory(dir,root=dir){
 const rows=[];
 for(const entry of readdirSync(dir).sort()){
  const path=join(dir,entry),stat=lstatSync(path);
  if(stat.isSymbolicLink())refuse();
  if(stat.isDirectory())rows.push(...await inventory(path,root));
  else if(stat.isFile())rows.push({path:relative(root,path).split(sep).join('/'),bytes:stat.size,sha256:await hash(path)});
  else refuse();
 }
 return rows;
}
try{
 const [mode,media,commit,confirmation,...extra]=process.argv.slice(2);
 if(extra.length)refuse();
 const cfg=releaseConfig({mode,media,commit,confirmation,merchant:process.env.N99_PUBLIC_RELEASE_MERCHANT_ID});
 const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 if(git('rev-parse','HEAD')!==cfg.commit||git('status','--porcelain','--untracked-files=normal'))refuse();
 if(git('rev-parse','--show-toplevel').replaceAll('\\','/')!==process.cwd().replaceAll('\\','/'))refuse();
 const cli=resolve('node_modules/expo/bin/cli');
 if(!existsSync(cli))refuse();
 const output=resolve('n99-release-artifacts');
 if(existsSync(output))refuse();
 mkdirSync(output,{recursive:false});
 const lockSha256=await hash(resolve('package-lock.json'));
 for(const platform of cfg.platforms){
  console.log('BUILD ONLY: '+platform);
  execFileSync(process.execPath,[cli,'export','--platform',platform,'--output-dir',join(output,platform)],{env:releaseBuildEnv(cfg,process.env),stdio:'inherit',timeout:600000});
 }
 const artifacts=await inventory(output);
 if(!artifacts.length||cfg.platforms.some(p=>!artifacts.some(a=>a.path.startsWith(p+'/')&&a.bytes>0)))refuse();
 writeFileSync(join(output,'manifest.json'),JSON.stringify({...cfg,lockSha256,artifacts,kind:'export-bundles-not-installers'},null,2)+'\n',{flag:'wx'});
 console.log('REVIEWED RELEASE ARTIFACTS BUILT — NOT PUBLISHED');
}catch{console.error('RELEASE ARTIFACT BUILD REFUSED OR FAILED');process.exitCode=1;}
