// Read private source files only. Writes no file and performs no signing or network action.
import {lstat,readFile,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {prepareDrainProofBundle,drainProofNames} from '../backend/production-drain-proof-bundle.mjs';
const need=v=>{if(!v)throw Error('private-input-invalid');};
async function main(){
 const [kind,dir,...extra]=process.argv.slice(2);need(dir&&extra.length===0);
 const root=resolve(dir),proofs=join(root,'proofs');
 drainProofNames(kind);
 for(const p of [root,proofs]){
  const st=await lstat(p);need(st.isDirectory()&&!st.isSymbolicLink()&&(st.mode&0o077)===0&&await realpath(p)===p);
 }
 const readPrivate=async(path,cap)=>{
  const st=await lstat(path);need(st.isFile()&&!st.isSymbolicLink()&&(st.mode&0o077)===0&&st.size>0&&st.size<=cap);
  const bytes=await readFile(path);need(bytes.length===st.size);return bytes;
 };
 const record=JSON.parse((await readPrivate(join(root,'request.json'),4096)).toString('utf8'));
 const bundle=await prepareDrainProofBundle({kind,record,readArtifact:name=>readPrivate(join(proofs,name+'.bin'),16*1024*1024)});
 process.stdout.write(JSON.stringify(bundle,null,2)+'\n');
}
main().catch(()=>{console.error('Drain proof preparation failed: verify private directory permissions, exact source files and bound request. No authorization created.');process.exitCode=1;});
