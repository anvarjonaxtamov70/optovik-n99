// Server-only synthetic staging/emulator persistence. Never pass a client UID
// or runner selected by request input. No production allowlist or routes added.
import {paths} from './firestore-orders.mjs';
import {createFiscalTemplate,transitionFiscalTemplate,validateFiscalTemplate,planApprovedFiscalAssignments} from './fiscal-template-lifecycle.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const ok=(value,message,status)=>{if(!value)fail(message,status);};
const id=v=>{ok(typeof v==='string'&&/^[-_A-Za-z0-9]{1,80}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v)&&!/^__.*__$/.test(v),'invalid-fiscal-id');return v;};
const rev=v=>Number.isSafeInteger(v)&&v>=1&&v<Number.MAX_SAFE_INTEGER;
const time=v=>Number.isSafeInteger(v)&&v>=0;
export const fiscalStoragePaths={
 template:v=>'n99FiscalTemplates/'+id(v),
 history:(v,r)=>{ok(rev(r),'invalid-fiscal-revision');return 'n99FiscalHistory/'+id(v)+'.'+r;},
 batch:v=>'n99FiscalAssignments/'+id(v),
 role:uid=>'n99FiscalRoles/'+paths.admin(uid).split('/')[1]
};
function roleValid(role){return exact(role,['editor','reviewer'])&&typeof role.editor==='boolean'&&typeof role.reviewer==='boolean';}
async function guard(tx,actor,permission){
 // Recheck synthetic dataset and roles in the same transaction as all writes.
 const marker=await tx.get(paths.dataset);
 ok(marker?.kind==='synthetic-only'&&marker.version===1,'dataset-unavailable',503);
 ok(await tx.get(paths.admin(actor))===true,'forbidden',403);
 const role=await tx.get(fiscalStoragePaths.role(actor));
 ok(roleValid(role)&&(permission?role[permission]===true:role.editor||role.reviewer),'forbidden',403);
 return role;
}
export async function readFiscalRole(run,actor){
 return run(tx=>guard(tx,actor),{readOnly:true});
}
function stored(raw,templateId){
 try{
  ok(exact(raw,['template','updatedAt','updatedBy'])&&time(raw.updatedAt)&&typeof raw.updatedBy==='string'&&raw.updatedBy.length>0,'invalid-fiscal-storage',503);
  const template=validateFiscalTemplate(raw.template);
  ok(template.id===templateId,'invalid-fiscal-storage',503);
  return {...raw,template};
 }catch{fail('invalid-fiscal-storage',503);}
}
function validatedHistory(raw,current){
 ok(exact(raw,['template','at','actorId','action'])&&['create','revise','approve','retire'].includes(raw.action),'invalid-fiscal-history',503);
 const saved=stored({template:raw.template,updatedAt:raw.at,updatedBy:raw.actorId},current.template.id);
 ok(JSON.stringify(saved.template)===JSON.stringify(current.template)&&saved.updatedAt===current.updatedAt&&saved.updatedBy===current.updatedBy,'invalid-fiscal-history',503);
}
export async function readFiscalTemplate(run,actor,templateId){
 const path=fiscalStoragePaths.template(templateId);
 return run(async tx=>{
  await guard(tx,actor);
  const raw=await tx.get(path);
  if(raw===null)return null;
  const current=stored(raw,templateId);
  validatedHistory(await tx.get(fiscalStoragePaths.history(templateId,current.template.revision)),current);
  return current;
 },{readOnly:true});
}
export async function mutateFiscalTemplate(run,actor,b,now){
 ok(rec(b)&&time(now)&&['create','revise','approve','retire'].includes(b.action),'invalid-fiscal-request');
 const create=b.action==='create';
 const shape=create?['action','id','expectedRevision','data']:b.action==='revise'?['action','id','expectedRevision','data']:b.action==='approve'?['action','id','expectedRevision','approvalRef']:['action','id','expectedRevision'];
 ok(exact(b,shape)&&(create?b.expectedRevision===null:rev(b.expectedRevision)),'invalid-fiscal-request');
 const path=fiscalStoragePaths.template(b.id);
 const permission=b.action==='approve'?'reviewer':'editor';
 return run(async tx=>{
  await guard(tx,actor,permission);
  const raw=await tx.get(path);
  ok(create?raw===null:raw!==null,'fiscal-template-conflict',409);
  let next;
  if(create){
   ok(exact(b.data,['label','sourceRef','fiscal']),'invalid-fiscal-request');
   next=createFiscalTemplate({id:b.id,...b.data},actor);
  }else{
   const current=stored(raw,b.id);
   ok(current.template.revision===b.expectedRevision,'fiscal-template-conflict',409);
   ok(now>=current.updatedAt,'fiscal-clock-conflict',409);
   validatedHistory(await tx.get(fiscalStoragePaths.history(b.id,current.template.revision)),current);
   const {id:ignored,...command}=b;
   next=transitionFiscalTemplate(current.template,command,actor);
  }
  const historyPath=fiscalStoragePaths.history(b.id,next.revision);
  ok(await tx.get(historyPath)===null,'fiscal-history-conflict',409);
  const value={template:next,updatedAt:now,updatedBy:actor};
  tx.set(path,value);
  tx.set(historyPath,{template:next,at:now,actorId:actor,action:b.action});
  return value;
 });
}

export async function listFiscalTemplates(run,actor,{limit=20,cursor=null}={}){
 ok(Number.isInteger(limit)&&limit>=1&&limit<=20,'invalid-limit');
 if(cursor!==null)id(cursor);
 return run(async tx=>{
  await guard(tx,actor);
  const query={from:[{collectionId:'n99FiscalTemplates'}],orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:limit+1};
  if(cursor!==null)query.startAt={values:[{referenceValue:tx.reference(fiscalStoragePaths.template(cursor))}],before:false};
  const rows=await tx.query(query);
  ok(Array.isArray(rows)&&rows.length<=limit+1,'invalid-fiscal-storage',503);
  const items=[];
  for(const row of rows.slice(0,limit)){
   const templateId=row.path.split('/')[1];
   ok(row.path===fiscalStoragePaths.template(templateId),'invalid-fiscal-storage',503);
   const current=stored(row.value,templateId);
   validatedHistory(await tx.get(fiscalStoragePaths.history(templateId,current.template.revision)),current);
   items.push(current);
  }
  return {items,next:rows.length>limit?items.at(-1).template.id:null};
 },{readOnly:true});
}
export async function readFiscalTemplateHistory(run,actor,templateId,revision){
 const path=fiscalStoragePaths.template(templateId),historyPath=fiscalStoragePaths.history(templateId,revision);
 return run(async tx=>{
  await guard(tx,actor);
  const raw=await tx.get(path);
  if(raw===null)return null;
  const current=stored(raw,templateId);
  const latest=await tx.get(fiscalStoragePaths.history(templateId,current.template.revision));
  validatedHistory(latest,current);
  if(revision>current.template.revision)return null;
  if(revision===current.template.revision)return latest;
  const event=await tx.get(historyPath);
  ok(exact(event,['template','at','actorId','action'])&&['create','revise','approve','retire'].includes(event.action),'invalid-fiscal-history',503);
  const saved=stored({template:event.template,updatedAt:event.at,updatedBy:event.actorId},templateId);
  ok(saved.template.revision===revision&&saved.updatedAt<=current.updatedAt,'invalid-fiscal-history',503);
  return {...event,template:saved.template};
 },{readOnly:true});
}

 // One template and at most 20 explicit products per transaction. No catalog
 // scan or category-wide inference. All reads happen before any writes.
export const FISCAL_BATCH_LIMIT=20;
function assignmentRequest(b,apply){
 ok(exact(b,apply?['batchId','templateId','expectedTemplateRevision','products']:['templateId','expectedTemplateRevision','products']),'invalid-fiscal-request');
 id(b.templateId);if(apply)id(b.batchId);
 ok(rev(b.expectedTemplateRevision)&&Array.isArray(b.products)&&b.products.length>=1&&b.products.length<=FISCAL_BATCH_LIMIT,'invalid-fiscal-request');
 const seen=new Set();
 const products=b.products.map(p=>{
  ok(exact(p,['cat','id','expectedName','expectedRevision'])&&typeof p.expectedName==='string'&&p.expectedName.trim()===p.expectedName&&p.expectedName.length>=1&&p.expectedName.length<=160&&Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=0&&p.expectedRevision<Number.MAX_SAFE_INTEGER,'invalid-fiscal-request');
  const path=paths.product(p.cat,p.id);
  ok(!seen.has(path),'invalid-fiscal-request');seen.add(path);
  return {cat:p.cat,id:p.id,expectedName:p.expectedName,expectedRevision:p.expectedRevision};
 });
 return {templateId:b.templateId,expectedTemplateRevision:b.expectedTemplateRevision,products};
}
export async function assignFiscalTemplate(run,actor,b,now,{apply=false}={}){
 ok(typeof apply==='boolean'&&time(now),'invalid-fiscal-request');
 const request=assignmentRequest(b,apply);
 return run(async tx=>{
  await guard(tx,actor,'editor');
  const batchPath=apply?fiscalStoragePaths.batch(b.batchId):null;
  if(apply){
   const saved=await tx.get(batchPath);
   if(saved!==null){
    ok(exact(saved,['actorId','request','at','result'])&&saved.actorId===actor&&JSON.stringify(saved.request)===JSON.stringify(request),'fiscal-batch-conflict',409);
    ok(time(saved.at)&&exact(saved.result,['safe','summary','applied'])&&saved.result.safe===true&&Array.isArray(saved.result.applied)&&saved.result.applied.length<=FISCAL_BATCH_LIMIT,'invalid-fiscal-storage',503);
    return {...saved.result,replayed:true};
   }
  }
  const raw=await tx.get(fiscalStoragePaths.template(request.templateId));
  ok(raw!==null,'fiscal-template-conflict',409);
  const current=stored(raw,request.templateId),t=current.template;
  validatedHistory(await tx.get(fiscalStoragePaths.history(t.id,t.revision)),current);
  ok(t.state==='approved'&&t.revision===request.expectedTemplateRevision,'fiscal-template-conflict',409);
  const productPaths=request.products.map(p=>paths.product(p.cat,p.id));
  const values=tx.getAll?await tx.getAll(productPaths):await Promise.all(productPaths.map(p=>tx.get(p)));
  const root={tovarlar:Object.create(null)},byPath=new Map();
  request.products.forEach((p,i)=>{
   const value=values[i];byPath.set(productPaths[i],value);
   if(value!==null){
    root.tovarlar[p.cat]??=Object.create(null);
    root.tovarlar[p.cat][p.id]=value;
   }
  });
  let plan;
  try{plan=planApprovedFiscalAssignments(root,[t],request.products.map(p=>({...p,templateId:t.id,expectedTemplateRevision:t.revision})));}
  catch{fail('invalid-fiscal-request');}
  // Preserve all existing business fields, including pricing and inventory.
  // Invalid base product data cannot be committed via this route.
  const invalidBase=plan.patches.some(p=>{
   const v=byPath.get(paths.product(p.cat,p.id));
   return !Number.isSafeInteger(v.narxi)||v.narxi<0||v.narxi>1000000000||!Number.isSafeInteger(v.qoldiq)||v.qoldiq<0||v.qoldiq>1000000||(v.updatedAt!==undefined&&(!time(v.updatedAt)||v.updatedAt>now));
  });
  if(invalidBase)fail('invalid-fiscal-product',409);
  if(!apply)return {safe:plan.safe,summary:plan.summary,templateRevision:t.revision};
  ok(plan.safe,'fiscal-assignment-conflict',409);
  const applied=plan.patches.map(p=>({cat:p.cat,id:p.id,revision:p.expectedRevision+1}));
  const result={safe:true,summary:plan.summary,applied};
  for(const p of plan.patches){
   const path=paths.product(p.cat,p.id);
   tx.set(path,{...byPath.get(path),fiscal:p.patch.fiscal,revision:p.expectedRevision+1,updatedAt:now});
  }
  tx.set(batchPath,{actorId:actor,request,at:now,result});
  return {...result,replayed:false};
 },{readOnly:!apply});
}
