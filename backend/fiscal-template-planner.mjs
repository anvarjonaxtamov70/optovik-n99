// Offline, explicit fiscal assignment planning. This module never changes a catalog.
// A template records merchant approval; it cannot independently establish tax correctness.
import {validateProductFiscal} from './payme-fiscal.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const own=(v,k)=>rec(v)&&Object.hasOwn(v,k)?v[k]:undefined;
const id=v=>typeof v==='string'&&v.length>=1&&v.length<=100&&!/[.#$[\]/\x00-\x20\x7f]/.test(v)&&!['__proto__','constructor','prototype'].includes(v)&&!/^__.*__$/.test(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fail=()=>{throw Error('invalid-fiscal-plan');};
const str=(v,max)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max;
const revision=v=>Number.isSafeInteger(v)&&v>=0&&v<Number.MAX_SAFE_INTEGER;
const fiscal=v=>{
 const f=validateProductFiscal(v);
 return {mxik:f.code,packageCode:f.package_code,vatPercent:f.vat_percent,...(f.units===undefined?{}:{units:f.units})};
};
export function planFiscalAssignments(root,manifest){
 if(!rec(root)||!rec(root.tovarlar)||!exact(manifest,['version','templates','assignments'])||manifest.version!==1||!Array.isArray(manifest.templates)||manifest.templates.length<1||manifest.templates.length>1000||!Array.isArray(manifest.assignments)||manifest.assignments.length>10000)fail();
 const templates=new Map();
 for(const t of manifest.templates){
  if(!exact(t,['id','label','approvalRef','fiscal'])||!id(t.id)||!str(t.label,160)||!str(t.approvalRef,160)||templates.has(t.id))fail();
  templates.set(t.id,fiscal(t.fiscal));
 }
 const seen=new Set(),patches=[];
 const summary={requested:manifest.assignments.length,ready:0,alreadyMatched:0,conflict:0,missing:0,archived:0,stale:0,invalid:0};
 for(const a of manifest.assignments){
  if(!exact(a,['cat','id','expectedName','expectedRevision','templateId'])||!id(a.cat)||!id(a.id)||!str(a.expectedName,160)||!revision(a.expectedRevision)||!templates.has(a.templateId))fail();
  const key=JSON.stringify([a.cat,a.id]);if(seen.has(key))fail();seen.add(key);
  const p=own(own(root.tovarlar,a.cat),a.id),target=templates.get(a.templateId);
  if(p===undefined){summary.missing++;continue;}
  if(!rec(p)||typeof p.nomi!=='string'||!revision(p.revision??0)||(p.archived!==undefined&&typeof p.archived!=='boolean')){summary.invalid++;continue;}
  if(p.archived===true){summary.archived++;continue;}
  if(p.nomi!==a.expectedName||(p.revision??0)!==a.expectedRevision){summary.stale++;continue;}
  if(p.fiscal!==undefined&&p.fiscal!==null){
   try{if(JSON.stringify(fiscal(p.fiscal))===JSON.stringify(target))summary.alreadyMatched++;else summary.conflict++;}
   catch{summary.invalid++;}
   continue;
  }
  summary.ready++;
  patches.push({action:'edit',cat:a.cat,id:a.id,expectedRevision:a.expectedRevision,patch:{fiscal:{...target}}});
 }
 // Do not supply executable patches for a partially reviewed or conflicting batch.
 const safe=summary.ready+summary.alreadyMatched===summary.requested&&summary.requested>0;
 return {summary,safe,patches:safe?patches:[]};
}
