import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createFirestoreApi} from '../backend/firestore-api.mjs';
import {paths} from '../backend/firestore-orders.mjs';
import {fiscalRolePaths as rp} from '../backend/firestore-fiscal-roles.mjs';
import {fiscalStoragePaths as p} from '../backend/firestore-fiscal-templates.mjs';
const now=1800000000000,env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_FISCAL_TEMPLATES:'enabled'};
const editor={editor:true,reviewer:false},off={editor:false,reviewer:false};
const body={targetUid:'target',expectedRevision:0,expectedRole:null,role:editor};
function fixture(production=false){
 const db=new Map([[paths.dataset,{kind:'synthetic-only',version:1}],[paths.admin('manager'),true],[rp.manager('manager'),true],[paths.admin('target'),true],[paths.admin('other'),true],[rp.manager('other'),true],[paths.admin('ordinary'),true],[paths.product('parts','a'),{nomi:'Synthetic',narxi:100,qoldiq:2,revision:1}]]);
 const modes=[];let auth=0;
 const api=createFirestoreApi({production,enabled:()=>true,clock:()=>now,authenticate:async req=>{auth++;return req.headers.get('Authorization');},runner:async()=>async(task,_initial,options)=>{
  modes.push(options.readOnly);const writes=new Map();
  const result=await task({get:async path=>{assert.equal(writes.size,0);return structuredClone(db.get(path)??null);},set:(path,value)=>{assert.equal(options.readOnly,false);writes.set(path,structuredClone(value));}});
  for(const [path,value] of writes)db.set(path,value);return result;
 }});
 const send=(path,b={},actor='manager',e=env)=>api.fetch(new Request('https://example.test'+path,{method:'POST',headers:{'Content-Type':'application/json',...(actor?{Authorization:actor}:{})},body:JSON.stringify(b)}),e);
 return {db,modes,send,auth:()=>auth};
}
const prefix='/v1/admin/fiscal/';
test('role management routes reject production and disabled builds before authentication',async()=>{
 for(const production of [true,false]){
  const f=fixture(production);
  for(const route of ['manager','role-target','role-change'])assert.equal((await f.send(prefix+route,body,'manager',production?env:{...env,N99_FISCAL_TEMPLATES:'disabled'})).status,404);
  assert.equal(f.auth(),0);assert.deepEqual(f.modes,[]);
 }
});
test('manager role target and change enforce current authenticated manager and fixed transaction modes',async()=>{
 const f=fixture();
 assert.equal((await f.send(prefix+'manager',{},null)).status,401);
 assert.equal((await f.send(prefix+'manager',{},'ordinary')).status,403);
 assert.equal((await f.send(prefix+'role-target',{targetUid:'target'},'ordinary')).status,403);
 assert.equal((await f.send(prefix+'role-change',body,'ordinary')).status,403);
 assert.deepEqual(await (await f.send(prefix+'manager')).json(),{manager:true});
 const target=await f.send(prefix+'role-target',{targetUid:'target'});
 assert.equal(target.status,200);assert.deepEqual(await target.json(),{targetUid:'target',admin:true,role:null,revision:0,updatedAt:0});
 assert.deepEqual(await (await f.send(prefix+'role-change',body)).json(),{revision:1,role:editor,changed:true});
 assert.deepEqual(f.modes.slice(-3),[true,true,false]);
 f.db.delete(rp.manager('manager'));
 assert.equal((await f.send(prefix+'role-change',{...body,expectedRevision:1,expectedRole:editor,role:off})).status,403);
 assert.deepEqual(f.db.get(p.role('target')),editor);
});
test('role management forbids own and manager targets, spoofing, stale requests and allows removed admin revocation',async()=>{
 const f=fixture();
 for(const targetUid of ['manager','other','guest']){
  assert.equal((await f.send(prefix+'role-target',{targetUid})).status,403);
  assert.equal((await f.send(prefix+'role-change',{...body,targetUid})).status,403);
 }
 assert.equal((await f.send(prefix+'role-change',{...body,actorId:'manager'})).status,400);
 assert.equal((await f.send(prefix+'role-change',body)).status,200);
 const stale=await f.send(prefix+'role-change',{...body,role:off});assert.equal(stale.status,409);assert.deepEqual(await stale.json(),{error:'fiscal-role-conflict'});
 f.db.delete(paths.admin('target'));
 const current=await (await f.send(prefix+'role-target',{targetUid:'target'})).json();assert.equal(current.admin,false);
 assert.equal((await f.send(prefix+'role-change',{...body,expectedRevision:1,expectedRole:editor,role:{editor:false,reviewer:true}})).status,403);
 assert.equal((await f.send(prefix+'role-change',{...body,expectedRevision:1,expectedRole:editor,role:off})).status,200);
 assert.equal(f.db.get(rp.change('target',2)).actorId,'manager');
});
test('template-enabled staging refuses direct fiscal changes through generic product API',async()=>{
 const f=fixture(),product=paths.product('parts','a'),before=structuredClone(f.db.get(product));
 for(const fiscal of [null,{mxik:'00000000000000001',packageCode:'0001',vatPercent:0}]){
  const result=await f.send('/v1/admin/product',{cat:'parts',id:'a',action:'edit',expectedRevision:1,patch:{fiscal}},'ordinary');
  assert.equal(result.status,403);assert.deepEqual(await result.json(),{error:'fiscal-direct-edit-disabled'});assert.deepEqual(f.db.get(product),before);
 }
 assert.equal((await f.send('/v1/admin/product',{cat:'parts',id:'a',action:'quick',expectedRevision:1,patch:{narxi:110}},'ordinary')).status,200);
 assert.equal(f.db.get(product).narxi,110);
});
test('manager screen uses explicit target lookup, confirmation, expected revision and both dictionaries',()=>{
 const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
 const ui=read('src/screens/admin/AdminFiscalRoles.tsx');
 assert.match(ui,/if\(!fiscalTestBuild\|\|!uid\)/);
 assert.match(ui,/fiscalRequest<\{manager:boolean\}>\('manager',\{\},uid\)/);
 assert.match(ui,/await confirmAsync/);
 assert.match(ui,/expectedRevision:target.revision,expectedRole:target.role/);
 assert.match(ui,/target.targetUid!==query.trim\(\)/);
 for(const lang of ['uz','ru'])for(const key of new Set(ui.match(/fiscal\.[A-Za-z]+/g)))assert.ok(read('src/i18n/'+lang+'.ts').includes("'"+key+"'"),key+' missing '+lang);
});
