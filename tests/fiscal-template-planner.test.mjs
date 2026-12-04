import test from 'node:test';
import assert from 'node:assert/strict';
import {planFiscalAssignments} from '../backend/fiscal-template-planner.mjs';
const fiscal={mxik:'00000000000000001',packageCode:'0001',vatPercent:0};
const template={id:'test-template',label:'Synthetic category',approvalRef:'synthetic-only',fiscal};
const a=(id,expectedName=id,expectedRevision=0)=>({cat:'c',id,expectedName,expectedRevision,templateId:template.id});
const manifest=(assignments,templates=[template])=>({version:1,templates,assignments});
const catalog=products=>({tovarlar:{c:products}});
test('one reviewed synthetic template plans multiple products without changing source or prices',()=>{
 const root=catalog({p:{nomi:'p',narxi:100,qoldiq:1},q:{nomi:'q',narxi:200,qoldiq:2,revision:3}});
 const before=JSON.stringify(root),m=manifest([a('p'),a('q','q',3)]);
 const result=planFiscalAssignments(root,m);
 assert.equal(result.safe,true);assert.equal(result.summary.ready,2);
 assert.deepEqual(result.patches,[{action:'edit',cat:'c',id:'p',expectedRevision:0,patch:{fiscal}},{action:'edit',cat:'c',id:'q',expectedRevision:3,patch:{fiscal}}]);
 assert.equal(JSON.stringify(root),before);result.patches[0].patch.fiscal.mxik='changed';assert.equal(template.fiscal.mxik,'00000000000000001');
});
test('already matching fiscal data is skipped and never rewritten',()=>{
 const root=catalog({p:{nomi:'p',fiscal:{vatPercent:0,packageCode:'0001',mxik:fiscal.mxik}}});
 const r=planFiscalAssignments(root,manifest([a('p')]));
 assert.equal(r.safe,true);assert.equal(r.summary.alreadyMatched,1);assert.deepEqual(r.patches,[]);
});
test('one conflicting code blocks all proposed patches',()=>{
 const r=planFiscalAssignments(catalog({p:{nomi:'p'},q:{nomi:'q',fiscal:{...fiscal,mxik:'00000000000000002'}}}),manifest([a('p'),a('q')]));
 assert.equal(r.safe,false);assert.equal(r.summary.conflict,1);assert.equal(r.summary.ready,1);assert.deepEqual(r.patches,[]);
});
test('missing archived stale and malformed products block the batch',()=>{
 const r=planFiscalAssignments(catalog({p:{nomi:'p',archived:true},q:{nomi:'q',revision:2},r:{nomi:'changed'},s:{nomi:'s',fiscal:{mxik:'bad'}},t:{nomi:'t',archived:'yes'}}),manifest(['p','q','r','s','t','missing'].map(x=>a(x))));
 assert.deepEqual(r.summary,{requested:6,ready:0,alreadyMatched:0,conflict:0,missing:1,archived:1,stale:2,invalid:2});assert.equal(r.safe,false);assert.deepEqual(r.patches,[]);
});
test('invalid templates and assignments fail closed',()=>{
 const root=catalog({p:{nomi:'p'}});
 for(const m of [manifest([a('p'),a('p')]),manifest([a('p')],[template,template]),manifest([a('p')],[{...template,approvalRef:''}]),manifest([a('p')],[{...template,fiscal:{...fiscal,mxik:'123'}}]),manifest([{...a('p'),templateId:'unknown'}]),manifest([a('__proto__')]),manifest([a('a/b')]),manifest([a('a'.repeat(101))]),manifest([{...a('p'),expectedRevision:-1}]),manifest([{...a('p'),extra:true}])])assert.throws(()=>planFiscalAssignments(root,m));
});
test('no inferred category-wide or name-based assignment; empty plan is not ready',()=>{
 const root=catalog({p:{nomi:'p'},q:{nomi:'p'}});
 assert.equal(planFiscalAssignments(root,manifest([])).safe,false);
 const r=planFiscalAssignments(root,manifest([a('p')]));
 assert.equal(r.patches.length,1);assert.equal(r.patches[0].id,'p');
});
