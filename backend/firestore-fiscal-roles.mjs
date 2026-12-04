// Synthetic-only privileged role management. Manager grants are provisioned out
// of band by a trusted operator, never by a public API or this adapter.
import {paths} from './firestore-orders.mjs';
import {fiscalStoragePaths} from './firestore-fiscal-templates.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,k)=>rec(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const ok=(v,message='invalid-fiscal-role-request',status=400)=>{if(!v)throw Object.assign(Error(message),{status});};
export const validFiscalRole=v=>exact(v,['editor','reviewer'])&&typeof v.editor==='boolean'&&typeof v.reviewer==='boolean';
const rev=v=>Number.isSafeInteger(v)&&v>=0&&v<Number.MAX_SAFE_INTEGER;
const uidPath=uid=>paths.admin(uid).split('/')[1];
export const fiscalRolePaths={
 manager:uid=>'n99FiscalRoleManagers/'+uidPath(uid),
 control:uid=>'n99FiscalRoleControls/'+uidPath(uid),
 change:(uid,n)=>{ok(rev(n)&&n>0);return 'n99FiscalRoleChanges/'+uidPath(uid)+'.'+n;}
};
const same=(a,b)=>a===null&&b===null||validFiscalRole(a)&&validFiscalRole(b)&&a.editor===b.editor&&a.reviewer===b.reviewer;
export async function changeFiscalRole(run,actor,body,now){
 ok(exact(body,['targetUid','expectedRevision','expectedRole','role'])&&typeof body.targetUid==='string'&&rev(body.expectedRevision)&&(body.expectedRole===null||validFiscalRole(body.expectedRole))&&validFiscalRole(body.role)&&Number.isSafeInteger(now)&&now>=0);
 const target=body.targetUid;
 ok(actor!==target,'forbidden',403);
 const rolePath=fiscalStoragePaths.role(target),controlPath=fiscalRolePaths.control(target);
 return run(async tx=>{
  const marker=await tx.get(paths.dataset);
  ok(marker?.kind==='synthetic-only'&&marker.version===1,'dataset-unavailable',503);
  ok(await tx.get(paths.admin(actor))===true&&await tx.get(fiscalRolePaths.manager(actor))===true,'forbidden',403);
  ok(await tx.get(fiscalRolePaths.manager(target))===null,'forbidden',403);
  const admin=await tx.get(paths.admin(target));
  ok((!body.role.editor&&!body.role.reviewer)||admin===true,'forbidden',403);
  const previous=await tx.get(rolePath),control=await tx.get(controlPath);
  ok(previous===null||validFiscalRole(previous),'invalid-fiscal-role-storage',503);
  let revision=0;
  if(control!==null){
   ok(exact(control,['revision','role','updatedAt'])&&rev(control.revision)&&control.revision>0&&same(control.role,previous)&&Number.isSafeInteger(control.updatedAt)&&control.updatedAt>=0,'invalid-fiscal-role-storage',503);
   revision=control.revision;
   const last=await tx.get(fiscalRolePaths.change(target,revision));
   ok(last?.targetUid===target&&last.revision===revision&&same(last.role,previous)&&last.at===control.updatedAt,'invalid-fiscal-role-storage',503);
   ok(now>=control.updatedAt,'fiscal-role-conflict',409);
  }
  ok(body.expectedRevision===revision&&same(body.expectedRole,previous)&&rev(revision+1),'fiscal-role-conflict',409);
  if(same(previous,body.role))return {revision,role:previous,changed:false};
  const next=revision+1,eventPath=fiscalRolePaths.change(target,next);
  ok(await tx.get(eventPath)===null,'fiscal-role-conflict',409);
  const role={editor:body.role.editor,reviewer:body.role.reviewer};
  tx.set(rolePath,role);tx.set(controlPath,{revision:next,role,updatedAt:now});
  tx.set(eventPath,{targetUid:target,actorId:actor,revision:next,previous,role,at:now});
  return {revision:next,role,changed:true};
 });
}
