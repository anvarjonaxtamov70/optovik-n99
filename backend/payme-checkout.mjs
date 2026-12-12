// Authenticated customer-side payment initiation; no merchant key or card data is returned.
import {paths} from './firestore-orders.mjs';
import {validOrderId} from './payme-protocol.mjs';
import {sumToTiyin} from './payme-service.mjs';
import {validateFiscalDetail} from './payme-fiscal.mjs';
import {fiscalReceiptStatus} from './payme-receipts.mjs';
const fail=(message,status)=>{throw Object.assign(new Error(message),{status});};
const states={reserved:1,paid:2,canceled:-1,refunded:-2};
const validMerchant=v=>typeof v==='string'&&/^[a-fA-F0-9]{24}$/.test(v);
export function sandboxCheckoutLink({merchantId,id,amount,lang}){
 if(!validMerchant(merchantId)||!validOrderId(id)||!Number.isSafeInteger(amount)||amount<=0||!['uz','ru'].includes(lang))fail('invalid-payment-config',503);
 // Official Merchant GET sandbox, fixed origin and delimiter-safe ASCII fields.
 // No callback until verified Universal/App Link is agreed; no browser result is trusted.
 const params='m='+merchantId+';ac.order_id='+id+';a='+amount+';l='+lang;
 return 'https://test.paycom.uz/'+btoa(params);
}
// Production URL builder selected only by the trusted production API.
export function productionCheckoutLink({merchantId,id,amount,lang}){
 if(!validMerchant(merchantId)||!validOrderId(id)||!Number.isSafeInteger(amount)||amount<=0||!['uz','ru'].includes(lang))fail('invalid-payment-config',503);
 return 'https://checkout.paycom.uz/'+btoa('m='+merchantId+';ac.order_id='+id+';a='+amount+';l='+lang);
}
export async function readPaymeCheckout(run,uid,b,{merchantId,link=false,fiscalRequired=false,production=false}={}){
 if(!b||!validOrderId(b.id)||Object.keys(b).some(k=>k!=='id'))fail('invalid-request',400);
 if(link&&!validMerchant(merchantId))fail('payment-disabled',409);
 const path=paths.order(b.id);
 return run(async(tx,initial)=>{
  const entry=initial?.[0]??await tx.get(path);
  // Identical missing/foreign response; admin does not receive customer's checkout URL.
  if(!entry||entry.index?.uid!==uid||entry.order?.tolov!=='payme')fail('order-missing',404);
  const o=entry.order,s=o.paymentStatus;
  if(!['pending','reserved','paid','canceled','refunded'].includes(s)||entry.index.jami!==o.jami||entry.index.holat!==o.holat||!Number.isSafeInteger(o.jami)||o.jami<=0)fail('invalid-data',503);
  const amount=sumToTiyin(o.jami);
  let fiscal;
  if(s==='pending'){
   if(entry.paymeTransaction!==undefined||o.holat!=='yangi'||o.zaxira===true)fail('invalid-data',503);
  }else{
   const tid=entry.paymeTransaction;
   if(typeof tid!=='string'||!/^[-_A-Za-z0-9]{1,128}$/.test(tid)||/^__.*__$/.test(tid))fail('invalid-data',503);
   const t=await tx.get('n99PaymeTransactions/'+tid);
   if(!t||t.id!==tid||t.order_id!==b.id||t.amount!==amount||t.state!==states[s])fail('invalid-data',503);
   if(t.fiscal!==undefined||((fiscalRequired||entry.paymeFiscalDetail!==undefined)&&[2,-2].includes(t.state)))fiscal=fiscalReceiptStatus(t);
   if(s==='reserved'&&(o.holat!=='yangi'||o.zaxira!==true)||s==='paid'&&(!['tasdiqlandi','tayyor','yolda','yetkazildi'].includes(o.holat)||o.zaxira!==true)||['canceled','refunded'].includes(s)&&(o.holat!=='bekor'||o.zaxira!==false))fail('invalid-data',503);
  }
  const result={id:b.id,paymentStatus:s,amount,currency:'UZS',...(fiscal?{fiscal}:{})};
  if(!link)return result;
  if(s!=='pending')fail('payment-transition-blocked',409);
  if(fiscalRequired||entry.paymeFiscalDetail!==undefined)validateFiscalDetail(o,entry.paymeFiscalDetail);
  return {...result,checkoutUrl:(production===true?productionCheckoutLink:sandboxCheckoutLink)({merchantId,id:b.id,amount,lang:o.til})};
 },[path]);
}
