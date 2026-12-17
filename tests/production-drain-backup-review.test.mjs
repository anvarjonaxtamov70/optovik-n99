import test from 'node:test';
import assert from 'node:assert/strict';
import {buildLogicalBackup,verifyLogicalBackup,readLogicalRows,BackupReviewJournal,BackupReviewAnchor,privateBackupControl} from '../backend/production-drain-backup-review.mjs';
const h=(c,n)=>c.repeat(n);
const p={epoch:h('a',64),batchId:h('b',32),windowId:h('c',32),reviewedCommit:h('d',40)};
const admin=h('1',64),internal=h('2',64),backup=h('3',64);
const jkey='n99-drain-v1',akey='n99-drain-anchor-v1';
const state=()=>({epoch:p.epoch,mode:'held',windowId:p.windowId,batchId:p.batchId,active:{},usedWindows:[p.windowId]});
const rows=()=>[[jkey,state()]],anchorRows=()=>[[akey,p.epoch]];
const config=()=>({N99_DRAIN_EPOCH:p.epoch,N99_DRAIN_REVIEWED_COMMIT:p.reviewedCommit,N99_DRAIN_BOOTSTRAP:'disabled',
 N99_DRAIN_PRIVATE_CONTROL:'enabled',N99_DRAIN_BACKUP_READ_ENABLED:'enabled',N99_DRAIN_ADMIN_TOKEN:admin,
 N99_DRAIN_INTERNAL_ADMIN_TOKEN:internal,N99_DRAIN_BACKUP_READ_TOKEN:backup});
function mock(initial){
 const data=new Map(structuredClone(initial));let writes=0,alarm=null;
 const failWrite=()=>{writes++;throw Error('Unexpected storage mutation');};
 const storage={getAlarm:async()=>alarm,transaction:async fn=>fn({
  list:async ({limit,startAfter=''})=>new Map([...data].filter(([k])=>k>startAfter).sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,limit).map(([k,v])=>[k,structuredClone(v)])),
  get:async k=>structuredClone(data.get(k)),put:failWrite,delete:failWrite,deleteAll:failWrite,setAlarm:failWrite
 }),put:failWrite,delete:failWrite};
 return {data,storage,writes:()=>writes,alarm:v=>alarm=v};
}
const binding=worker=>({idFromName:()=>1,get:()=>({fetch:(url,opts)=>worker.fetch(new Request(url,opts))})});
function fixture(){
 const e=config(),j=mock(rows()),a=mock(anchorRows());
 const anchor=new BackupReviewAnchor({storage:a.storage},e),journal=new BackupReviewJournal({storage:j.storage},e);
 e.N99_DRAIN_ANCHOR=binding(anchor);e.N99_DRAIN_JOURNAL=binding(journal);
 return {e,j,a,anchor,journal};
}
const control=(f,body=p,headers={Authorization:'Bearer '+admin,'N99-Backup-Read-Token':backup},url='https://internal.test/internal/n99-drain/backup-v1')=>
 privateBackupControl(new Request(url,{method:'POST',headers,body:JSON.stringify(body)}),f.e);
const direct=(f,headers={'N99-Drain-Internal-Admin':internal,'N99-Backup-Read-Token':backup})=>
 f.journal.fetch(new Request('https://n99-drain.internal/backup-v1',{method:'POST',headers,body:JSON.stringify(p)}));
test('full held logical read-only backup is hashed and remains unauthorized for release',async()=>{
 const f=fixture(),r=await control(f);assert.equal(r.status,200);
 const b=await r.json(),v=await verifyLogicalBackup(b,p);
 assert.equal(v.status,'LOGICAL_BACKUP_VERIFIED');assert.equal(v.journalEntries,1);assert.equal(v.anchorEntries,1);
 assert.equal(v.releaseAuthorized,false);assert.equal(v.historicalCustodyVerified,false);assert.equal(v.nativeSQLiteExport,false);
 assert.deepEqual(b.payload.journal,rows());assert.deepEqual(b.payload.anchor,anchorRows());
 assert.equal(f.j.writes()+f.a.writes(),0);assert.equal(r.headers.get('Cache-Control'),'no-store');
});
test('deterministic manifest detects tampering, wrong scope or authorization claims',async()=>{
 const b=await buildLogicalBackup(p,rows(),anchorRows(),123);
 assert.deepEqual(b,await buildLogicalBackup(p,rows(),anchorRows(),123));
 const bad=structuredClone(b);bad.payload.journal[0][1].usedWindows.push(h('e',32));await assert.rejects(verifyLogicalBackup(bad,p));
 await assert.rejects(verifyLogicalBackup(b,{...p,batchId:h('e',32)}));
 const rel=structuredClone(b);rel.payload.limitations.releaseAuthorized=true;await assert.rejects(verifyLogicalBackup(rel,p));
});
test('backup cannot be accessed from a business binding or by a sole admin capability',async()=>{
 const f=fixture();
 assert.notEqual((await direct(f,{})).status,200);
 assert.notEqual((await direct(f,{'N99-Drain-Internal-Admin':internal})).status,200);
 assert.notEqual((await control(f,p,{Authorization:'Bearer '+admin})).status,200);
 assert.notEqual((await control(f,p,{Authorization:'Bearer '+admin,'N99-Backup-Read-Token':backup},'https://public.example/internal/n99-drain/backup-v1')).status,200);
 assert.notEqual((await control(f,{...p,windowId:h('e',32)})).status,200);
 assert.notEqual((await control(f,{...p,reviewedCommit:h('e',40)})).status,200);
 assert.equal(f.j.writes()+f.a.writes(),0);
});
test('disabled, bootstrap, equal secret or missing anchor fail closed',async()=>{
 const f=fixture();
 for(const [key,v] of [['N99_DRAIN_BACKUP_READ_ENABLED','disabled'],['N99_DRAIN_BOOTSTRAP','enabled'],['N99_DRAIN_BACKUP_READ_TOKEN',internal]]){
  const before=f.e[key];f.e[key]=v;assert.notEqual((await control(f)).status,200);f.e[key]=before;
 }
 f.a.data.clear();assert.notEqual((await control(f)).status,200);assert.equal(f.j.writes()+f.a.writes(),0);
});
test('unknown keys, alarms, active operation and missing state are not silently skipped',async()=>{
 const f=fixture();
 f.j.data.set('unknown',{v:1});assert.notEqual((await control(f)).status,200);f.j.data.delete('unknown');
 f.j.alarm(12345);assert.notEqual((await control(f)).status,200);f.j.alarm(null);
 const active=state();active.active[h('e',32)]={phase:'pending',attempt:0,commitSha256:null};
 f.j.data.set(jkey,active);assert.notEqual((await control(f)).status,200);
 f.j.data.clear();assert.notEqual((await control(f)).status,200);assert.equal(f.j.writes()+f.a.writes(),0);
});
test('all paginated application audit records are preserved, no network or writes',async()=>{
 const f=fixture();
 for(let i=1;i<=9;i++){
  const op=i.toString(16).padStart(32,'0');
  f.j.data.set('n99-reconciliation-v1:'+op,{record:{format:'n99-drain-reconciliation-v1',epoch:p.epoch,operationId:op},
   readerSignature:h('1',128),ownerSignature:h('2',128),readerPublicKey:h('3',64),ownerPublicKey:h('4',64),settledAt:123});
 }
 const all=await readLogicalRows(f.j.storage,'journal',p);
 assert.equal(all.length,10);assert.equal((await control(f)).status,200);assert.equal(f.j.writes()+f.a.writes(),0);
});
test('readback changes between snapshots are detected',async()=>{
 const f=fixture(),old=f.e.N99_DRAIN_ANCHOR;let calls=0;
 f.e.N99_DRAIN_ANCHOR={idFromName:()=>1,get:()=>({fetch:async(url,opts)=>{
  if(++calls===2){const s=state();s.usedWindows.push(h('e',32));f.j.data.set(jkey,s);}
  return old.get().fetch(url,opts);
 }})};
 assert.notEqual((await control(f)).status,200);assert.equal(f.j.writes()+f.a.writes(),0);
});
test('offline verification and synthetic reconstruction preserve the application KV representation',async()=>{
 const b=await buildLogicalBackup(p,rows(),anchorRows(),123);await verifyLogicalBackup(b,p);
 // New isolated mock storage only, never a deployable restore operation.
 const j=mock(b.payload.journal),a=mock(b.payload.anchor);
 assert.deepEqual(await readLogicalRows(j.storage,'journal',p),b.payload.journal);
 assert.deepEqual(await readLogicalRows(a.storage,'anchor',p),b.payload.anchor);
 assert.equal(j.writes()+a.writes(),0);
});

test('non-JSON and oversized application entries fail closed',async()=>{
 const cases=[new Date(),new Uint8Array(16),'x'.repeat(4*1024*1024+1),Number.NaN];
 for(const bad of cases){
  const s=state();s.extra=bad;
  await assert.rejects(readLogicalRows(mock([[jkey,s]]).storage,'journal',p));
 }
});
test('offline verifier CLI accepts only privately stored matching archive and rejects tamper',async t=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os'),{join}=await import('node:path'),{execFileSync}=await import('node:child_process');
 const dir=await mkdtemp(join(tmpdir(),'n99-logical-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const expected=join(dir,'scope.json'),archive=join(dir,'archive.json');
 const b=await buildLogicalBackup(p,rows(),anchorRows(),123);
 await writeFile(expected,JSON.stringify(p),{mode:0o600});await writeFile(archive,JSON.stringify(b),{mode:0o600});
 const run=()=>execFileSync(process.execPath,['scripts/verify-n99-logical-backup.mjs',expected,archive],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
 const v=JSON.parse(run());assert.equal(v.status,'LOGICAL_BACKUP_VERIFIED');assert.equal(v.releaseAuthorized,false);
 b.payload.limitations.releaseAuthorized=true;await writeFile(archive,JSON.stringify(b));
 assert.throws(run,e=>e.status===1&&!String(e.stderr).includes(p.epoch));
});
