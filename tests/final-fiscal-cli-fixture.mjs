// Exercise the operator's actual child process against the current local Workerd instance.
// The preload admits only the synthetic hostname, then sends only to this loopback server.
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdir, writeFile, cp, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {windowProofNames, cleanupProofNames} from '../backend/final-fiscal-window.mjs';

export async function finalFiscalCliFixture({t, directory, staged, origin, adminToken, trust, dispatch, firestoreFetch}) {
 const dir = join(directory,'cli'), file = name => join(dir,name);
 const save = (path, data) => writeFile(path,Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data),{mode:0o600});
 await mkdir(dir,{mode:0o700});
 for (const folder of ['evidence','proofs','cleanup']) await mkdir(file(folder),{mode:0o700});
 const {manifest,draft,bundle,lease,fields} = staged.fixture;
 for (const [name,data] of Object.entries({manifest,draft,bundle,lease})) await save(file(name+'.json'),data);
 for (const [name,bytes] of Object.entries(fields.evidenceDocuments)) await save(file('evidence/'+name+'.bin'),bytes);
 for (const name of windowProofNames) await save(file('proofs/'+name+'.bin'),'test fixture: '+name);
 await save(file('snapshot.bin'),fields.envelope); await save(file('full-backup.bin'),'test fixture: full backup');
 const keyPath = join(directory,'synthetic.key'), trustPath = join(directory,'synthetic-trust.json');
 await save(keyPath,fields.key); await save(trustPath,{...trust,origin});
 const server = createServer(async (req,res) => {
  try {
   const chunks = [];
   for await (const chunk of req) chunks.push(chunk);
   const firestore = req.url.startsWith('/emulated-firestore/');
   const target = firestore ? 'https://firestore.googleapis.com' + req.url.slice('/emulated-firestore'.length) : origin + req.url;
   const response = await (firestore ? firestoreFetch : dispatch)(target,{method:req.method,headers:{
    Authorization:req.headers.authorization, 'Content-Type':req.headers['content-type'] || 'application/octet-stream', ...(req.headers['n99-fiscal-meta'] ? {'N99-Fiscal-Meta':req.headers['n99-fiscal-meta']} : {})
   },...(chunks.length ? {body:firestore ? Buffer.concat(chunks).toString() : Buffer.concat(chunks)} : {})});
   res.writeHead(response.status,Object.fromEntries(response.headers));
   res.end(Buffer.from(await response.arrayBuffer()));
  } catch {res.writeHead(500);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const preload = join(directory,'loopback-only.mjs');
 await save(preload,`const transport = globalThis.fetch;
globalThis.fetch = (address,options) => {
 const url = new URL(address);
 const db = url.origin === 'https://firestore.googleapis.com' && url.pathname.startsWith('/v1/projects/optovikn99/');
 if (!db && url.origin !== ${JSON.stringify(origin)}) throw Error('test transport refuses remote host');
 return transport('http://127.0.0.1:${server.address().port}' + (db ? '/emulated-firestore' : '') + url.pathname,{...options,redirect:'error'});
};`);
 async function run(mode, working=dir) {
  const child = spawn(process.execPath,['scripts/final-fiscal-import.mjs',mode,working,trustPath],{
   env:{...process.env,NODE_OPTIONS:'--import='+pathToFileURL(preload).href,N99_FINAL_SNAPSHOT_KEY_FILE:keyPath},
   stdio:['pipe','pipe','pipe']
  });
  const out = [], err = [];
  child.stdout.on('data',chunk=>out.push(chunk)); child.stderr.on('data',chunk=>err.push(chunk));
  const result = new Promise((resolve,reject)=>{
   child.once('error',reject);
   child.once('close',code=>code===0 ? resolve(Buffer.concat(out).toString()) :
    reject(Error('test CLI '+mode+' failed: '+Buffer.concat(err).toString())));
  });
  child.stdin.end((mode === 'capture' ? 'access-reader' : adminToken)+'\n');
  const output = await result;
  return output.trim() ? JSON.parse(output) : null;
 }
 async function cleanup(receipt) {
  for (const name of cleanupProofNames) await save(file('cleanup/'+name+'.bin'),'test fixture: '+name);
  await save(file('cleanup.json'),receipt);
  return run('cleanup');
 }
 async function capture() {
  const working = join(directory,'separate-capture-test');
  await cp(dir,working,{recursive:true,preserveTimestamps:true});
  for (const name of ['snapshot.bin','evidence/maintenancePlan.bin','draft.json']) await unlink(join(working,name));
  const freeze = JSON.parse(fields.evidenceDocuments.maintenancePlan);
  for (const name of ['snapshotStartedAt','snapshotCompletedAt','snapshotSha256']) delete freeze[name];
  await save(join(working,'freeze.json'),freeze);
  const result = await run('capture',working);
  await run('prepare',working);
  return result;
 }
 return {run,cleanup,capture};
}
