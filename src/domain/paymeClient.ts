import {isPaymentStatus,type PaymentStatus} from './order.ts';

export type PaymeStatus = {id:string;amount:number;currency:'UZS';paymentStatus:PaymentStatus};
export function parsePaymeStatus(raw:unknown,id:string,total:number):PaymeStatus{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid payment response');
 const v=raw as Record<string,unknown>;
 const amount=total*100;
 if(!/^[-_A-Za-z0-9]{20}$/.test(id)||!Number.isSafeInteger(amount)||amount<=0||v.id!==id||v.amount!==amount||v.currency!=='UZS'||!isPaymentStatus(v.paymentStatus))throw new Error('Invalid payment response');
 return {id,amount,currency:'UZS',paymentStatus:v.paymentStatus};
}
export function parsePaymeCheckout(raw:unknown,id:string,total:number):string{
 const s=parsePaymeStatus(raw,id,total);
 const url=(raw as {checkoutUrl?:unknown}).checkoutUrl;
 if(s.paymentStatus!=='pending'||typeof url!=='string'||url.length>1024||!/^https:\/\/test\.paycom\.uz\/[A-Za-z0-9+/]+={0,2}$/.test(url))throw new Error('Invalid payment link');
 const encoded=url.slice('https://test.paycom.uz/'.length);
 const value=atob(encoded);
 const match=/^m=([a-fA-F0-9]{24});ac\.order_id=([-_A-Za-z0-9]{20});a=([0-9]+);l=(uz|ru)$/.exec(value);
 if(!match||match[2]!==id||match[3]!==String(s.amount))throw new Error('Invalid payment link');
 return url;
}
