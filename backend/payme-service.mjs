// Merchant transaction lifecycle. Requires one durable atomic store shared with inventory.
// Store contract: atomic(fn) commits only on success; tx reads and mutations MUST be in
// the same transaction. reserve/pay/cancel perform real order & inventory mutations,
// not a second financial authority. Staging adapter shares order and stock writes.
import {PaymeError,validOrderId} from './payme-protocol.mjs';
import {mergeFiscalReceipt,validateStoredReceipts} from './payme-receipts.mjs';
export const PAYME_TIMEOUT_MS=43200000;
const fail=(code,data)=>{throw new PaymeError(code,data);};
const integer=v=>Number.isSafeInteger(v)&&v>=0;
export function sumToTiyin(sum){
 if(!integer(sum)||sum===0||!Number.isSafeInteger(sum*100))fail(-31001);
 return sum*100;
}
const view=t=>({create_time:t.create_time,perform_time:t.perform_time,cancel_time:t.cancel_time,transaction:t.transaction,state:t.state,reason:t.reason});
const created=t=>({create_time:t.create_time,transaction:t.transaction,state:t.state});
const performed=t=>({transaction:t.transaction,perform_time:t.perform_time,state:t.state});
const canceled=t=>({transaction:t.transaction,cancel_time:t.cancel_time,state:t.state});
const statement=t=>({id:t.id,time:t.time,amount:t.amount,account:{order_id:t.order_id},...view(t)});
function assertRecord(t,id){
 if(!t||t.id!==id||!validOrderId(t.order_id)||!integer(t.amount)||t.amount===0||!integer(t.time)||!integer(t.create_time)||!integer(t.perform_time)||!integer(t.cancel_time)||typeof t.transaction!=='string'||!t.transaction||![1,2,-1,-2].includes(t.state))fail(-32400);
 if((t.state===1&&(t.perform_time!==0||t.cancel_time!==0||t.reason!==null))||(t.state===2&&(t.perform_time<t.create_time||t.cancel_time!==0||t.reason!==null))||(t.state===-1&&(t.perform_time!==0||t.cancel_time<t.create_time||!integer(t.reason)))||(t.state===-2&&(t.perform_time<t.create_time||t.cancel_time<t.perform_time||!integer(t.reason))))fail(-32400);
 try{validateStoredReceipts(t);}catch{fail(-32400);}
 return t;
}
function checkInvoice(o,p){
 if(!o||o.payable!==true)fail(-31050,'order_id');
 if(!integer(o.amount)||o.amount===0)fail(-32400);
 if(o.amount!==p.amount)fail(-31001);
}
function same(t,p){return t.order_id===p.account.order_id&&t.amount===p.amount&&t.time===p.time;}
async function expire(tx,t,now){
 if(t.state!==1||now-t.time<PAYME_TIMEOUT_MS)return t;
 if(now<t.create_time)fail(-32400);
 await tx.cancelOrder(t.order_id,t.id,{paid:false,reason:4,now,amount:t.amount});
 const next={...t,state:-1,cancel_time:now,reason:4};
 await tx.putTransaction(next);return next;
}
// Internal maintenance only; never exposed as a Merchant RPC method.
export async function expirePaymeTransaction(atomic,id,now){
 if(typeof atomic!=='function'||typeof id!=='string'||!integer(now)||now===0)fail(-32400);
 return atomic(async tx=>{
  const raw=await tx.getTransaction(id);
  if(raw===null)fail(-31003);
  const t=assertRecord(raw,id);
  if(t.state!==1||now-t.time<PAYME_TIMEOUT_MS)return false;
  await expire(tx,t,now);return true;
 });
}
export function createPaymeService({atomic,clock=Date.now}){
 if(typeof atomic!=='function')throw new TypeError('atomic store required');
 return async(method,p)=>{
  const now=clock();if(!integer(now)||now===0)fail(-32400);
  const outcome=await atomic(async tx=>{
   if(method==='GetStatement'){
    const records=await tx.listTransactions(p.from,p.to);
    if(!Array.isArray(records))fail(-32400);
    const ids=new Set();
    for(const t of records){
     assertRecord(t,t?.id);
     if(t.time<p.from||t.time>p.to||ids.has(t.id))fail(-32400);
     ids.add(t.id);
    }
    return {result:{transactions:[...records].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id)).map(statement)}};
   }
   if(method==='CheckPerformTransaction'){
    const o=await tx.getInvoice(p.account.order_id);
    checkInvoice(o,p);
    return {result:{allow:true,...(o.detail?{detail:o.detail}:{})}};
   }
   const previous=await tx.getTransaction(p.id);
   const existing=previous===null?null:assertRecord(previous,p.id);
   if(method==='CreateTransaction'){
    if(existing){
     if(!same(existing,p))fail(-31008);
     const current=await expire(tx,existing,now);
     // Commit timeout cancellation before returning the RPC error.
     if(current.state!==1)return {error:-31008};
     return {result:created(current)};
    }
    if(p.time>now||now-p.time>=PAYME_TIMEOUT_MS)fail(-31008);
    const o=await tx.getInvoice(p.account.order_id);
    // Live Sandbox expects an account error for a distinct transaction on a reserved invoice.
    // Keep -31008 for invalid states of the original transaction, not for a new account attempt.
    if(o?.activeTransaction===true)fail(-31050,'order_id');
    checkInvoice(o,p);
    // The adapter MUST assert one payable transaction per order and reserve stock atomically.
    await tx.reserveOrder(p.account.order_id,p.id,p.amount,now);
    const t={id:p.id,time:p.time,amount:p.amount,order_id:p.account.order_id,transaction:p.id,create_time:now,perform_time:0,cancel_time:0,state:1,reason:null};
    await tx.putTransaction(t);
    return {result:created(t)};
   }
   if(method==='SetFiscalData'){
    if(!existing)fail(-32001);
    let updated;try{updated=mergeFiscalReceipt(existing,p.type,p.fiscal_data);}catch{fail(-32602);}
    await tx.verifyReceiptOrder(existing);
    if(updated!==existing)await tx.putTransaction(updated);
    return {result:{success:true}};
   }
   if(!existing)fail(-31003);
   if(method==='CheckTransaction')return {result:view(await expire(tx,existing,now))};
   if(method==='PerformTransaction'){
    if(existing.state===2)return {result:performed(existing)};
    if(existing.state!==1)fail(-31008);
    const t=await expire(tx,existing,now);
    if(t.state!==1)return {error:-31008};
    if(now<t.create_time)fail(-32400);
    await tx.payOrder(t.order_id,t.id,t.amount,now);
    const next={...t,state:2,perform_time:now};
    await tx.putTransaction(next);return {result:performed(next)};
   }
   if(method==='CancelTransaction'){
    if(existing.state===-1||existing.state===-2)return {result:canceled(existing)};
    if(existing.state!==1&&existing.state!==2)fail(-32400);
    // Adapter refuses fulfilled orders with -31007 and releases reservation exactly once.
    if(now<Math.max(existing.create_time,existing.perform_time))fail(-32400);
    await tx.cancelOrder(existing.order_id,existing.id,{paid:existing.state===2,reason:p.reason,now,amount:existing.amount});
    const next={...existing,state:existing.state===2?-2:-1,cancel_time:now,reason:p.reason};
    await tx.putTransaction(next);return {result:canceled(next)};
   }
   fail(-32601,method);
  });
  if(outcome?.error)fail(outcome.error);
  if(!outcome?.result)fail(-32400);
  return outcome.result;
 };
}
