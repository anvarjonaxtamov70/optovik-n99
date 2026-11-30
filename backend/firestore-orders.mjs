// Server-side bounded Firestore transaction adapter. Not connected to live traffic.
// The runner supplies atomic get/set operations; never expose this module to Expo clients.
import { createOrder, transition, abandonOrder } from './staging-worker.mjs';
import {customerOrderView} from './firestore-order-view.mjs';
import {buildFiscalDetail} from './payme-fiscal.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const own=(v,k)=>rec(v)&&Object.hasOwn(v,k)?v[k]:undefined;
const map=()=>Object.create(null);
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
function key(v){
  if(typeof v!=='string'||!v.length||v.length>100||/[.#$\[\]/\x00-\x1f\x7f]/.test(v)||['__proto__','constructor','prototype'].includes(v)||/^__.*__$/.test(v))fail('invalid-key');
  return v;
}
function orderId(v){if(typeof v!=='string'||!/^[-_A-Za-z0-9]{20}$/.test(v))fail('invalid-request');return key(v);}
export const paths={
  order:id=>'n99Orders/'+orderId(id),
  customer:uid=>'n99Customers/'+encodeURIComponent(key(uid)),
  abandoned:uid=>'n99Abandoned/'+encodeURIComponent(key(uid)),
  admin:uid=>'n99Admins/'+encodeURIComponent(key(uid)),
  product:(cat,id)=>'n99Categories/'+encodeURIComponent(key(cat))+'/products/'+encodeURIComponent(key(id)),
  settings:'n99Settings/shop',
  banners:'n99Settings/banners',
  dataset:'n99Settings/dataset',
};
function emptyRoot(){return {orders:map(),orderIndex:map(),tovarlar:map(),customers:map(),admins:map(),abandonedOrders:map()};}
async function loadOrder(tx,root,uid,id,prefetched){
  const entry=prefetched===undefined?await tx.get(paths.order(id)):prefetched;
  if(entry===null)return;
  if(!rec(entry)||!rec(entry.index)||!rec(entry.order)||typeof entry.index.uid!=='string'||entry.order.raqam!==entry.index.raqam||entry.order.holat!==entry.index.holat)fail('invalid-data',503);
  root.orderIndex[id]=entry.index;
  if(entry.index.uid===uid){root.orders[uid]=map();root.orders[uid][id]=entry.order;}
}
async function loadProducts(tx,root,items){
  if(!rec(items))fail('invalid-cart');
  const list=[];
  for(const [cat,group] of Object.entries(items)){
    key(cat);if(!rec(group)||!Object.keys(group).length)fail('invalid-cart');
    for(const id of Object.keys(group)){
      key(id);if(list.length>=50)fail('invalid-cart');
      list.push([cat,id,paths.product(cat,id)]);
    }
  }
  const productPaths=list.map(([, ,path])=>path);
  const values=tx.getAll&&productPaths.length?await tx.getAll(productPaths):await Promise.all(productPaths.map(path=>tx.get(path)));
  list.forEach(([cat,id],i)=>{if(values[i]!==null){root.tovarlar[cat]??=map();root.tovarlar[cat][id]=values[i];}});
}
function putOrder(tx,root,uid,id,entry){tx.set(paths.order(id),{...entry,order:root.orders[uid][id],index:root.orderIndex[id]});}
async function loadMarkers(tx,root,uid){
  const marks=await tx.get(paths.abandoned(uid));
  if(marks!==null){if(!rec(marks)||Object.keys(marks).length>20)fail('invalid-data',503);root.abandonedOrders[uid]=marks;}
}
export async function executeFirestoreOrder(run,operation,actor,body,now,{paymeEnabled=false,fiscalRequired=false}={}){
  key(actor);if(!rec(body))fail('invalid-request');
  const id=orderId(body.id);
  if(!['create','change','abandon'].includes(operation))fail('invalid-request');
  const uid=operation==='change'?key(body.uid):actor;
  const initialPaths=operation==='change'?[paths.order(id),paths.admin(actor)]:[];
  return run(async (tx,initial)=>{
    const root=emptyRoot();
    if(operation==='change'&&!initial)initial=tx.getAll?await tx.getAll(initialPaths):await Promise.all(initialPaths.map(path=>tx.get(path)));
    await loadOrder(tx,root,uid,id,initial?.[0]);
    if(operation==='create'){
      await loadMarkers(tx,root,uid);
      if(!own(root.orderIndex,id)&&!own(root.abandonedOrders[uid],id)){
        const [customer,shop]=tx.getAll?await tx.getAll([paths.customer(uid),paths.settings]):await Promise.all([tx.get(paths.customer(uid)),tx.get(paths.settings)]);
        if(customer!==null)root.customers[uid]=customer;
        if(shop!==null)root.settings={shop};
        await loadProducts(tx,root,body.order?.items);
      }
      const wantsPayme=body.order?.tolov==='payme';
      const previous=own(root.orders[uid],id);
      if(previous&&((previous.tolov==='payme')!==wantsPayme))fail('id-conflict',409);
      if(wantsPayme&&!paymeEnabled)fail('payment-disabled',409);
      const result=createOrder(root,uid,wantsPayme?{...body,order:{...body.order,tolov:'naqd'}}:body,now);
      if(result.changed){
        if(wantsPayme){
          const order=root.orders[uid][id];
          if(!Number.isSafeInteger(order.jami*100)||order.jami<=0)fail('invalid-order',409);
          order.tolov='payme';order.paymentStatus='pending';
        }
        const fiscal=wantsPayme&&fiscalRequired?buildFiscalDetail(root.orders[uid][id],root.tovarlar):undefined;
        putOrder(tx,root,uid,id,fiscal?{paymeFiscalDetail:fiscal}:undefined);tx.set(paths.customer(uid),root.customers[uid]);
      }
      return result.value;
    }
    if(operation==='abandon'){
      await loadMarkers(tx,root,uid);
      const result=abandonOrder(root,uid,body,now);
      if(result.changed)tx.set(paths.abandoned(uid),root.abandonedOrders[uid]);
      return result.value;
    }
    if(initial[1]===true)root.admins[actor]=true;
    const order=own(root.orders[uid],id);
    const authorized=root.admins[actor]===true||(actor===uid&&body.next==='bekor'&&body.expected==='yangi');
    // Payme owns reserve/payment/cancellation; ordinary transitions can only fulfill a paid order.
    if(authorized&&order?.tolov==='payme'&&(order.paymentStatus!=='paid'||body.next==='bekor'||body.next==='tasdiqlandi'))fail('payment-transition-blocked',409);
    if(authorized&&order&&order.holat===body.expected&&order.holat!==body.next&&(body.next==='tasdiqlandi'||(body.next==='bekor'&&order.zaxira===true))){
      await loadProducts(tx,root,order.items);
      // An archived item cannot be newly reserved; cancellation of an existing reservation remains valid.
      if(body.next==='tasdiqlandi')for(const [cat,group] of Object.entries(order.items))for(const pid of Object.keys(group)){
        const product=own(root.tovarlar[cat],pid);
        if(product&&product.archived!==undefined&&product.archived!==false)fail('stock-unavailable',409);
      }
    }
    const result=transition(root,actor,body,now);
    if(result.changed){
      for(const [cat,group] of Object.entries(root.tovarlar))for(const [pid,p] of Object.entries(group))tx.set(paths.product(cat,pid),p);
      putOrder(tx,root,uid,id,initial[0]);
    }
    // Snapshot is returned only to an authorized caller, after the runner commits.
    return body.includeOrder===true?{...result.value,order:root.admins[actor]===true?root.orders[uid][id]:customerOrderView(root.orders[uid][id])}:result.value;
  },initialPaths);
}
