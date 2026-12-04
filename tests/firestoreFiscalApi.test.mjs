import test from 'node:test';
import assert from 'node:assert/strict';
import {createFirestoreApi} from '../backend/firestore-api.mjs';
import {paths} from '../backend/firestore-orders.mjs';
import {fiscalStoragePaths as p} from '../backend/firestore-fiscal-templates.mjs';
const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_FISCAL_TEMPLATES:'enabled'};
const data={label:'Synthetic part',sourceRef:'synthetic-reference',fiscal:{mxik:'00000000000000001',packageCode:'0001',vatPercent:0}};
const create=id=>({action:'create',id,expectedRevision:null,data});
const approve={action:'approve',id:'a',expectedRevision:1,approvalRef:'synthetic-review'};
const prefix='/v1/admin/fiscal/';
function fixture(production=false){
 const db=new Map([[paths.dataset,{kind:'synthetic-only',version:1}],[paths.admin('editor'),true],[paths.admin('reviewer'),true],[paths.admin('ordinary'),true],[p.role('editor'),{editor:true,reviewer:false}],[p.role('reviewer'),{editor:false,reviewer:true}]]);
 const modes=[];let authCalls=0;
 const api=createFirestoreApi({production,enabled:()=>true,clock:()=>1800000000000,authenticate:async req=>{authCalls++;const a=req.headers.get('Authorization');return ['editor','reviewer','guest','ordinary'].includes(a)?a:null;},runner:async()=>async(task,initial,options)=>{
  assert.deepEqual(initial,[]);modes.push(options.readOnly);
  const writes=new Map();
  const result=await task({get:async path=>structuredClone(db.get(path)??null),set:(path,value)=>{assert.equal(options.readOnly,false);writes.set(path,structuredClone(value));},reference:path=>path,query:async q=>{
   assert.deepEqual(q.from,[{collectionId:'n99FiscalTemplates'}]);
   assert.deepEqual(q.orderBy,[{field:{fieldPath:'__name__'},direction:'ASCENDING'}]);
   assert.ok(q.limit<=21);
   const after=q.startAt?.values[0].referenceValue??'';
   if(q.startAt)assert.equal(q.startAt.before,false);
   return [...db.entries()].filter(([path])=>path.startsWith('n99FiscalTemplates/')&&path>after).sort(([a],[b])=>a.localeCompare(b)).slice(0,q.limit).map(([path,value])=>({path,value:structuredClone(value)}));
  }});
  for(const [path,value] of writes)db.set(path,value);return result;
 }});
 const call=(action,body={},actor='editor',e=env)=>api.fetch(new Request('https://example.test'+prefix+action,{method:'POST',headers:{'Content-Type':'application/json',Authorization:actor},body:JSON.stringify(body)}),e);
 return {db,call,modes,authCalls:()=>authCalls};
}
test('fiscal routes are absent by default and always absent in production before authentication',async()=>{
 const f=fixture();
 for(const e of [{},{...env,N99_FISCAL_TEMPLATES:'disabled'},{...env,FIREBASE_PROJECT_ID:'optovikn99'},{...env,N99_DATASET:'production'},{...env,N99_FIRESTORE_CANDIDATE:'disabled'}]){
  assert.equal((await f.call('mutate',create('a'),'editor',e)).status,404);
 }
 assert.equal(f.authCalls(),0);assert.deepEqual(f.modes,[]);
 const prod=fixture(true);
 for(const route of ['list','get','history','mutate'])assert.equal((await prod.call(route)).status,404);
 assert.equal(prod.authCalls(),0);
});
test('fiscal routes enforce authenticated identity, explicit roles and read-only modes',async()=>{
 const f=fixture();
 assert.equal((await f.call('list',{},'bad')).status,401);
 for(const actor of ['guest','ordinary'])assert.equal((await f.call('list',{},actor)).status,403);
 assert.equal((await f.call('mutate',create('a'),'reviewer')).status,403);
 assert.equal((await f.call('mutate',create('a'))).status,200);
 assert.equal((await f.call('mutate',approve)).status,403);
 assert.equal((await f.call('mutate',approve,'reviewer')).status,200);
 const got=await f.call('get',{id:'a'});
 assert.equal(got.headers.get('Cache-Control'),'no-store');
 assert.equal((await got.json()).template.template.state,'approved');
 assert.deepEqual(f.modes,[true,true,false,false,false,false,true]);
});
test('fiscal list uses bounded cursor and returns validated current snapshots',async()=>{
 const f=fixture();
 for(const k of ['a','b','c'])assert.equal((await f.call('mutate',create(k))).status,200);
 const one=await (await f.call('list',{limit:2})).json();
 assert.deepEqual(one.items.map(x=>x.template.id),['a','b']);assert.equal(one.next,'b');
 const two=await (await f.call('list',{limit:2,cursor:one.next})).json();
 assert.deepEqual(two.items.map(x=>x.template.id),['c']);assert.equal(two.next,null);
 for(const b of [{limit:21},{limit:0},{cursor:'../bad'},{collection:'n99Admins'},{actorId:'reviewer'}])assert.equal((await f.call('list',b)).status,400);
 f.db.delete(p.history('a',1));
 const corrupt=await f.call('list');assert.equal(corrupt.status,503);assert.deepEqual(await corrupt.json(),{error:'unavailable'});
});
test('fiscal historical read preserves past state and reports absent revisions safely',async()=>{
 const f=fixture();
 await f.call('mutate',create('a'));await f.call('mutate',approve,'reviewer');
 const history=await (await f.call('history',{id:'a',revision:1})).json();
 assert.equal(history.history.template.state,'draft');assert.equal(history.history.actorId,'editor');
 assert.equal((await (await f.call('history',{id:'a',revision:3})).json()).history,null);
 assert.equal((await (await f.call('get',{id:'missing'})).json()).template,null);
 assert.equal((await f.call('history',{id:'a',revision:0})).status,400);
 f.db.delete(p.history('a',1));assert.equal((await f.call('history',{id:'a',revision:1})).status,503);
});
test('fiscal mutation rejects spoofed actor, stale revision and non-synthetic marker without writes',async()=>{
 const f=fixture();
 assert.equal((await f.call('mutate',{...create('a'),actorId:'reviewer'})).status,400);
 await f.call('mutate',create('a'));
 const duplicate=await f.call('mutate',create('a'));assert.equal(duplicate.status,409);assert.deepEqual(await duplicate.json(),{error:'fiscal-template-conflict'});
 assert.equal((await f.call('mutate',{...approve,expectedRevision:2},'reviewer')).status,409);
 f.db.set(paths.dataset,{kind:'production',version:1});
 assert.equal((await f.call('mutate',approve,'reviewer')).status,503);
 assert.equal(f.db.get(p.template('a')).template.revision,1);assert.equal(f.db.has(p.history('a',2)),false);
});
