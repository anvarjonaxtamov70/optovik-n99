import test from 'node:test';
import assert from 'node:assert/strict';
import {createFiscalTemplate,transitionFiscalTemplate,planApprovedFiscalAssignments} from '../backend/fiscal-template-lifecycle.mjs';
const fiscal={mxik:'00000000000000001',packageCode:'0001',vatPercent:0};
const data={label:'Synthetic part',sourceRef:'synthetic-catalog-reference',fiscal};
const draft=()=>createFiscalTemplate({id:'t1',...data},'author');
const approve=t=>transitionFiscalTemplate(t,{action:'approve',expectedRevision:t.revision,approvalRef:'synthetic-review'},'reviewer');
const root={tovarlar:{c:{p:{nomi:'Part',revision:2,narxi:500,qoldiq:4},q:{nomi:'Other',revision:1}}}};
const assignment=(t,extra={})=>({cat:'c',id:'p',expectedName:'Part',expectedRevision:2,templateId:t.id,expectedTemplateRevision:t.revision,...extra});
test('fiscal lifecycle creates a canonical draft with no implied approval',()=>{
 const t=draft();assert.equal(t.state,'draft');assert.equal(t.revision,1);assert.equal(t.approval,null);
 t.fiscal.mxik='changed';assert.equal(fiscal.mxik,'00000000000000001');
 assert.throws(()=>createFiscalTemplate({id:'t1',...data,approval:{}},'author'));
 assert.throws(()=>createFiscalTemplate({id:'t1',...data,sourceRef:''},'author'));
 assert.throws(()=>createFiscalTemplate({id:'t1',...data,fiscal:{...fiscal,mxik:'invalid'}},'author'));
});
test('approval requires independent reviewer, exact revision and explicit reference',()=>{
 const t=draft(),cmd={action:'approve',expectedRevision:1,approvalRef:'synthetic-review'};
 assert.throws(()=>transitionFiscalTemplate(t,cmd,'author'));
 assert.throws(()=>transitionFiscalTemplate(t,{...cmd,expectedRevision:2},'reviewer'));
 assert.throws(()=>transitionFiscalTemplate(t,{...cmd,approvalRef:''},'reviewer'));
 const a=approve(t);assert.equal(a.revision,2);assert.equal(a.state,'approved');assert.deepEqual(a.approval,{reviewerId:'reviewer',approvalRef:'synthetic-review'});assert.equal(t.state,'draft');
 assert.throws(()=>approve(a));
});
test('revising approved content invalidates prior approval and stale template selections',()=>{
 const a=approve(draft());
 const next=transitionFiscalTemplate(a,{action:'revise',expectedRevision:2,data:{...data,fiscal:{...fiscal,packageCode:'0002'}}},'editor');
 assert.equal(next.revision,3);assert.equal(next.authorId,'editor');assert.equal(next.state,'draft');assert.equal(next.approval,null);assert.equal(a.fiscal.packageCode,'0001');
 assert.throws(()=>planApprovedFiscalAssignments(root,[next],[assignment(a)]));
 const b=approve(next);assert.throws(()=>planApprovedFiscalAssignments(root,[b],[assignment(a)]));
 assert.equal(planApprovedFiscalAssignments(root,[b],[assignment(b)]).patches[0].patch.fiscal.packageCode,'0002');
});
test('retirement is terminal and cannot be used for new plans',()=>{
 for(const t of [draft(),approve(draft())]){
  const retired=transitionFiscalTemplate(t,{action:'retire',expectedRevision:t.revision},'operator');
  assert.equal(retired.state,'retired');assert.equal(retired.revision,t.revision+1);
  assert.throws(()=>approve(retired));assert.throws(()=>transitionFiscalTemplate(retired,{action:'revise',expectedRevision:retired.revision,data},'operator'));
  assert.throws(()=>planApprovedFiscalAssignments(root,[retired],[assignment(retired)]));
 }
});
test('approved plan pins template revisions and preserves existing product conflict and stale guards',()=>{
 const t=approve(draft()),before=JSON.stringify(root);
 const result=planApprovedFiscalAssignments(root,[t],[assignment(t)]);
 assert.equal(result.safe,true);assert.deepEqual(result.templateRevisions,[{id:'t1',revision:2}]);
 assert.deepEqual(result.patches,[{action:'edit',cat:'c',id:'p',expectedRevision:2,patch:{fiscal}}]);assert.equal(JSON.stringify(root),before);
 const stale=planApprovedFiscalAssignments(root,[t],[assignment(t,{expectedRevision:1})]);assert.equal(stale.safe,false);assert.deepEqual(stale.patches,[]);
 const conflicted={tovarlar:{c:{p:{...root.tovarlar.c.p,fiscal:{...fiscal,packageCode:'0002'}}}}};
 const conflict=planApprovedFiscalAssignments(conflicted,[t],[assignment(t)]);assert.equal(conflict.safe,false);assert.deepEqual(conflict.patches,[]);
});
test('planning rejects drafts, duplicates, missing revisions and malformed approval data',()=>{
 const t=approve(draft()),d=draft();
 for(const [ts,as] of [[[d],[assignment(d)]],[[t,t],[assignment(t)]],[[t],[assignment(t),assignment(t)]],[[t],[assignment(t,{expectedTemplateRevision:1})]],[[{...t,approval:{reviewerId:'author',approvalRef:'synthetic'}}],[assignment(t)]],[[t],[assignment(t,{templateId:'missing'})]]]){
  assert.throws(()=>planApprovedFiscalAssignments(root,ts,as));
 }
 assert.equal(planApprovedFiscalAssignments(root,[t],[]).safe,false);
});
