import {isPaymentStatus,type PaymentStatus} from './order.ts';

type ReceiptStatus='pending'|'registered'|'failed';
const receiptStatus=(v:unknown):v is ReceiptStatus=>v==='pending'||v==='registered'||v==='failed';
export type PaymeStatus = {id:string;amount:number;currency:'UZS';paymentStatus:PaymentStatus;fiscal?:{perform:ReceiptStatus;cancel?:ReceiptStatus}};
export function parsePaymeStatus(raw:unknown,id:string,total:number):PaymeStatus{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid payment response');
 const v=raw as Record<string,unknown>;
 const amount=total*100;
 if(!/^[-_A-Za-z0-9]{20}$/.test(id)||!Number.isSafeInteger(amount)||amount<=0||v.id!==id||v.amount!==amount||v.currency!=='UZS'||!isPaymentStatus(v.paymentStatus))throw new Error('Invalid payment response');
 let fiscal:PaymeStatus['fiscal'];
 if(v.fiscal!==undefined){
  const f=v.fiscal as Record<string,unknown>;
  if(!f||typeof f!=='object'||Array.isArray(f)||Object.keys(f).some(k=>k!=='perform'&&k!=='cancel')||!receiptStatus(f.perform)||!['paid','refunded'].includes(v.paymentStatus)||(v.paymentStatus==='refunded'?!receiptStatus(f.cancel):f.cancel!==undefined))throw new Error('Invalid fiscal status');
  fiscal={perform:f.perform,...(receiptStatus(f.cancel)?{cancel:f.cancel}:{})};
 }
 return {id,amount,currency:'UZS',paymentStatus:v.paymentStatus,...(fiscal?{fiscal}:{})};
}
export function parsePaymeCheckout(raw:unknown,id:string,total:number,productionMerchant:string|null=null):string{
 const s=parsePaymeStatus(raw,id,total);
 const url=(raw as {checkoutUrl?:unknown}).checkoutUrl;
 const production=productionMerchant!==null;
 if(production&&(typeof productionMerchant!=='string'||!/^[a-fA-F0-9]{24}$/.test(productionMerchant)))throw new Error('Invalid payment configuration');
 const prefix=production?'https://checkout.paycom.uz/':'https://test.paycom.uz/';
 if(s.paymentStatus!=='pending'||typeof url!=='string'||url.length>1024||!url.startsWith(prefix))throw new Error('Invalid payment link');
 const encoded=url.slice(prefix.length);
 if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw new Error('Invalid payment link');
 const value=atob(encoded);
 const match=/^m=([a-fA-F0-9]{24});ac\.order_id=([-_A-Za-z0-9]{20});a=([0-9]+);l=(uz|ru)$/.exec(value);
 if(!match||match[2]!==id||match[3]!==String(s.amount)||(production&&match[1].toLowerCase()!==productionMerchant!.toLowerCase()))throw new Error('Invalid payment link');
 return url;
}
