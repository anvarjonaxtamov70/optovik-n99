// Pure lifecycle model. Actor identifiers MUST come from trusted server auth
// in a future adapter; this module alone does not authenticate or approve tax codes.
import {validateProductFiscal} from './payme-fiscal.mjs';
import {planFiscalAssignments} from './fiscal-template-planner.mjs';
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const str=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const id=v=>str(v,100)&&!/[.#$[\]/\x00-\x20\x7f]/.test(v)&&!['__proto__','constructor','prototype'].includes(v)&&!/^__.*__$/.test(v);
const rev=v=>Number.isSafeInteger(v)&&v>=1&&v<Number.MAX_SAFE_INTEGER;
const fail=()=>{throw Error('invalid-fiscal-lifecycle');};
const canonical=v=>{const f=validateProductFiscal(v);return {mxik:f.code,packageCode:f.package_code,vatPercent:f.vat_percent,...(f.units===undefined?{}:{units:f.units})};};
const data=v=>{if(!exact(v,['label','sourceRef','fiscal'])||!str(v.label,160)||!str(v.sourceRef,300))fail();return {label:v.label,sourceRef:v.sourceRef,fiscal:canonical(v.fiscal)};};
const keys=['id','revision','state','authorId','label','sourceRef','fiscal','approval'];
export function validateFiscalTemplate(t){
 if(!exact(t,keys)||!id(t.id)||!rev(t.revision)||!id(t.authorId)||!['draft','approved','retired'].includes(t.state))fail();
 const d=data({label:t.label,sourceRef:t.sourceRef,fiscal:t.fiscal});
 let approval=null;
 if(t.state==='draft'){if(t.approval!==null)fail();}
 else if(t.state==='approved'||t.approval!==null){
  if(!exact(t.approval,['reviewerId','approvalRef'])||!id(t.approval.reviewerId)||t.approval.reviewerId===t.authorId||!str(t.approval.approvalRef,160))fail();
  approval={...t.approval};
 }
 return {id:t.id,revision:t.revision,state:t.state,authorId:t.authorId,...d,approval};
}
export function createFiscalTemplate(input,actorId){
 if(!exact(input,['id','label','sourceRef','fiscal'])||!id(input.id)||!id(actorId))fail();
 return {id:input.id,revision:1,state:'draft',authorId:actorId,...data({label:input.label,sourceRef:input.sourceRef,fiscal:input.fiscal}),approval:null};
}
export function transitionFiscalTemplate(current,command,actorId){
 const t=validateFiscalTemplate(current);
 if(!record(command)||!id(actorId)||command.expectedRevision!==t.revision||!rev(t.revision+1)||t.state==='retired')fail();
 const revision=t.revision+1;
 if(command.action==='revise'){
  if(!exact(command,['action','expectedRevision','data']))fail();
  return {...t,...data(command.data),revision,state:'draft',authorId:actorId,approval:null};
 }
 if(command.action==='approve'){
  if(!exact(command,['action','expectedRevision','approvalRef'])||t.state!=='draft'||actorId===t.authorId||!str(command.approvalRef,160))fail();
  return {...t,revision,state:'approved',approval:{reviewerId:actorId,approvalRef:command.approvalRef}};
 }
 if(command.action==='retire'){
  if(!exact(command,['action','expectedRevision']))fail();
  return {...t,revision,state:'retired'};
 }
 fail();
}
// A preview is not a write authorization. A future transaction must re-read
// templates and products, re-check trusted roles and revisions before any apply.
export function planApprovedFiscalAssignments(root,templates,assignments){
 if(!Array.isArray(templates)||templates.length>1000||!Array.isArray(assignments)||assignments.length>10000)fail();
 const byId=new Map();
 for(const input of templates){const t=validateFiscalTemplate(input);if(byId.has(t.id))fail();byId.set(t.id,t);}
 const selected=new Map(),mapped=[];
 for(const a of assignments){
  if(!exact(a,['cat','id','expectedName','expectedRevision','templateId','expectedTemplateRevision']))fail();
  const t=byId.get(a.templateId);
  if(!t||t.state!=='approved'||a.expectedTemplateRevision!==t.revision)fail();
  selected.set(t.id,{id:t.id,label:t.label,approvalRef:t.approval.approvalRef,fiscal:t.fiscal});
  const {expectedTemplateRevision,...assignment}=a;mapped.push(assignment);
 }
 if(!mapped.length)return {safe:false,summary:{requested:0,ready:0,alreadyMatched:0,conflict:0,missing:0,archived:0,stale:0,invalid:0},patches:[],templateRevisions:[]};
 const result=planFiscalAssignments(root,{version:1,templates:[...selected.values()],assignments:mapped});
 return {...result,templateRevisions:[...selected.keys()].sort().map(id=>({id,revision:byId.get(id).revision}))};
}
