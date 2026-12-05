// Offline candidate snapshot format. No network or remote restore.
import {verifyRestore} from './restore-integrity.mjs';
import {paths} from '../backend/firestore-orders.mjs';
import {documentFields} from '../backend/firestore-rest.mjs';
import {validateFiscalDetail,validateProductFiscal} from '../backend/payme-fiscal.mjs';
import {validateStoredReceipts} from '../backend/payme-receipts.mjs';
import {STUDIO_QUOTA} from '../backend/product-studio-quota.mjs';
import {publicSettings} from '../backend/firestore-aux.mjs';
import {publicBannerSnapshot} from '../backend/firestore-isolation.mjs';
import {FISCAL_BACKUP_COLLECTIONS,verifyFiscalBackup} from './firestore-fiscal-backup.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const map=()=>Object.create(null);
const ok=v=>{if(!v)throw new Error('Invalid candidate backup');};
const segment=v=>{const raw=decodeURIComponent(v);ok(raw.length>0&&raw.length<=100&&!['__proto__','constructor','prototype'].includes(raw));return raw;};
export const CANDIDATE_BACKUP_FORMAT='n99-firestore-candidate-v1';
export function verifyCandidateBackup(snapshot){
 ok(rec(snapshot)&&snapshot.format===CANDIDATE_BACKUP_FORMAT&&snapshot.project==='optovik-n99-staging'&&Array.isArray(snapshot.documents)&&snapshot.documents.length<=20000);
 ok(typeof snapshot.capturedAt==='string'&&Number.isFinite(Date.parse(snapshot.capturedAt)));
 const root={tovarlar:map(),orders:map(),orderIndex:map()};
 const paymeOrders=new Map(),paymeTransactions=new Map();
 const seen=new Set();let customers=0,admins=0,banners=0,markers=0,studioQuota=0;
 const timestamp=v=>Number.isSafeInteger(v)&&v>=0;
 for(const doc of snapshot.documents){
  ok(rec(doc)&&Object.keys(doc).length===2&&typeof doc.path==='string'&&Object.hasOwn(doc,'value')&&!seen.has(doc.path));
  const {path,value}=doc;seen.add(path);
  const parts=path.split('/'),[collection,a,,b]=parts;
  const payload=JSON.stringify(value);
  ok(typeof payload==='string'&&Buffer.byteLength(payload)<=900000);
  if(collection==='n99Categories'&&parts.length===4&&parts[2]==='products'){
   const cat=segment(a),id=segment(b);ok(paths.product(cat,id)===path&&rec(value)&&Number.isSafeInteger(value.revision??0)&&(value.revision??0)>=0&&value.qoldiq<=1000000&&value.narxi<=1000000000);
   if(value.fiscal!==undefined)validateProductFiscal(value.fiscal);
   root.tovarlar[cat]??=map();root.tovarlar[cat][id]=value;
  }else if(collection==='n99Orders'&&parts.length===2){
   ok(paths.order(a)===path&&rec(value)&&rec(value.order)&&rec(value.index)&&typeof value.index.uid==='string');
   const uid=value.index.uid;paths.customer(uid);segment(encodeURIComponent(uid));
   const o=value.order;
   ok(['yangi','tasdiqlandi','yolda','tayyor','yetkazildi','bekor'].includes(o.holat)&&timestamp(o.createdAt)&&timestamp(o.updatedAt)&&o.updatedAt>=o.createdAt&&rec(o.tarix)&&timestamp(o.tarix[o.holat])&&o.tarix[o.holat]>=o.createdAt&&o.tarix[o.holat]<=o.updatedAt);
   if(o.tolov==='payme'){
    const s=o.paymentStatus;
    ok(['pending','reserved','paid','canceled','refunded'].includes(s)&&Number.isSafeInteger(o.jami*100)&&o.jami>0);
    if(s==='pending')ok(o.holat==='yangi'&&o.zaxira!==true&&value.paymeTransaction===undefined);
    else{
     ok(typeof value.paymeTransaction==='string'&&/^[-_A-Za-z0-9]{1,128}$/.test(value.paymeTransaction)&&!/^__.*__$/.test(value.paymeTransaction));
     if(s==='reserved')ok(o.holat==='yangi'&&o.zaxira===true);
     if(s==='paid')ok(['tasdiqlandi','tayyor','yolda','yetkazildi'].includes(o.holat)&&o.zaxira===true);
     if(s==='canceled'||s==='refunded')ok(o.holat==='bekor'&&o.zaxira===false);
    }
    if(value.paymeFiscalDetail!==undefined)validateFiscalDetail(o,value.paymeFiscalDetail);
    paymeOrders.set(a,value);
   }else{
    ok(value.paymeTransaction===undefined&&o.paymentStatus===undefined&&value.paymeFiscalDetail===undefined);
    ok(['yangi','bekor'].includes(o.holat)?o.zaxira!==true:o.zaxira===true);
   }
   ok(o.zaxira===undefined||typeof o.zaxira==='boolean');
   ok(Number.isSafeInteger(o.raqam)&&o.raqam>=100000&&o.raqam<=999999);
   root.orders[uid]??=map();root.orders[uid][a]=value.order;root.orderIndex[a]=value.index;
  }else if(collection==='n99PaymeTransactions'&&parts.length===2){
   const t=value;
   ok(rec(t)&&/^[-_A-Za-z0-9]{1,128}$/.test(a)&&!/^__.*__$/.test(a)&&t.id===a&&t.transaction===a&&typeof t.order_id==='string'&&paths.order(t.order_id)==='n99Orders/'+t.order_id&&timestamp(t.amount)&&t.amount>0&&timestamp(t.time)&&timestamp(t.create_time)&&timestamp(t.perform_time)&&timestamp(t.cancel_time)&&[1,2,-1,-2].includes(t.state));
   ok(t.time<=t.create_time&&t.create_time>0);
   if(t.state===1)ok(t.perform_time===0&&t.cancel_time===0&&t.reason===null);
   if(t.state===2)ok(t.perform_time>=t.create_time&&t.cancel_time===0&&t.reason===null);
   if(t.state===-1)ok(t.perform_time===0&&t.cancel_time>=t.create_time&&timestamp(t.reason));
   if(t.state===-2)ok(t.perform_time>=t.create_time&&t.cancel_time>=t.perform_time&&timestamp(t.reason));
   validateStoredReceipts(t);
   paymeTransactions.set(a,t);
  }else if(collection==='n99StudioQuota'&&parts.length===2){
   const global=a==='global';
   ok(global||(a.startsWith('admin_')&&paths.admin(segment(a.slice(6)))==='n99Admins/'+a.slice(6)));
   ok(rec(value)&&Object.keys(value).length===1&&Array.isArray(value.attempts)&&value.attempts.length<=(global?STUDIO_QUOTA.global:STUDIO_QUOTA.admin));
   ok(value.attempts.every((v,i)=>timestamp(v)&&v<=Date.parse(snapshot.capturedAt)&&(i===0||v>=value.attempts[i-1])));
   studioQuota++;
  }else if(collection==='n99Customers'&&parts.length===2){
   ok(paths.customer(segment(a))===path&&rec(value)&&(value.lastOrderAt===undefined||timestamp(value.lastOrderAt)));customers++;
  }else if(collection==='n99Admins'&&parts.length===2){
   ok(paths.admin(segment(a))===path&&value===true);admins++;
  }else if(collection==='n99Abandoned'&&parts.length===2){
   ok(paths.abandoned(segment(a))===path&&rec(value)&&Object.keys(value).length<=20);
   for(const [id,m] of Object.entries(value)){paths.order(id);ok(rec(m)&&Number.isSafeInteger(m.at)&&m.at>=0&&Number.isInteger(m.raqam)&&m.raqam>=100000&&m.raqam<=999999);}
   markers+=Object.keys(value).length;
  }else if(path===paths.dataset){
   ok(rec(value)&&value.kind==='synthetic-only'&&value.version===1);
  }else if(path===paths.settings){
   ok(rec(value));publicSettings(value);
  }else if(path===paths.banners){
   ok(rec(value));publicBannerSnapshot(value);banners=Object.keys(value).length;
  }else if(FISCAL_BACKUP_COLLECTIONS.includes(collection)&&parts.length===2){/* validated together below */}
  else throw new Error('Unsupported candidate document');
  documentFields(path,value,payload);
 }
 for(const p of [paths.dataset,paths.settings,paths.banners])ok(seen.has(p));
 for(const {path,value} of snapshot.documents)if(path.startsWith('n99Abandoned/')){
  const uid=segment(path.split('/')[1]);
  for(const id of Object.keys(value))ok(!root.orders[uid]?.[id]);
 }
 // A ledger/order pair must exist in the same snapshot, with matching state and exact amount.
 const statusByState={1:'reserved',2:'paid','-1':'canceled','-2':'refunded'};
 for(const [id,t] of paymeTransactions){
  const entry=paymeOrders.get(t.order_id);
  ok(entry&&entry.paymeTransaction===id&&entry.order.paymentStatus===statusByState[t.state]&&entry.order.jami*100===t.amount);
 }
 for(const [id,e] of paymeOrders){
  if(e.order.paymentStatus==='pending')continue;
  const t=paymeTransactions.get(e.paymeTransaction);
  ok(t&&t.order_id===id);
 }
 return {...verifyRestore(root),...verifyFiscalBackup(snapshot.documents,Date.parse(snapshot.capturedAt)),documents:seen.size,customers,admins,banners,markers,...(studioQuota?{studioQuota}:{}),...(paymeOrders.size||paymeTransactions.size?{paymeOrders:paymeOrders.size,paymeTransactions:paymeTransactions.size}:{})};
}
export function makeCandidateBackup(documents,capturedAt=new Date().toISOString()){
 const snapshot={format:CANDIDATE_BACKUP_FORMAT,project:'optovik-n99-staging',capturedAt,documents:[...documents].map(([path,value])=>({path,value:structuredClone(value)})).sort((a,b)=>a.path.localeCompare(b.path))};
 verifyCandidateBackup(snapshot);return snapshot;
}
