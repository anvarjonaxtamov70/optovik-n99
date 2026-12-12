// Firestore adapter. All order, inventory and merchant ledger writes use ONE transaction.
import {paths} from './firestore-orders.mjs';
import {PaymeError,validOrderId} from './payme-protocol.mjs';
import {sumToTiyin} from './payme-service.mjs';
import {validateFiscalDetail} from './payme-fiscal.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const int=(v,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const fail=(code=-32400)=>{throw new PaymeError(code);};
const txPath=id=>{
 if(typeof id!=='string'||!/^[-_A-Za-z0-9]{1,128}$/.test(id)||/^__.*__$/.test(id))fail();
 return 'n99PaymeTransactions/'+id;
};
function lines(o){
 if(!rec(o.items))fail();
 let rows=[],subtotal=0,count=0;
 for(const [cat,group] of Object.entries(o.items)){
  if(!rec(group)||!Object.keys(group).length)fail();
  for(const [pid,line] of Object.entries(group)){
   if(!rec(line)||!int(line.narxi,0,1000000000)||!int(line.soni,1,999)||rows.length>=50)fail();
   rows.push({path:paths.product(cat,pid),qty:line.soni});subtotal+=line.narxi*line.soni;count+=line.soni;
  }
 }
 if(!rows.length||!int(subtotal,0,1000000000000)||!int(o.yetkazishNarxi,0,10000000)||o.summa!==subtotal||o.soni!==count||o.jami!==subtotal+o.yetkazishNarxi)fail();
 return rows;
}
function verifyEntry(e){
 if(!rec(e)||!rec(e.order)||!rec(e.index)||typeof e.index.uid!=='string'||e.index.holat!==e.order.holat||e.index.raqam!==e.order.raqam||e.index.jami!==e.order.jami||!rec(e.order.tarix))fail();
 return e.order;
}
function stockChanges(rows,products,delta,now){
 return rows.map(({path,qty},i)=>{
  const p=products[i];
  if(!rec(p)||!int(p.qoldiq,0,1000000)||!int(p.revision??0,0,Number.MAX_SAFE_INTEGER-1))fail();
  const next=p.qoldiq+delta*qty;
  if((delta<0&&p.archived!==undefined&&p.archived!==false)||!int(next,0,1000000))fail(-31008);
  return [path,{...p,qoldiq:next,revision:(p.revision??0)+1,updatedAt:now}];
 });
}
function status(entry,paymentStatus,holat,now,reserved){
 const o=entry.order;
 return {...entry,order:{...o,paymentStatus,holat,zaxira:reserved,updatedAt:now,tarix:{...o.tarix,...(holat!==o.holat?{[holat]:now}:{})}},index:{...entry.index,holat}};
}
export function firestorePaymeAtomic(run,{statement=false,fiscalRequired=false}={}){
 if(typeof run!=='function')throw new TypeError('transaction runner required');
 return fn=>run(async tx=>{
  const entries=new Map(),products=new Map();
  async function entry(id){
   if(!validOrderId(id))fail(-31050);
   if(!entries.has(id))entries.set(id,await tx.get(paths.order(id)));
   return entries.get(id);
  }
  async function inventory(id,o){
   if(!products.has(id)){
    const rows=lines(o);
    const values=tx.getAll?await tx.getAll(rows.map(r=>r.path)):await Promise.all(rows.map(r=>tx.get(r.path)));
    products.set(id,{rows,values});
   }
   return products.get(id);
  }
  async function payable(id){
   const e=await entry(id);if(e===null)return null;
   const o=verifyEntry(e);if(o.tolov!=='payme'||o.holat!=='yangi'||o.paymentStatus!=='pending'||o.zaxira===true||e.paymeTransaction!==undefined)return null;
   return {e,o};
  }
  async function bound(id,tid,paid){
   const e=await entry(id);if(e===null)fail();
   const o=verifyEntry(e);
   if(o.tolov!=='payme'||e.paymeTransaction!==tid||o.zaxira!==true||o.paymentStatus!==(paid?'paid':'reserved'))fail();
   return {e,o};
  }
  return fn({
   getTransaction:id=>tx.get(txPath(id)),
   putTransaction:t=>tx.set(txPath(t.id),t),
   getInvoice:async id=>{
    if(tx.acceptNewPayments===false)return null;
    const p=await payable(id);
    if(!p){
     const e=await entry(id);
     if(e!==null){
      const o=verifyEntry(e);
      if(o.tolov==='payme'&&o.paymentStatus==='reserved'&&o.holat==='yangi'&&o.zaxira===true&&typeof e.paymeTransaction==='string'){
       return {amount:sumToTiyin(o.jami),payable:false,activeTransaction:true};
      }
     }
     return null;
    }
    const {rows,values}=await inventory(id,p.o);
    // Availability check only; reserve rechecks in the same transaction.
    const available=rows.every((r,i)=>rec(values[i])&&int(values[i].qoldiq,r.qty,1000000)&&(values[i].archived===undefined||values[i].archived===false));
    let detail;
    if(p.e.paymeFiscalDetail!==undefined||fiscalRequired){try{detail=validateFiscalDetail(p.o,p.e.paymeFiscalDetail);}catch{fail();}}
    return {amount:sumToTiyin(p.o.jami),payable:available,...(detail?{detail}:{})};
   },
   reserveOrder:async(id,tid,amount,now)=>{
    if(tx.acceptNewPayments===false)fail(-31050);
    const p=await payable(id);if(!p)fail(-31008);
    if(sumToTiyin(p.o.jami)!==amount)fail(-31001);
    const {rows,values}=await inventory(id,p.o);
    const changes=stockChanges(rows,values,-1,now);
    for(const [path,value] of changes)tx.set(path,value);
    tx.set(paths.order(id),{...status(p.e,'reserved','yangi',now,true),paymeTransaction:tid});
   },
   verifyReceiptOrder:async t=>{
    const e=await entry(t.order_id);if(e===null)fail();
    const o=verifyEntry(e);
    const paid=t.state===2,refunded=t.state===-2;
    if((!paid&&!refunded)||o.tolov!=='payme'||e.paymeTransaction!==t.id||sumToTiyin(o.jami)!==t.amount||o.paymentStatus!==(paid?'paid':'refunded')||o.zaxira!==paid||(paid?!['tasdiqlandi','tayyor','yolda','yetkazildi'].includes(o.holat):o.holat!=='bekor'))fail();
    if(fiscalRequired||e.paymeFiscalDetail!==undefined){try{validateFiscalDetail(o,e.paymeFiscalDetail);}catch{fail();}}
   },
   payOrder:async(id,tid,amount,now)=>{
    const {e,o}=await bound(id,tid,false);
    if(o.holat!=='yangi'||sumToTiyin(o.jami)!==amount)fail(-31008);
    tx.set(paths.order(id),status(e,'paid','tasdiqlandi',now,true));
   },
   cancelOrder:async(id,tid,{paid,now,amount})=>{
    const {e,o}=await bound(id,tid,paid);
    if(sumToTiyin(o.jami)!==amount)fail();
    // Conservative policy: refuse automated reversal after fulfillment starts.
    if(paid&&['tayyor','yolda','yetkazildi'].includes(o.holat))fail(-31007);
    if(o.holat!==(paid?'tasdiqlandi':'yangi'))fail(-31008);
    const {rows,values}=await inventory(id,o);
    const changes=stockChanges(rows,values,1,now);
    for(const [path,value] of changes)tx.set(path,value);
    tx.set(paths.order(id),status(e,paid?'refunded':'canceled','bekor',now,false));
   },
   listTransactions:async(from,to)=>{
    // Dedicated read-only statement budget; legacy write transactions stay bounded.
    // Never silently return a truncated reconciliation statement.
    const filter=(op,v)=>({fieldFilter:{field:{fieldPath:'providerTime'},op,value:{integerValue:String(v)}}});
    const rows=await tx.query({from:[{collectionId:'n99PaymeTransactions'}],where:{compositeFilter:{op:'AND',filters:[filter('GREATER_THAN_OR_EQUAL',from),filter('LESS_THAN_OR_EQUAL',to)]}},orderBy:[{field:{fieldPath:'providerTime'},direction:'ASCENDING'}],limit:statement?1001:55});
    if(!Array.isArray(rows)||rows.length>=(statement?1001:55))fail();
    return rows.map(r=>{if(r.path!==txPath(r.value?.id))fail();return r.value;});
   }
  });
 },[],statement?{readOnly:true,paymeStatement:true}:undefined);
}
