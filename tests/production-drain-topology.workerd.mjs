// Multi-script Workerd rehearsal. Synthetic business harness, real private and anchor entrypoints.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
if(!process.env.N99_MINIFLARE_ENTRY)throw Error('Local Workerd required');
const {Miniflare,convertV4MiniflareOptions}=await import(process.env.N99_MINIFLARE_ENTRY);
const epoch='a'.repeat(64),admin='b'.repeat(64),internal='c'.repeat(64),windowId='d'.repeat(32),batchId='e'.repeat(32),operationId='f'.repeat(32);
const businessFixture=`import {businessDrainGate} from './production-drain-business-gate.mjs';
export default {async fetch(req,env){try{
 const path=new URL(req.url).pathname;
 if(path==='/op')return Response.json(await businessDrainGate(env)(await req.json()));
 if(path==='/raw-journal'){const ns=env.N99_DRAIN_JOURNAL;return ns.get(ns.idFromName('optovikn99-business-drain-v1')).fetch('https://n99-drain.internal/operation',{method:'POST',headers:{'N99-Drain-Epoch':env.N99_DRAIN_EPOCH},body:await req.text()});}
 if(path==='/raw-anchor'){const ns=env.N99_DRAIN_ANCHOR;return ns.get(ns.idFromName('optovikn99-drain-anchor-v1')).fetch('https://n99-anchor.internal/operation',{method:'POST',body:await req.text()});}
 return new Response(null,{status:404});
 }catch{return new Response(null,{status:503});}}};`;
const operatorFixture=`export default {fetch(req,env){return env.PRIVATE_CONTROL.fetch(req);}};`;
test('separate Workerd business, control and anchor scripts share durable state without sharing admin capability',{timeout:120000},async t=>{
 const dir=await mkdtemp(join(fileURLToPath(new URL('../',import.meta.url)),'.n99-drain-topology-'));let mf;
 t.after(async()=>{if(mf)await mf.dispose();await rm(dir,{recursive:true,force:true});});
 const files=['production-drain','production-drain-evidence','production-drain-business-gate','production-drain-private-control','production-drain-anchor-host'];
 for(const name of files)await writeFile(join(dir,name+'.mjs'),await readFile(new URL('../backend/'+name+'.mjs',import.meta.url)));
 await writeFile(join(dir,'business-fixture.mjs'),businessFixture);await writeFile(join(dir,'operator-fixture.mjs'),operatorFixture);
 const mods=(...names)=>names.map(name=>({type:'ESModule',path:join(dir,name+'.mjs')}));
 const common={compatibilityDate:'2026-11-27',outboundService(){throw Error('Unexpected external network');}};
 const journal={className:'N99DrainJournal',scriptName:'control'},anchor={className:'N99DrainAnchor',scriptName:'anchor'};
 const start=async(bootstrap='disabled',businessEpoch=epoch,missingAnchor=false)=>{
  mf=new Miniflare(convertV4MiniflareOptions({resourcePersistencePath:join(dir,'state'),workers:[
   {name:'business',...common,modules:mods('business-fixture','production-drain-business-gate','production-drain','production-drain-evidence'),
    bindings:{N99_DRAIN_EPOCH:businessEpoch,N99_DRAIN_BOOTSTRAP:bootstrap},
    durableObjects:{N99_DRAIN_JOURNAL:journal}},
   {name:'control',...common,modules:mods('production-drain-private-control','production-drain','production-drain-evidence'),
    bindings:{N99_DRAIN_EPOCH:epoch,N99_DRAIN_BOOTSTRAP:bootstrap,N99_DRAIN_PRIVATE_CONTROL:'enabled',N99_DRAIN_ADMIN_TOKEN:admin,N99_DRAIN_INTERNAL_ADMIN_TOKEN:internal},
    durableObjects:{N99_DRAIN_JOURNAL:{className:'N99DrainJournal',useSQLite:true},...(missingAnchor?{}:{N99_DRAIN_ANCHOR:anchor})}},
   {name:'anchor',...common,modules:mods('production-drain-anchor-host','production-drain','production-drain-evidence'),
    bindings:{N99_DRAIN_EPOCH:epoch,N99_DRAIN_BOOTSTRAP:bootstrap,N99_DRAIN_INTERNAL_ADMIN_TOKEN:internal},
    durableObjects:{N99_DRAIN_ANCHOR:{className:'N99DrainAnchor',useSQLite:true}}},
   {name:'operator',...common,modules:mods('operator-fixture'),serviceBindings:{PRIVATE_CONTROL:'control'}}
  ]}));await mf.ready;
 };
 const restart=async(...args)=>{await mf.dispose();mf=null;await start(...args);};
 const business=(path,op)=>mf.dispatchFetch('https://fixture.invalid/'+path,{method:'POST',body:typeof op==='string'?op:JSON.stringify(op)});
 const control=async(action,p,token=admin)=>{
  const operator=await mf.getWorker('operator');
  return operator.fetch('https://internal.test/internal/n99-drain/'+action,{method:p===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token},...(p===undefined?{}:{body:JSON.stringify(p)})});
 };
 await start('enabled');
 assert.equal((await business('raw-anchor','consume')).status,503);
 assert.equal((await business('raw-journal',{type:'provision'})).status,409);
 assert.equal((await business('op',{type:'admit',id:operationId})).status,503);
 assert.equal((await control('status',undefined,'0'.repeat(64))).status,403);
 assert.equal((await control('provision',{confirm:'INITIAL_PROVISION_ONLY'})).status,200);
 await restart('disabled','0'.repeat(64));
 assert.equal((await business('raw-journal',{type:'admit',id:operationId})).status,409);
 assert.equal((await (await control('status')).json()).trackedInFlight,0);
 await restart('disabled',epoch,true);
 assert.equal((await business('raw-journal',{type:'admit',id:operationId})).status,409);
 await restart();
 assert.equal((await business('op',{type:'admit',id:operationId})).status,200);
 assert.equal((await control('hold',{windowId,batchId})).status,200);
 assert.equal((await (await control('status')).json()).trackedInFlight,1);
 assert.equal((await business('op',{type:'admit',id:'1'.repeat(32)})).status,503);
 assert.equal((await business('op',{type:'settled',id:operationId})).status,200);
 assert.equal((await (await control('status')).json()).controlledDrain,true);
 for(const type of ['release','inspect','audit','reconcile','abort-release','hold','status'])assert.equal((await business('raw-journal',{type,windowId,batchId})).status,409);
 assert.equal((await mf.dispatchFetch('https://internal.test/internal/n99-drain/status')).status,404);
 await restart('disabled','0'.repeat(64));
 assert.equal((await business('op',{type:'settled',id:operationId})).status,503);
 assert.equal((await (await control('status')).json()).controlledDrain,true);
 await restart('disabled',epoch,true);
 assert.equal((await business('op',{type:'settled',id:operationId})).status,503);
 assert.equal((await control('status')).status,503);
 await restart();
 assert.equal((await (await control('status')).json()).mode,'held');
 assert.equal((await control('provision',{confirm:'INITIAL_PROVISION_ONLY'})).status,503);
});
