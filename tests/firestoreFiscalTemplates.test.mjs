import test from 'node:test';
import assert from 'node:assert/strict';
import {paths} from '../backend/firestore-orders.mjs';
import {fiscalStoragePaths as p,readFiscalTemplate,mutateFiscalTemplate} from '../backend/firestore-fiscal-templates.mjs';
const fiscal={mxik:'00000000000000001',packageCode:'0001',vatPercent:0};
const data={label:'Synthetic part',sourceRef:'synthetic-reference',fiscal};
const create={action:'create',id:'t1',expectedRevision:null,data};
const approve={action:'approve',id:'t1',expectedRevision:1,approvalRef:'synthetic-review'};
const now=1800000000000;
function fixture(){
 const db=new Map([[paths.dataset,{kind:'synthetic-only',version:1}],[paths.admin('editor'),true],[paths.admin('reviewer'),true],[paths.admin('both'),true],[paths.admin('ordinary'),true],[p.role('editor'),{editor:true,reviewer:false}],[p.role('reviewer'),{editor:false,reviewer:true}],[p.role('both'),{editor:true,reviewer:true}],[p.role('guest'),{editor:true,reviewer:true}]]);
 let rejectCommit=false;
 const run=async(task,options={})=>{
  const writes=new Map();
  const result=await task({get:async path=>{assert.equal(writes.size,0);return structuredClone(db.get(path)??null);},set:(path,value)=>{assert.notEqual(options.readOnly,true);writes.set(path,structuredClone(value));}});
  if(rejectCommit&&writes.size)throw Error('synthetic commit failure');
  for(const [path,value] of writes)db.set(path,value);
  return result;
 };
 return {db,run,reject:()=>{rejectCommit=true;}};
}
test('fiscal storage writes current and revision history atomically and reads canonical state',async()=>{
 const f=fixture();
 assert.equal(await readFiscalTemplate(f.run,'editor','t1'),null);
 const first=await mutateFiscalTemplate(f.run,'editor',create,now);
 assert.equal(first.template.state,'draft');
 const approved=await mutateFiscalTemplate(f.run,'reviewer',approve,now+1);
 assert.equal(approved.template.state,'approved');
 assert.equal(approved.template.revision,2);
 assert.deepEqual(await readFiscalTemplate(f.run,'editor','t1'),approved);
 assert.equal(f.db.get(p.history('t1',1)).template.state,'draft');
 assert.equal(f.db.get(p.history('t1',2)).actorId,'reviewer');
 assert.equal(f.db.get(p.history('t1',2)).action,'approve');
 assert.deepEqual(f.db.get(p.template('t1')),approved);
});
test('fiscal roles require admin and explicit permission and self approval fails',async()=>{
 const f=fixture();
 for(const actor of ['guest','ordinary','reviewer'])await assert.rejects(mutateFiscalTemplate(f.run,actor,create,now),/forbidden/);
 await mutateFiscalTemplate(f.run,'both',create,now);
 await assert.rejects(mutateFiscalTemplate(f.run,'both',approve,now+1),/invalid-fiscal-lifecycle/);
 await assert.rejects(mutateFiscalTemplate(f.run,'editor',approve,now+1),/forbidden/);
 await assert.rejects(readFiscalTemplate(f.run,'guest','t1'),/forbidden/);
 f.db.delete(p.role('reviewer'));
 await assert.rejects(mutateFiscalTemplate(f.run,'reviewer',approve,now+1),/forbidden/);
 assert.equal(f.db.get(p.template('t1')).template.revision,1);
 assert.equal(f.db.has(p.history('t1',2)),false);
});
test('fiscal storage blocks production, missing marker and malformed role',async()=>{
 const f=fixture();
 for(const marker of [{kind:'production',version:1},{kind:'synthetic-only',version:2},null]){
  f.db.set(paths.dataset,marker);
  await assert.rejects(mutateFiscalTemplate(f.run,'editor',create,now),/dataset-unavailable/);
  await assert.rejects(readFiscalTemplate(f.run,'editor','t1'),/dataset-unavailable/);
 }
 f.db.set(paths.dataset,{kind:'synthetic-only',version:1});
 f.db.set(p.role('editor'),{editor:true,reviewer:'yes'});
 await assert.rejects(mutateFiscalTemplate(f.run,'editor',create,now),/forbidden/);
 assert.equal(f.db.has(p.template('t1')),false);
});
test('fiscal storage rejects stale revision, duplicate create and preexisting history',async()=>{
 const f=fixture();
 await mutateFiscalTemplate(f.run,'editor',create,now);
 await assert.rejects(mutateFiscalTemplate(f.run,'editor',create,now),/fiscal-template-conflict/);
 await assert.rejects(mutateFiscalTemplate(f.run,'reviewer',{...approve,expectedRevision:2},now+1),/fiscal-template-conflict/);
 f.db.set(p.history('t1',2),{sentinel:true});
 await assert.rejects(mutateFiscalTemplate(f.run,'reviewer',approve,now+1),/fiscal-history-conflict/);
 assert.deepEqual(f.db.get(p.history('t1',2)),{sentinel:true});
 assert.equal(f.db.get(p.template('t1')).template.revision,1);
});
test('fiscal storage rejects corrupt history and leaves all documents unchanged on failed commit',async()=>{
 const f=fixture();
 await mutateFiscalTemplate(f.run,'editor',create,now);
 const event=structuredClone(f.db.get(p.history('t1',1)));
 f.db.delete(p.history('t1',1));
 await assert.rejects(readFiscalTemplate(f.run,'editor','t1'),/invalid-fiscal-history/);
 await assert.rejects(mutateFiscalTemplate(f.run,'reviewer',approve,now+1),/invalid-fiscal-history/);
 f.db.set(p.history('t1',1),event);
 f.reject();const before=structuredClone(f.db);
 await assert.rejects(mutateFiscalTemplate(f.run,'reviewer',approve,now+1),/synthetic commit failure/);
 assert.deepEqual(f.db,before);
});
test('fiscal storage reapproval and retirement preserve earlier snapshots and deny client-supplied actors',async()=>{
 const f=fixture();
 await assert.rejects(mutateFiscalTemplate(f.run,'editor',{...create,actorId:'reviewer'},now),/invalid-fiscal-request/);
 await assert.rejects(mutateFiscalTemplate(f.run,'editor',{...create,id:'../bad'},now),/invalid-fiscal-id/);
 await mutateFiscalTemplate(f.run,'editor',create,now);
 await mutateFiscalTemplate(f.run,'reviewer',approve,now+1);
 const revise={action:'revise',id:'t1',expectedRevision:2,data:{...data,fiscal:{...fiscal,packageCode:'0002'}}};
 await mutateFiscalTemplate(f.run,'editor',revise,now+2);
 assert.equal(f.db.get(p.template('t1')).template.approval,null);
 await mutateFiscalTemplate(f.run,'reviewer',{...approve,expectedRevision:3},now+3);
 await mutateFiscalTemplate(f.run,'editor',{action:'retire',id:'t1',expectedRevision:4},now+4);
 assert.equal(f.db.get(p.template('t1')).template.state,'retired');
 assert.equal(f.db.get(p.history('t1',2)).template.fiscal.packageCode,'0001');
 assert.equal(f.db.get(p.history('t1',4)).template.fiscal.packageCode,'0002');
 await assert.rejects(mutateFiscalTemplate(f.run,'editor',{...revise,expectedRevision:5},now+5),/invalid-fiscal-lifecycle/);
});
