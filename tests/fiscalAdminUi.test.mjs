import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {emptyFiscalForm,parseFiscalForm,parsePendingBatch,fiscalForm,pickedProduct} from '../src/domain/fiscalAdmin.ts';
import {createFirestoreApi} from '../backend/firestore-api.mjs';
import {paths} from '../backend/firestore-orders.mjs';
import {fiscalStoragePaths} from '../backend/firestore-fiscal-templates.mjs';
const good={label:' Synthetic ',sourceRef:' synthetic ',mxik:'00000000000000001',packageCode:'0001',vat:'0',units:''};
test('fiscal UI never defaults tax values and preserves leading zero codes',()=>{
 assert.equal(parseFiscalForm(emptyFiscalForm()),null);
 const parsed=parseFiscalForm(good);
 assert.deepEqual(parsed,{label:'Synthetic',sourceRef:'synthetic',fiscal:{mxik:good.mxik,packageCode:'0001',vatPercent:0}});
 assert.equal(parseFiscalForm({...good,vat:''}),null);
 assert.equal(parseFiscalForm({...good,vat:'31'}),null);
 assert.equal(parseFiscalForm({...good,mxik:'1'}),null);
 assert.equal(parseFiscalForm({...good,units:'0'}),null);
 assert.equal(parseFiscalForm({...good,units:'9007199254740992'}),null);
 assert.equal(parseFiscalForm({...good,units:'2'}).fiscal.units,2);
 assert.equal(fiscalForm(parsed).packageCode,'0001');
});
test('fiscal pending retry retains exact ordered selection, id and revisions',()=>{
 const picked=pickedProduct({kategoriya:'parts',key:'a',nomi:'Synthetic',revision:2});
 const batch={batchId:'batch1',templateId:'template1',expectedTemplateRevision:3,products:[picked]};
 assert.deepEqual(parsePendingBatch(JSON.stringify(batch)),batch);
 for(const b of [{...batch,batchId:'../bad'},{...batch,expectedTemplateRevision:0},{...batch,products:[]},{...batch,products:[picked,picked]},{...batch,products:[{...picked,expectedRevision:-1}]}])assert.throws(()=>parsePendingBatch(JSON.stringify(b)));
});
test('fiscal role endpoint derives permission from authenticated actor, read-only transaction and synthetic gate',async()=>{
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_FISCAL_TEMPLATES:'enabled'};
 const db=new Map([[paths.dataset,{kind:'synthetic-only',version:1}],[paths.admin('editor'),true],[fiscalStoragePaths.role('editor'),{editor:true,reviewer:false}],[paths.admin('ordinary'),true]]);
 let calls=0;
 const api=createFirestoreApi({enabled:()=>true,authenticate:async req=>req.headers.get('Authorization'),runner:async()=>async(task,initial,options)=>{calls++;assert.deepEqual(initial,[]);assert.equal(options.readOnly,true);return task({get:async path=>db.get(path)??null,set:()=>assert.fail('role write')});}});
 const send=(actor,e=env,body={})=>api.fetch(new Request('https://example.test/v1/admin/fiscal/role',{method:'POST',headers:{Authorization:actor,'Content-Type':'application/json'},body:JSON.stringify(body)}),e);
 const res=await send('editor');assert.equal(res.status,200);assert.deepEqual(await res.json(),{editor:true,reviewer:false});
 assert.equal((await send('ordinary')).status,403);
 assert.equal((await send('ordinary',env,{actorId:'editor'})).status,400);
 const before=calls;assert.equal((await send('editor',{...env,N99_FISCAL_TEMPLATES:'disabled'})).status,404);assert.equal(calls,before);
 db.set(paths.dataset,{kind:'production',version:1});assert.equal((await send('editor')).status,503);
});
test('fiscal screen requires preview and explicit confirmation, persists batch before sending, and has both language dictionaries',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const ui=read('src/screens/admin/AdminFiscal.tsx');
 assert.match(ui,/if\(!fiscalTestBuild\|\|!uid\)/);
 assert.match(ui,/if\(!preview\?\.result\.safe\|\|pending\)return/);
 assert.match(ui,/await confirmAsync\(t\('fiscal.apply'\)/);
 assert.match(ui,/await savePendingBatch\(uid,batch\);setPending\(batch\);await submitBatch\(batch\)/);
 assert.match(ui,/onPress=\{\(\)=>void perform\(\(\)=>submitBatch\(pending\)\)\}/);
 assert.match(read('src/lib/orderBackend.ts'),/fiscalTestBuild=usesFirestoreCandidate&&/);
 for(const lang of ['uz','ru']){
  const dictionary=read('src/i18n/'+lang+'.ts');
  for(const key of new Set(ui.match(/fiscal\.[A-Za-z]+/g)))if(!['fiscal.mxik','fiscal.packageCode','fiscal.vatPercent','fiscal.units'].includes(key))assert.ok(dictionary.includes("'"+key+"'"),key+' missing '+lang);
 }
});
