import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {syntheticSeed} from '../backend/firestore-seed.mjs';
import {paths} from '../backend/firestore-orders.mjs';
import {fiscalStoragePaths as p,mutateFiscalTemplate,assignFiscalTemplate} from '../backend/firestore-fiscal-templates.mjs';
import {fiscalRolePaths as rp,changeFiscalRole} from '../backend/firestore-fiscal-roles.mjs';
import {makeCandidateBackup,verifyCandidateBackup} from '../scripts/firestore-backup-format.mjs';
import {sealBackup,openBackup} from '../scripts/backup-crypto.mjs';
import {exportCandidate} from '../scripts/firestore-backup-export.mjs';
import {documentFields} from '../backend/firestore-rest.mjs';
const now=1800000000000, capturedAt=new Date(now+1000).toISOString();
const editor={editor:true,reviewer:false},reviewer={editor:false,reviewer:true},off={editor:false,reviewer:false};
const request=(targetUid,role,expectedRevision=0,expectedRole=null)=>({targetUid,role,expectedRevision,expectedRole});
function fixture(){
 const db=syntheticSeed('manager');
 for(const u of ['editor','reviewer','other-manager'])db.set(paths.admin(u),true);
 db.set(rp.manager('manager'),true);db.set(rp.manager('other-manager'),true);
 let reject=false;
 const run=async task=>{
  const writes=new Map();
  const get=async k=>{assert.equal(writes.size,0);return structuredClone(db.get(k)??null);};
  const result=await task({get,getAll:ks=>Promise.all(ks.map(get)),set:(k,v)=>writes.set(k,structuredClone(v))});
  if(reject&&writes.size)throw Error('commit failed');
  for(const [k,v] of writes)db.set(k,v);return result;
 };
 return {db,run,reject:()=>{reject=true;}};
}
const change=(f,b,actor='manager',at=now)=>changeFiscalRole(f.run,actor,b,at);
async function populated(){
 const f=fixture();
 await change(f,request('editor',editor));
 await change(f,request('reviewer',reviewer));
 const fiscal={mxik:'00000000000000001',packageCode:'0001',vatPercent:0};
 const data={label:'Synthetic',sourceRef:'synthetic',fiscal};
 await mutateFiscalTemplate(f.run,'editor',{id:'t1',action:'create',expectedRevision:null,data},now+1);
 await mutateFiscalTemplate(f.run,'reviewer',{id:'t1',action:'approve',expectedRevision:1,approvalRef:'synthetic'},now+2);
 const product=paths.product('optika','synthetic-fara');
 const v=f.db.get(product);
 await assignFiscalTemplate(f.run,'editor',{batchId:'b1',templateId:'t1',expectedTemplateRevision:2,products:[{cat:'optika',id:'synthetic-fara',expectedName:v.nomi,expectedRevision:v.revision??0}]},now+3,{apply:true});
 await mutateFiscalTemplate(f.run,'editor',{id:'t1',action:'retire',expectedRevision:2},now+4);
 await change(f,request('editor',off,1,editor),'manager',now+5);
 return f;
}
test('fiscal manager must be current admin and explicitly privileged; no self or manager target',async()=>{
 const f=fixture();
 for(const [actor,target] of [['editor','reviewer'],['guest','editor'],['manager','manager'],['manager','other-manager']])await assert.rejects(change(f,request(target,editor),actor),/forbidden/);
 await assert.rejects(change(f,request('guest',editor)),/forbidden/);
 f.db.delete(paths.admin('manager'));
 await assert.rejects(change(f,request('editor',editor)),/forbidden/);
 assert.equal(f.db.has(p.role('editor')),false);
});
test('fiscal role grants, revocation and stale ABA revisions are atomic and audited',async()=>{
 const f=fixture();
 assert.deepEqual(await change(f,request('editor',editor)),{revision:1,role:editor,changed:true});
 assert.deepEqual(await change(f,request('editor',editor,1,editor)),{revision:1,role:editor,changed:false});
 await change(f,request('editor',off,1,editor),'manager',now+1);
 await change(f,request('editor',editor,2,off),'manager',now+2);
 await assert.rejects(change(f,request('editor',off,1,editor),'manager',now+3),/fiscal-role-conflict/);
 assert.deepEqual(f.db.get(p.role('editor')),editor);
 assert.equal(f.db.get(rp.change('editor',2)).actorId,'manager');
 f.db.delete(paths.admin('editor'));
 await change(f,request('editor',off,3,editor),'manager',now+3);
 assert.deepEqual(f.db.get(p.role('editor')),off);
});
test('fiscal role control refuses production and rolls back on commit failure',async()=>{
 const f=fixture();f.db.set(paths.dataset,{kind:'production',version:1});
 await assert.rejects(change(f,request('editor',editor)),/dataset-unavailable/);
 f.db.set(paths.dataset,{kind:'synthetic-only',version:1});const before=structuredClone(f.db);f.reject();
 await assert.rejects(change(f,request('editor',editor)),/commit failed/);assert.deepEqual(f.db,before);
});
test('encrypted fiscal backup retains historical approved template and all current role and batch documents',async()=>{
 const f=await populated(),snapshot=makeCandidateBackup(f.db,capturedAt),key=randomBytes(32);
 try{
  const sealed=sealBackup(Buffer.from(JSON.stringify(snapshot)),key),opened=openBackup(sealed,key);
  assert.equal(opened.counts.fiscalTemplates,1);assert.equal(opened.counts.fiscalHistory,3);
  assert.equal(opened.counts.fiscalAssignments,1);assert.equal(opened.counts.fiscalRoleChanges,3);
  assert.deepEqual(new Map(JSON.parse(opened.bytes.toString()).documents.map(d=>[d.path,d.value])),f.db);
 }finally{key.fill(0);}
});
test('fiscal backup rejects missing, orphaned or inconsistent history and assignment records',async()=>{
 const f=await populated(),snapshot=makeCandidateBackup(f.db,capturedAt);
 for(const path of [p.history('t1',2),p.template('t1'),rp.change('editor',1),p.role('editor'),rp.control('editor')]){
  const damaged=structuredClone(snapshot);damaged.documents=damaged.documents.filter(d=>d.path!==path);assert.throws(()=>verifyCandidateBackup(damaged));
 }
 for(const mutate of [
  d=>d.find(x=>x.path===p.batch('b1')).value.result.applied[0].revision++,
  d=>d.find(x=>x.path===p.history('t1',2)).value.template.approval.reviewerId='editor',
  d=>d.find(x=>x.path===rp.change('editor',2)).value.previous=off,
  d=>d.find(x=>x.path===p.role('editor')).value=editor
 ]){const damaged=structuredClone(snapshot);mutate(damaged.documents);assert.throws(()=>verifyCandidateBackup(damaged));}
});
test('staging fiscal export includes all collections at one read time',async()=>{
 const f=await populated(),base='projects/optovik-n99-staging/databases/(default)/documents',seen=new Set();
 const fetcher=async(url,opt)=>{
  const b=JSON.parse(opt.body);assert.equal(b.readTime,capturedAt);assert.equal(opt.redirect,'error');
  if(url.endsWith(':listCollectionIds'))return Response.json({collectionIds:[...new Set([...f.db.keys()].map(k=>k.split('/')[0]))]});
  const c=b.structuredQuery.from[0].collectionId;seen.add(c);
  const rows=[...f.db].filter(([k])=>c==='products'?k.includes('/products/'):k.split('/').length===2&&k.startsWith(c+'/')).map(([k,v])=>({document:{name:base+'/'+k,fields:documentFields(k,v)}}));
  return Response.json(rows.length?rows:[{readTime:capturedAt}]);
 };
 const out=await exportCandidate({token:'synthetic',fetcher,clock:()=>now+6000});
 assert.deepEqual(new Map(out.documents.map(d=>[d.path,d.value])),f.db);
 for(const c of ['n99FiscalTemplates','n99FiscalHistory','n99FiscalRoles','n99FiscalAssignments','n99FiscalRoleManagers','n99FiscalRoleControls','n99FiscalRoleChanges'])assert.ok(seen.has(c));
});
