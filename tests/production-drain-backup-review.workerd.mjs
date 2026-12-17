// Synthetic multi-Worker SQLite rehearsal only; all state lives in a temporary directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {verifyLogicalBackup} from '../backend/production-drain-backup-review.mjs';
if(!process.env.N99_MINIFLARE_ENTRY)throw Error('Local Workerd required');
const {Miniflare,convertV4MiniflareOptions}=await import(process.env.N99_MINIFLARE_ENTRY);
const p={epoch:'a'.repeat(64),batchId:'b'.repeat(32),windowId:'c'.repeat(32),reviewedCommit:'d'.repeat(40)};
const admin='1'.repeat(64),internal='2'.repeat(64),backup='3'.repeat(64);
const businessFixture=`export default {fetch(req,env){
 const ns=env.N99_DRAIN_JOURNAL;return ns.get(ns.idFromName('optovikn99-business-drain-v1')).fetch('https://n99-drain.internal/backup-v1',{method:'POST',body:req.body});
}};`;
const opFixture=`export default {fetch(req,env){return env.CONTROL.fetch(req);}};`;
test('actual isolated SQLite Journal/Anchor read-only export across Workerd restart',{timeout:120000},async t=>{
 const dir=await mkdtemp(join(fileURLToPath(new URL('../',import.meta.url)),'.n99-backup-review-'));let mf;
 t.after(async()=>{if(mf)await mf.dispose();await rm(dir,{recursive:true,force:true});});
 const files=['production-drain','production-drain-evidence','production-drain-private-control','production-drain-anchor-host','production-drain-backup-review','production-drain-backup-control-review','production-drain-backup-anchor-review'];
 for(const name of files)await writeFile(join(dir,name+'.mjs'),await readFile(new URL('../backend/'+name+'.mjs',import.meta.url)));
 await writeFile(join(dir,'business.mjs'),businessFixture);await writeFile(join(dir,'operator.mjs'),opFixture);
 const mods=(...names)=>names.map(name=>({type:'ESModule',path:join(dir,name+'.mjs')}));
 const common={compatibilityDate:'2026-11-27',outboundService(){throw Error('Unexpected external network');}};
 const base=['production-drain','production-drain-evidence','production-drain-backup-review'];
 const start=async(bootstrap='disabled',enabled='enabled')=>{
  const e={N99_DRAIN_EPOCH:p.epoch,N99_DRAIN_BOOTSTRAP:bootstrap,N99_DRAIN_REVIEWED_COMMIT:p.reviewedCommit,
   N99_DRAIN_BACKUP_READ_ENABLED:enabled,N99_DRAIN_BACKUP_READ_TOKEN:backup,N99_DRAIN_INTERNAL_ADMIN_TOKEN:internal};
  mf=new Miniflare(convertV4MiniflareOptions({resourcePersistencePath:join(dir,'state'),workers:[
   {name:'business',...common,modules:mods('business'),durableObjects:{N99_DRAIN_JOURNAL:{className:'N99DrainJournal',scriptName:'control'}}},
   {name:'control',...common,modules:mods('production-drain-backup-control-review','production-drain-private-control',...base),
    bindings:{...e,N99_DRAIN_PRIVATE_CONTROL:'enabled',N99_DRAIN_ADMIN_TOKEN:admin},
    durableObjects:{N99_DRAIN_JOURNAL:{className:'N99DrainJournal',useSQLite:true},N99_DRAIN_ANCHOR:{className:'N99DrainAnchor',scriptName:'anchor'}}},
   {name:'anchor',...common,modules:mods('production-drain-backup-anchor-review','production-drain-anchor-host',...base),
    bindings:e,durableObjects:{N99_DRAIN_ANCHOR:{className:'N99DrainAnchor',useSQLite:true}}},
   {name:'operator',...common,modules:mods('operator'),serviceBindings:{CONTROL:'control'}}
  ]}));await mf.ready;
 };
 const restart=async(...args)=>{await mf.dispose();mf=null;await start(...args);};
 const call=async(action,body,backupToken=backup)=>{
  const worker=await mf.getWorker('operator');return worker.fetch('https://internal.test/internal/n99-drain/'+action,{
   method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+admin,'N99-Backup-Read-Token':backupToken},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
 };
 await start('enabled','disabled');
 assert.equal((await call('provision',{confirm:'INITIAL_PROVISION_ONLY'})).status,200);
 await restart('disabled','disabled');
 assert.equal((await call('hold',{windowId:p.windowId,batchId:p.batchId})).status,200);
 assert.notEqual((await call('backup-v1',p)).status,200);
 await restart();
 assert.notEqual((await call('backup-v1',p,'0'.repeat(64))).status,200);
 assert.notEqual((await mf.dispatchFetch('https://fixture.invalid/raw',{method:'POST',body:JSON.stringify(p)})).status,200);
 const r=await call('backup-v1',p);assert.equal(r.status,200);
 const b=await r.json();assert.equal((await verifyLogicalBackup(b,p)).status,'LOGICAL_BACKUP_VERIFIED');
 assert.equal(b.payload.journal.length,1);assert.equal(b.payload.anchor.length,1);
 await restart();
 const r2=await call('backup-v1',p);assert.equal(r2.status,200);
 const b2=await r2.json();assert.deepEqual(b2.payload.journal,b.payload.journal);assert.deepEqual(b2.payload.anchor,b.payload.anchor);
 assert.equal((await (await call('status')).json()).controlledDrain,true);
 assert.equal(b2.payload.limitations.releaseAuthorized,false);
});
