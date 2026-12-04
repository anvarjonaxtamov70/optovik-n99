// Offline semantic validation for fiscal collections in an encrypted candidate backup.
import {isDeepStrictEqual as eq} from 'node:util';
import {paths} from '../backend/firestore-orders.mjs';
import {fiscalStoragePaths as p} from '../backend/firestore-fiscal-templates.mjs';
import {fiscalRolePaths as rp,validFiscalRole} from '../backend/firestore-fiscal-roles.mjs';
import {createFiscalTemplate,transitionFiscalTemplate,validateFiscalTemplate} from '../backend/fiscal-template-lifecycle.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,k)=>rec(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const ok=v=>{if(!v)throw Error('Invalid fiscal backup');};
const nat=v=>Number.isSafeInteger(v)&&v>=0&&v<Number.MAX_SAFE_INTEGER;
const actor=v=>{ok(typeof v==='string');paths.admin(v);return v;};
const canonical=t=>validateFiscalTemplate(t);
const input=t=>({label:t.label,sourceRef:t.sourceRef,fiscal:t.fiscal});
export const FISCAL_BACKUP_COLLECTIONS=['n99FiscalTemplates','n99FiscalHistory','n99FiscalRoles','n99FiscalAssignments','n99FiscalRoleManagers','n99FiscalRoleControls','n99FiscalRoleChanges'];
export function verifyFiscalBackup(documents,capturedAt){
 const docs=new Map(documents.filter(d=>FISCAL_BACKUP_COLLECTIONS.includes(d.path.split('/')[0])).map(d=>[d.path,d.value]));
 if(!docs.size)return {};
 const counts={fiscalTemplates:0,fiscalHistory:0,fiscalRoles:0,fiscalAssignments:0,fiscalRoleManagers:0,fiscalRoleControls:0,fiscalRoleChanges:0};
 const usedHistory=new Set(),usedChanges=new Set();
 const at=v=>nat(v)&&v<=capturedAt;
 for(const [path,value] of docs){
  const [collection,key,...extra]=path.split('/');ok(!extra.length&&key);
  if(collection==='n99FiscalTemplates'){
   ok(exact(value,['template','updatedAt','updatedBy'])&&at(value.updatedAt));actor(value.updatedBy);
   const t=canonical(value.template);ok(p.template(t.id)===path&&t.revision<=docs.size);
   let prior=null,lastAt=0,lastActor;
   for(let n=1;n<=t.revision;n++){
    const hp=p.history(t.id,n),h=docs.get(hp);
    ok(exact(h,['template','at','actorId','action'])&&at(h.at)&&h.at>=lastAt);actor(h.actorId);
    const next=canonical(h.template);ok(next.id===t.id&&next.revision===n);
    let replay;
    if(n===1){ok(h.action==='create');replay=createFiscalTemplate({id:t.id,...input(next)},h.actorId);}
    else{
     const command={action:h.action,expectedRevision:n-1,...(h.action==='revise'?{data:input(next)}:h.action==='approve'?{approvalRef:next.approval?.approvalRef}:{})};
     replay=transitionFiscalTemplate(prior,command,h.actorId);
    }
    ok(eq(next,replay));prior=next;lastAt=h.at;lastActor=h.actorId;usedHistory.add(hp);
   }
   ok(eq(t,prior)&&value.updatedAt===lastAt&&value.updatedBy===lastActor);counts.fiscalTemplates++;
  }else if(collection==='n99FiscalHistory'){counts.fiscalHistory++;}
  else if(collection==='n99FiscalRoles'){
   ok(p.role(decodeURIComponent(key))===path&&validFiscalRole(value));counts.fiscalRoles++;
  }else if(collection==='n99FiscalRoleManagers'){
   ok(rp.manager(decodeURIComponent(key))===path&&value===true);counts.fiscalRoleManagers++;
  }else if(collection==='n99FiscalRoleControls'){
   const uid=decodeURIComponent(key);
   ok(rp.control(uid)===path&&exact(value,['revision','role','updatedAt'])&&nat(value.revision)&&value.revision>=1&&value.revision<=docs.size&&validFiscalRole(value.role)&&at(value.updatedAt));
   let prior,lastAt=0;
   for(let n=1;n<=value.revision;n++){
    const hp=rp.change(uid,n),h=docs.get(hp);
    ok(exact(h,['targetUid','actorId','revision','previous','role','at'])&&h.targetUid===uid&&h.actorId!==uid&&h.revision===n&&at(h.at)&&h.at>=lastAt&&(h.previous===null||validFiscalRole(h.previous))&&validFiscalRole(h.role)&&!eq(h.previous,h.role));
    actor(h.actorId);if(n>1)ok(eq(h.previous,prior));prior=h.role;lastAt=h.at;usedChanges.add(hp);
   }
   ok(eq(prior,value.role)&&eq(docs.get(p.role(uid)),value.role)&&lastAt===value.updatedAt);counts.fiscalRoleControls++;
  }else if(collection==='n99FiscalRoleChanges'){counts.fiscalRoleChanges++;}
  else if(collection==='n99FiscalAssignments'){
   ok(p.batch(key)===path&&exact(value,['actorId','request','at','result'])&&at(value.at));actor(value.actorId);
   const q=value.request,s=value.result;
   ok(exact(q,['templateId','expectedTemplateRevision','products'])&&nat(q.expectedTemplateRevision)&&q.expectedTemplateRevision>0&&Array.isArray(q.products)&&q.products.length>=1&&q.products.length<=20);
   const history=docs.get(p.history(q.templateId,q.expectedTemplateRevision));
   ok(history?.template?.state==='approved'&&history.at<=value.at&&docs.has(p.template(q.templateId)));
   const selected=new Map();
   for(const v of q.products){
    ok(exact(v,['cat','id','expectedName','expectedRevision'])&&typeof v.expectedName==='string'&&v.expectedName.trim()===v.expectedName&&v.expectedName.length>0&&v.expectedName.length<=160&&nat(v.expectedRevision));
    const pp=paths.product(v.cat,v.id);ok(!selected.has(pp));selected.set(pp,v);
   }
   ok(exact(s,['safe','summary','applied'])&&s.safe===true&&Array.isArray(s.applied));
   const k=['requested','ready','alreadyMatched','conflict','missing','archived','stale','invalid'];
   ok(exact(s.summary,k)&&k.every(x=>nat(s.summary[x]))&&s.summary.requested===selected.size&&s.summary.ready+s.summary.alreadyMatched===selected.size&&s.applied.length===s.summary.ready&&k.slice(3).every(x=>s.summary[x]===0));
   const done=new Set();
   for(const v of s.applied){
    ok(exact(v,['cat','id','revision']));const pp=paths.product(v.cat,v.id);
    ok(selected.has(pp)&&!done.has(pp)&&v.revision===selected.get(pp).expectedRevision+1);done.add(pp);
   }
   counts.fiscalAssignments++;
  }
 }
 ok(usedHistory.size===counts.fiscalHistory&&usedChanges.size===counts.fiscalRoleChanges);
 return counts;
}
