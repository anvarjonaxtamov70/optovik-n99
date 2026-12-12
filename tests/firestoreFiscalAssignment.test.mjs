import test from 'node:test';
import assert from 'node:assert/strict';
import {paths} from '../backend/firestore-orders.mjs';
import {fiscalStoragePaths as p,mutateFiscalTemplate,assignFiscalTemplate,FISCAL_BATCH_LIMIT} from '../backend/firestore-fiscal-templates.mjs';
import {createFirestoreApi} from '../backend/firestore-api.mjs';
const now=1800000000000,fiscal={mxik:'00000000000000001',packageCode:'0001',vatPercent:0};
const product=(id)=>paths.product('parts',id);
const pick=(id,rev=1)=>({cat:'parts',id,expectedName:id,expectedRevision:rev});
const request={templateId:'t1',expectedTemplateRevision:2,products:[pick('a'),pick('b')]};
const batch={...request,batchId:'batch1'};
async function fixture(){
 const db=new Map([[paths.dataset,{kind:'synthetic-only',version:1}],[paths.admin('editor'),true],[paths.admin('reviewer'),true],[p.role('editor'),{editor:true,reviewer:false}],[p.role('reviewer'),{editor:false,reviewer:true}],[product('a'),{nomi:'a',narxi:100,qoldiq:3,revision:1,rasm:'https://example.test/a'}],[product('b'),{nomi:'b',narxi:200,qoldiq:0,revision:1}]]);
 let reject=false;const commits=[];
 const run=async(task,options={})=>{
  const writes=new Map();
  const get=async k=>{assert.equal(writes.size,0);return structuredClone(db.get(k)??null);};
  const result=await task({get,getAll:ks=>Promise.all(ks.map(get)),set:(k,v)=>{assert.notEqual(options.readOnly,true);writes.set(k,structuredClone(v));}});
  if(reject&&writes.size)throw Error('synthetic commit failure');
  if(writes.size)commits.push([...writes.keys()]);
  for(const [k,v] of writes)db.set(k,v);return result;
 };
 await mutateFiscalTemplate(run,'editor',{action:'create',id:'t1',expectedRevision:null,data:{label:'Synthetic',sourceRef:'synthetic-only',fiscal}},now);
 await mutateFiscalTemplate(run,'reviewer',{action:'approve',id:'t1',expectedRevision:1,approvalRef:'synthetic-review'},now+1);
 return {db,run,commits,reject:()=>{reject=true;}};
}
const preview=(f,b=request,actor='editor')=>assignFiscalTemplate(f.run,actor,b,now+2);
const apply=(f,b=batch,actor='editor')=>assignFiscalTemplate(f.run,actor,b,now+2,{apply:true});
test('fiscal batch preview is read-only and apply commits all products plus audit together',async()=>{
 const f=await fixture(),before=structuredClone(f.db);
 const plan=await preview(f);assert.equal(plan.safe,true);assert.equal(plan.summary.ready,2);assert.deepEqual(f.db,before);
 const result=await apply(f);
 assert.deepEqual(result.applied,[{cat:'parts',id:'a',revision:2},{cat:'parts',id:'b',revision:2}]);
 assert.equal(result.replayed,false);assert.deepEqual(f.commits.at(-1),[product('a'),product('b'),p.batch('batch1')]);
 assert.deepEqual(f.db.get(product('a')),{...before.get(product('a')),fiscal,revision:2,updatedAt:now+2});
 assert.deepEqual(f.db.get(product('b')),{...before.get(product('b')),fiscal,revision:2,updatedAt:now+2});
 assert.equal(f.db.get(p.batch('batch1')).actorId,'editor');
});
test('fiscal batch conflict, archived, stale and missing products prevent every write',async()=>{
 for(const scenario of ['conflict','archived','stale','missing','invalid']){
  const f=await fixture(),b=f.db.get(product('b'));
  if(scenario==='conflict')b.fiscal={...fiscal,packageCode:'2'};
  if(scenario==='archived')b.archived=true;
  if(scenario==='stale')b.revision=2;
  if(scenario==='missing')f.db.delete(product('b'));
  if(scenario==='invalid')b.fiscal={mxik:'bad'};
  const before=structuredClone(f.db);
  const plan=await preview(f);assert.equal(plan.safe,false);assert.equal(plan.summary[scenario],1);
  await assert.rejects(apply(f),/fiscal-assignment-conflict/);
  assert.deepEqual(f.db,before);
 }
});
test('fiscal batch retries are idempotent and reused IDs cannot change scope',async()=>{
 const f=await fixture();const first=await apply(f);const before=structuredClone(f.db),n=f.commits.length;
 assert.deepEqual(await apply(f),{...first,replayed:true});assert.equal(f.commits.length,n);
 await assert.rejects(apply(f,{...batch,products:[pick('a')]}),/fiscal-batch-conflict/);
 f.db.set(p.role('editor'),{editor:false,reviewer:false});
 await assert.rejects(apply(f),/forbidden/);
 f.db.set(p.role('editor'),{editor:true,reviewer:false});
 assert.deepEqual(f.db,before);
});
test('fiscal batch keeps matching products unchanged and detects changed approval before apply',async()=>{
 const f=await fixture();f.db.get(product('b')).fiscal={...fiscal};
 const before=structuredClone(f.db.get(product('b')));
 const result=await apply(f);
 assert.equal(result.summary.alreadyMatched,1);assert.equal(result.applied.length,1);assert.deepEqual(f.db.get(product('b')),before);
 const g=await fixture();assert.equal((await preview(g)).safe,true);
 await mutateFiscalTemplate(g.run,'editor',{action:'revise',id:'t1',expectedRevision:2,data:{label:'New',sourceRef:'synthetic',fiscal}},now+2);
 await assert.rejects(apply(g),/fiscal-template-conflict/);assert.equal(g.db.get(product('a')).fiscal,undefined);
});
test('fiscal batch rejects forbidden actor, unsafe requests, and non-synthetic data',async()=>{
 const f=await fixture();
 await assert.rejects(apply(f,batch,'reviewer'),/forbidden/);
 for(const b of [{...batch,actorId:'reviewer'},{...batch,products:[]},{...batch,products:[pick('a'),pick('a')]},{...batch,products:Array.from({length:FISCAL_BATCH_LIMIT+1},(_,i)=>pick('p'+i))},{...batch,products:[{...pick('a'),patch:{qoldiq:100}}]}])await assert.rejects(apply(f,b),/invalid-fiscal-request/);
 f.db.set(paths.dataset,{kind:'production',version:1});
 await assert.rejects(apply(f),/dataset-unavailable/);assert.equal(f.db.has(p.batch('batch1')),false);
});
test('fiscal batch commit failure cannot leave partial product or audit writes',async()=>{
 const f=await fixture();f.reject();const before=structuredClone(f.db);
 await assert.rejects(apply(f),/synthetic commit failure/);assert.deepEqual(f.db,before);
});
test('fiscal batch HTTP routes fix read and write modes and never enable production',async()=>{
 const f=await fixture(),modes=[];
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_FISCAL_TEMPLATES:'enabled'};
 const api=production=>createFirestoreApi({production,enabled:()=>true,authenticate:async()=> 'editor',clock:()=>now+2,runner:async()=>async(task,initial,options)=>{assert.deepEqual(initial,[]);modes.push(options.readOnly);return f.run(task,options);}});
 const send=(a,path,b,e=env)=>a.fetch(new Request('https://example.test/v1/admin/fiscal/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),e);
 const staging=api(false);
 assert.equal((await send(staging,'preview',request,{...env,N99_FISCAL_TEMPLATES:'disabled'})).status,404);
 assert.equal((await send(api(true),'apply',batch)).status,404);
 assert.equal((await send(staging,'preview',request)).status,200);
 assert.equal((await send(staging,'apply',batch)).status,200);
 assert.deepEqual(modes,[true,false]);
});
