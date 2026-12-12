// Offline full-catalog review gate. No network, database, credentials or deploy.
import {planFiscalAssignments} from './fiscal-template-planner.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const str=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=160;
const key=v=>str(v)&&v.length<=100&&!/[.#$[\]/\x00-\x20\x7f]/.test(v)&&!['__proto__','constructor','prototype'].includes(v)&&!/^__.*__$/.test(v);
const rev=v=>Number.isSafeInteger(v)&&v>=0&&v<Number.MAX_SAFE_INTEGER;
const fail=()=>{throw Error('invalid-production-fiscal-review');};
const blocked=reason=>({ready:false,reason,manifest:null,patches:[]});
export function reviewProductionFiscalCatalog(snapshot,review){
 if(!exact(snapshot,['items','next'])||snapshot.next!==null||!Array.isArray(snapshot.items)||snapshot.items.length<1||snapshot.items.length>20)fail();
 if(!exact(review,['version','project','catalogSourceRef','accountantApprovalRef','products'])||review.version!==1||review.project!=='optovikn99'||!str(review.catalogSourceRef)||!Array.isArray(review.products)||review.products.length!==snapshot.items.length)fail();
 const map=new Map(), root={tovarlar:Object.create(null)};
 for(const row of snapshot.items){
  if(!rec(row)||!key(row.cat)||!key(row.id)||!rec(row.data)||(row.data.archived!==false&&Object.hasOwn(row.data,'archived'))||!str(row.data.nomi)||!str(row.data.artikul)||!rev(row.data.revision)||!str(row.data.birlik))fail();
  const k=JSON.stringify([row.cat,row.id]);
  if(map.has(k))fail();map.set(k,row.data);
  (root.tovarlar[row.cat]??=Object.create(null))[row.id]=row.data;
 }
 const assignments=[],templates=[],seen=new Set();let pending=false;
 for(const [i,p] of review.products.entries()){
  if(!exact(p,['cat','id','expectedName','expectedRevision','article','unit','catalogEvidenceRef','fiscal','reviewed'])||!key(p.cat)||!key(p.id)||!str(p.expectedName)||!rev(p.expectedRevision)||!str(p.article)||!str(p.unit)||typeof p.reviewed!=='boolean')fail();
  const k=JSON.stringify([p.cat,p.id]),row=map.get(k);
  if(seen.has(k)||!row)fail();seen.add(k);
  if(row.nomi!==p.expectedName||row.revision!==p.expectedRevision||row.artikul!==p.article||row.birlik!==p.unit)return blocked('catalog-changed');
  if(!p.reviewed||!str(p.catalogEvidenceRef)||!rec(p.fiscal)){pending=true;continue;}
  const id='review-'+(i+1);
  templates.push({id,label:p.expectedName,approvalRef:review.accountantApprovalRef,fiscal:p.fiscal});
  assignments.push({cat:p.cat,id:p.id,expectedName:p.expectedName,expectedRevision:p.expectedRevision,templateId:id});
 }
 if(pending||!str(review.accountantApprovalRef))return blocked('external-review-required');
 const manifest={version:1,templates,assignments};
 try{
  const plan=planFiscalAssignments(root,manifest);
  if(!plan.safe)return blocked('catalog-conflict');
  return {ready:true,reason:null,manifest,patches:plan.patches,summary:plan.summary};
 }catch{return blocked('invalid-fiscal-data');}
}
