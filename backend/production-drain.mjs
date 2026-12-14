// Review candidate: tracks controlled business transactions; not global IAM proof.
import {verifyDrainEvidence,verifyDrainAbort} from './production-drain-evidence.mjs';
const key='n99-drain-v1';
const reconciliationKey=operationId=>'n99-reconciliation-v1:'+operationId;
const abortKey=windowId=>'n99-abort-release-v1:'+windowId;
const businessOperations=new Set(['admit','commit-start','commit-result','uncertain','settled']);
export const isDrainBusinessOperation=type=>businessOperations.has(type);
// Draft journal schema: a pending commit is persisted before network dispatch.
const activeRecord=r=>r&&typeof r==='object'&&!Array.isArray(r)&&['pending','committing','uncertain'].includes(r.phase)&&Number.isSafeInteger(r.attempt)&&r.attempt>=0&&r.attempt<=4&&(r.attempt===0?r.commitSha256===null:hash(r.commitSha256))&&(r.phase!=='committing'||r.attempt>0);
const id=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const need=v=>{if(!v)throw Error('drain-unavailable');};
const unavailable=()=>Object.assign(Error('maintenance-unavailable'),{status:503});
const base='https://firestore.googleapis.com/v1/projects/optovikn99/databases/(default)/documents:';
const methods=new Set(['beginTransaction','batchGet','runQuery','rollback','commit']);
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export const initialState=epoch=>({epoch,mode:'open',windowId:null,batchId:null,active:{},usedWindows:[]});
export function transition(state,op){
 need(state&&hash(state.epoch)&&['open','held'].includes(state.mode)&&state.active&&typeof state.active==='object'&&!Array.isArray(state.active)&&
 Array.isArray(state.usedWindows)&&state.usedWindows.length<=1024&&state.usedWindows.every(id)&&new Set(state.usedWindows).size===state.usedWindows.length&&Object.keys(state.active).length<=1024&&Object.entries(state.active).every(([k,v])=>id(k)&&activeRecord(v))&&
 (state.mode==='open'?state.windowId===null&&state.batchId===null:id(state.windowId)&&id(state.batchId)));
 const s=structuredClone(state);
 switch(op.type){
  case 'admit':
   need(id(op.id)&&s.mode==='open'&&!Object.hasOwn(s.active,op.id)&&Object.keys(s.active).length<1024);
   s.active[op.id]={phase:'pending',attempt:0,commitSha256:null};break;
  case 'hold':
   need(id(op.windowId)&&id(op.batchId)&&(s.mode==='open'||s.windowId===op.windowId&&s.batchId===op.batchId));
   if(s.mode==='open'){need(!s.usedWindows.includes(op.windowId)&&s.usedWindows.length<1024);s.usedWindows.push(op.windowId);}
   s.mode='held';s.windowId=op.windowId;s.batchId=op.batchId;break;
  case 'commit-start': {
   const r=s.active[op.id];
   need(id(op.id)&&r?.phase==='pending'&&r.attempt<4&&hash(op.commitSha256));
   s.active[op.id]={phase:'committing',attempt:r.attempt+1,commitSha256:op.commitSha256};break;
  }
  case 'commit-result': {
   const r=s.active[op.id];
   need(id(op.id)&&r?.phase==='committing'&&r.commitSha256===op.commitSha256&&['confirmed','aborted'].includes(op.result));
   r.phase='pending';break;
  }
  case 'uncertain':
   need(id(op.id)&&Object.hasOwn(s.active,op.id));s.active[op.id].phase='uncertain';break;
  case 'settled':
   need(id(op.id)&&s.active[op.id]?.phase==='pending');delete s.active[op.id];break;
  case 'release':
   need(s.mode==='held'&&s.windowId===op.windowId&&s.batchId===op.batchId&&Object.keys(s.active).length===0);
   s.mode='open';s.windowId=null;s.batchId=null;break;
  case 'inspect':
   need(s.mode==='held');break;
  case 'status':break;
  default:need(false);
 }
 return {state:s,status:{epoch:s.epoch,mode:s.mode,windowId:s.windowId,batchId:s.batchId,trackedInFlight:Object.keys(s.active).length,
 uncertain:Object.values(s.active).filter(x=>x.phase==='uncertain').length,committing:Object.values(s.active).filter(x=>x.phase==='committing').length,controlledDrain:s.mode==='held'&&Object.keys(s.active).length===0,...(op.type==='inspect'?{unresolved:Object.entries(s.active).map(([operationId,record])=>({operationId,...record}))}:{})}};
}
export async function apply(storage,op,epoch,{trust,clock=Date.now}={}){
 need(hash(epoch));
 return storage.transaction(async tx=>{
  const s=await tx.get(key);
  if(op.type==='provision'){
   need(s===undefined);const next=initialState(epoch);await tx.put(key,next);return transition(next,{type:'status'}).status;
  }
  need(s?.epoch===epoch);
  if(op.type==='abort-release'){
   need(trust?.abortEnabled==='enabled'&&op.record&&id(op.record.windowId));
   const current=transition(s,{type:'status'}).status;
   need(await tx.get(abortKey(op.record.windowId))===undefined);
   const result=await verifyDrainAbort({record:op.record,readerSignature:op.readerSignature,ownerSignature:op.ownerSignature,
    readerPublicKey:trust.readerPublicKey,ownerPublicKey:trust.ownerPublicKey,now:clock(),seal:op.seal,
    expected:{...current,reviewedCommit:trust.reviewedCommit}});
   need(result.status==='ABORT_SIGNATURES_VERIFIED'&&clock()<op.record.expiresAt&&clock()-op.seal.observedAt<=10000);
   const next=transition(s,{type:'release',windowId:op.record.windowId,batchId:op.record.batchId});
   await tx.put(abortKey(op.record.windowId),{record:op.record,seal:op.seal,readerSignature:op.readerSignature,ownerSignature:op.ownerSignature,
    readerPublicKey:trust.readerPublicKey,ownerPublicKey:trust.ownerPublicKey,releasedAt:clock()});
   await tx.put(key,next.state);
   return {...next.status,abortReleased:true,automaticRetryAllowed:false};
  }
  if(op.type==='audit'){
   need(id(op.id)&&['reconciliation','abort'].includes(op.kind));
   const audit=await tx.get(op.kind==='abort'?abortKey(op.id):reconciliationKey(op.id));
   need(audit!==undefined);return {...transition(s,{type:'status'}).status,audit};
  }
  if(op.type==='reconcile'){
   // No generic transition can clear an uncertain operation. Check pinned
   // identities and the exact current held journal inside this transaction.
   need(trust?.enabled==='enabled'&&op.record&&id(op.record.operationId));
   const operationId=op.record.operationId;
   transition(s,{type:'status'});
   const current=s.active[operationId];
   need(current?.phase==='uncertain'&&current.attempt>=1);
   need(await tx.get(reconciliationKey(operationId))===undefined);
   const verified=await verifyDrainEvidence({record:op.record,readerSignature:op.readerSignature,ownerSignature:op.ownerSignature,
    readerPublicKey:trust.readerPublicKey,ownerPublicKey:trust.ownerPublicKey,now:clock(),
    expected:{mode:s.mode,reviewedCommit:trust.reviewedCommit,epoch:s.epoch,batchId:s.batchId,windowId:s.windowId,operation:{operationId,...current}}});
   need(verified.status==='SIGNATURES_VERIFIED'&&clock()<op.record.expiresAt);
   const next=structuredClone(s);
   delete next.active[operationId];
   // Separate immutable-by-this-API audit document, persisted atomically with removal.
   await tx.put(reconciliationKey(operationId),{record:op.record,readerSignature:op.readerSignature,ownerSignature:op.ownerSignature,
    readerPublicKey:trust.readerPublicKey,ownerPublicKey:trust.ownerPublicKey,settledAt:clock()});
   await tx.put(key,next);
   return {...transition(next,{type:'status'}).status,reconciledOperationId:operationId,releasePermitted:false};
  }
  if(op.type==='admit')need(id(op.id)&&await tx.get(reconciliationKey(op.id))===undefined);
  const next=transition(s,op);
  if(!['status','inspect'].includes(op.type))await tx.put(key,next.state);
  return next.status;
 });
}
export class N99DrainJournal{
 constructor(state,env){this.storage=state.storage;this.env=env;}
 async fetch(request){
  try{
   need(request.method==='POST'&&new URL(request.url).href==='https://n99-drain.internal/operation');
   const raw=await request.text();need(raw.length<=4096);
   const op=JSON.parse(raw),epoch=this.env.N99_DRAIN_EPOCH;
   need(['reconcile','abort-release'].includes(op.type)||raw.length<=1024);
   // Even a direct business namespace binding must not invoke admin actions.
   if(!isDrainBusinessOperation(op.type))need(sameSecret(request.headers.get('N99-Drain-Internal-Admin'),this.env.N99_DRAIN_INTERNAL_ADMIN_TOKEN));
   need(hash(epoch)&&request.headers.get('N99-Drain-Epoch')===epoch&&(op.type==='provision'?this.env.N99_DRAIN_BOOTSTRAP==='enabled':this.env.N99_DRAIN_BOOTSTRAP==='disabled'));
   // The journal host owns the anchor binding. Business clients cannot skip this check.
   const provision=op.type==='provision';
   if(provision)need(await this.storage.transaction(tx=>tx.get(key))===undefined);
   const ns=this.env.N99_DRAIN_ANCHOR,anchor=ns.get(ns.idFromName('optovikn99-drain-anchor-v1'));
   const a=await anchor.fetch('https://n99-anchor.internal/operation',{method:'POST',headers:{'N99-Drain-Epoch':epoch,...(provision?{'N99-Drain-Internal-Admin':this.env.N99_DRAIN_INTERNAL_ADMIN_TOKEN}:{})},body:provision?'consume':'status'});
   need(a.status===200);
   const anchored=await a.json();need(anchored.epoch===epoch&&anchored.consumed===true);
   // Anchor consume is intentionally not replayable even if the subsequent write fails.
   return reply(await apply(this.storage,op,epoch,{trust:{enabled:this.env.N99_DRAIN_RECONCILIATION_ENABLED,abortEnabled:this.env.N99_DRAIN_ABORT_RELEASE_ENABLED,reviewedCommit:this.env.N99_DRAIN_REVIEWED_COMMIT,readerPublicKey:this.env.N99_DRAIN_READER_PUBLIC_KEY,ownerPublicKey:this.env.N99_DRAIN_OWNER_PUBLIC_KEY}}));
  }catch{return reply({error:'drain-unavailable'},409);}
 }
}
// Separate durable namespace: a lost business journal cannot reuse an old provisioning permit.
const anchorKey='n99-drain-anchor-v1';
export async function applyDrainAnchor(storage,op,epoch){
 need(hash(epoch)&&['consume','status'].includes(op));
 return storage.transaction(async tx=>{
  const existing=await tx.get(anchorKey);
  if(op==='consume'){need(existing===undefined);await tx.put(anchorKey,epoch);}
  else need(existing===epoch);
  return {epoch,consumed:true};
 });
}
export class N99DrainAnchor{
 constructor(state,env){this.storage=state.storage;this.env=env;}
 async fetch(request){
  try{
   need(request.method==='POST'&&new URL(request.url).href==='https://n99-anchor.internal/operation');
   const op=await request.text();need((op==='consume'||op==='status')&&request.headers.get('N99-Drain-Epoch')===this.env.N99_DRAIN_EPOCH);
   need(op==='consume'?this.env.N99_DRAIN_BOOTSTRAP==='enabled':this.env.N99_DRAIN_BOOTSTRAP==='disabled');
   if(op==='consume')need(sameSecret(request.headers.get('N99-Drain-Internal-Admin'),this.env.N99_DRAIN_INTERNAL_ADMIN_TOKEN));
   return reply(await applyDrainAnchor(this.storage,op,this.env.N99_DRAIN_EPOCH));
  }catch{return reply({error:'drain-anchor-unavailable'},409);}
 }
}
export function drainClient(env){
 return async op=>{
  try{
   const epoch=env.N99_DRAIN_EPOCH,provision=op.type==='provision';
   need(hash(epoch)&&(provision?env.N99_DRAIN_BOOTSTRAP==='enabled':env.N99_DRAIN_BOOTSTRAP==='disabled'));
   const adminHeaders=!isDrainBusinessOperation(op.type)&&hash(env.N99_DRAIN_INTERNAL_ADMIN_TOKEN)?{'N99-Drain-Internal-Admin':env.N99_DRAIN_INTERNAL_ADMIN_TOKEN}:{};
   const ns=env.N99_DRAIN_JOURNAL,stub=ns.get(ns.idFromName('optovikn99-business-drain-v1'));
   const r=await stub.fetch('https://n99-drain.internal/operation',{method:'POST',headers:{'Content-Type':'application/json','N99-Drain-Epoch':epoch,...adminHeaders},body:JSON.stringify(op)});
   need(r.status===200);const data=await r.json();
   need(data&&data.epoch===epoch&&['open','held'].includes(data.mode)&&Number.isSafeInteger(data.trackedInFlight)&&data.trackedInFlight>=0);
   return data;
  }catch{throw unavailable();}
 };
}
// The receipt is create-only and appended to the same Firestore commit, never a separate write.
export function drainReceiptPath(epoch,operationId,attempt){
 need(hash(epoch)&&id(operationId)&&Number.isSafeInteger(attempt)&&attempt>=1&&attempt<=4);
 return 'n99DrainReceipts/'+epoch+'_'+operationId+'_'+attempt;
}
export function drainReceipt(epoch,operationId,attempt,commitSha256){
 need(hash(commitSha256));
 drainReceiptPath(epoch,operationId,attempt);
 return {format:'n99-drain-commit-receipt-v1',epoch,operationId,attempt,commitSha256};
}
export function appendDrainReceipt(body,receipt){
 const p=JSON.parse(body),prefix='projects/optovikn99/databases/(default)/documents/';
 // This transport only supports the existing runner's update-only transaction envelope.
 need(p&&typeof p.transaction==='string'&&p.transaction.length>0&&Array.isArray(p.writes)&&p.writes.length>=1&&p.writes.length<=52&&Object.keys(p).length===2);
 need(p.writes.every(w=>w&&typeof w.update?.name==='string'&&w.update.name.startsWith(prefix)&&!w.update.name.startsWith(prefix+'n99DrainReceipts/')&&Object.keys(w).length===1));
 const path=drainReceiptPath(receipt.epoch,receipt.operationId,receipt.attempt);
 p.writes.push({update:{name:prefix+path,fields:{payload:{stringValue:JSON.stringify(receipt)}}},currentDocument:{exists:false}});
 return JSON.stringify(p);
}
export function trackedRunner(build,{gate,fetcher}){
 return async (...args)=>{
  const id=crypto.randomUUID().replace(/-/g,'');
  const admitted=await gate({type:'admit',id});
  need(hash(admitted?.epoch));
  let unknown=false,attempt=0;
  const guarded=async(url,options)=>{
   need(typeof url==='string'&&url.startsWith(base)&&methods.has(url.slice(base.length))&&options?.method==='POST');
   if(url!==base+'commit')return fetcher(url,options);
   if(unknown)throw unavailable();
   need(typeof options.body==='string'&&options.body.length>0);
   const bytes=new TextEncoder().encode(options.body);
   const commitSha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
   const receipt=drainReceipt(admitted.epoch,id,attempt+1,commitSha256);
   const body=appendDrainReceipt(options.body,receipt);
   unknown=true;
   await gate({type:'commit-start',id,commitSha256});attempt++;
   const r=await fetcher(url,{...options,body});
   let result=r.status===200?'confirmed':null;
   if(r.status===409){
    const detail=await r.clone().json().catch(()=>null);
    if(detail?.error?.status==='ABORTED')result='aborted';
   }
   if(result){
    try{await gate({type:'commit-result',id,commitSha256,result});unknown=false;}
    catch{console.warn('n99-drain-commit-result-unconfirmed');}
   }
   return r;
  };
  try{return await build(guarded)(...args);}
  finally{
   // Preserve the real business result; a missing settlement blocks drain.
   try{await gate({type:unknown?'uncertain':'settled',id});}
   catch{console.warn('n99-drain-settlement-unconfirmed');}
  }
 };
}
function sameSecret(a,b){
 if(!hash(a)||!hash(b))return false;
 let diff=0;for(let i=0;i<64;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;
}
export const drainPrefix='/internal/n99-drain/';
export async function drainControl(request,env,{fetcher=fetch,clock=Date.now}={}){
 try{
  const u=new URL(request.url),action=u.pathname.slice(drainPrefix.length);
  if(u.origin!=='https://internal.test'||u.search||!u.pathname.startsWith(drainPrefix))return reply({},404);
  const auth=request.headers.get('Authorization');
  if(!auth?.startsWith('Bearer ')||!sameSecret(auth.slice(7),env.N99_DRAIN_ADMIN_TOKEN))return reply({},403);
  const gate=drainClient(env);
  if(action==='status'&&request.method==='GET')return reply(await gate({type:'status'}));
  if(action==='inspect'&&request.method==='GET')return reply(await gate({type:'inspect'}));
  if(request.method!=='POST')return reply({},405);
  const raw=await request.text();need(raw.length<=(['reconcile','abort-release'].includes(action)?4096:1024));const p=JSON.parse(raw);
  if(action==='audit'&&id(p?.id)&&['reconciliation','abort'].includes(p.kind))return reply(await gate({type:'audit',id:p.id,kind:p.kind}));
  if(action==='abort-release'&&p&&Object.keys(p).length===3&&p.record&&typeof p.readerSignature==='string'&&typeof p.ownerSignature==='string'){
   need(env.N99_DRAIN_ABORT_RELEASE_ENABLED==='enabled'&&id(p.record.batchId)&&id(p.record.windowId));
   const current=await gate({type:'status'});
   need(current.controlledDrain&&current.epoch===p.record.epoch&&current.windowId===p.record.windowId&&current.batchId===p.record.batchId);
   const origin=env.N99_DRAIN_CONTROL_ORIGIN,o=new URL(origin);
   need(o.protocol==='https:'&&o.origin===origin&&!o.username&&!o.password);
   const token=request.headers.get('N99-Fiscal-Control-Token');need(hash(token));
   const r=await fetcher(origin+'/abortready/'+p.record.batchId+p.record.windowId,{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(5000)});
   need(r.status===200);
   const seal=await r.json();
   return reply(await gate({type:'abort-release',record:p.record,readerSignature:p.readerSignature,ownerSignature:p.ownerSignature,seal}));
  }
  if(action==='reconcile'&&p&&Object.keys(p).length===3&&p.record&&typeof p.readerSignature==='string'&&typeof p.ownerSignature==='string'){
   return reply(await gate({type:'reconcile',record:p.record,readerSignature:p.readerSignature,ownerSignature:p.ownerSignature}));
  }
  if(action==='provision'&&p.confirm==='INITIAL_PROVISION_ONLY')return reply(await gate({type:'provision'}));
  if(action==='hold'&&id(p.windowId)&&id(p.batchId))return reply(await gate({type:'hold',windowId:p.windowId,batchId:p.batchId}));
  if(action==='release'&&hash(p.intentSha256)&&id(p.windowId)&&id(p.batchId)){
   const current=await gate({type:'status'});
   need(current.controlledDrain&&current.windowId===p.windowId&&current.batchId===p.batchId);
   const origin=env.N99_DRAIN_CONTROL_ORIGIN, o=new URL(origin);
   need(o.protocol==='https:'&&o.origin===origin&&!o.username&&!o.password);
   const token=request.headers.get('N99-Fiscal-Control-Token');need(hash(token));
   const r=await fetcher(origin+'/status/'+p.intentSha256,{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(5000)});
   need(r.status===200);const j=await r.json();
   need(j.intentSha256===p.intentSha256&&j.windowId===p.windowId&&j.batchId===p.batchId&&j.maintenance==='RELEASE_PERMITTED'&&j.readback==='COMMIT_VERIFIED'&&j.cleanupVerified===true&&j.revoked===true&&j.executionDisabled===true&&j.mint==='ISSUED'&&Number.isSafeInteger(j.writerExpiresAt)&&j.writerExpiresAt<=clock());
   return reply(await gate({type:'release',windowId:p.windowId,batchId:p.batchId}));
  }
  return reply({},400);
 }catch{return reply({error:'drain-unavailable'},503);}
}
