import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePaymeCheckout,parsePaymeStatus} from '../src/domain/paymeClient.ts';
import {readOrder,nextStatus,canCustomerCancel} from '../src/domain/order.ts';
const id='-N99abcdefghijklmnop';
const merchant='1234567890abcdef12345678';
const raw={id,amount:120000,currency:'UZS',paymentStatus:'pending'};
const link='https://test.paycom.uz/'+btoa('m='+merchant+';ac.order_id='+id+';a=120000;l=uz');
test('sandbox client rejects changed host, amount, order, paid status and untrusted callback',()=>{
 assert.equal(parsePaymeCheckout({...raw,checkoutUrl:link},id,1200),link);
 assert.deepEqual(parsePaymeStatus(raw,id,1200),raw);
 for(const patch of [{checkoutUrl:link.replace('test.paycom.uz','checkout.paycom.uz')},{checkoutUrl:link+'?callback=https://example.com'},{checkoutUrl:link.replace('test.paycom.uz','test.paycom.uz.evil.example')},{amount:1},{id:'-OTHERAAAAAAAAAAAAAA'},{paymentStatus:'paid'},{checkoutUrl:'https://test.paycom.uz/'+btoa('m='+merchant+';ac.order_id='+id+';a=1;l=uz')}])assert.throws(()=>parsePaymeCheckout({...raw,checkoutUrl:link,...patch},id,1200));
});
test('Payme order parser keeps payment state independent of fulfillment and blocks unpaid transitions',()=>{
 const base={holat:'yangi',tolov:'payme',paymentStatus:'pending',yetkazish:{turi:'olib'},zaxira:false};
 const pending=readOrder('owner',id,base);
 assert.equal(pending.tolov,'payme');assert.equal(pending.paymentStatus,'pending');
 assert.equal(nextStatus(pending),null);assert.equal(canCustomerCancel(pending),false);
 for(const patch of [{paymentStatus:'paid'},{paymentStatus:'reserved'},{paymentStatus:undefined},{holat:'yetkazildi'}])assert.equal(readOrder('owner',id,{...base,...patch}),null);
 const paid=readOrder('owner',id,{...base,holat:'tasdiqlandi',zaxira:true,paymentStatus:'paid'});
 assert.equal(nextStatus(paid),'tayyor');
 const cash=readOrder('owner',id,{holat:'yangi',tolov:'naqd'});
 assert.equal(cash.tolov,'naqd');assert.equal(canCustomerCancel(cash),true);
});


test('fiscal status is allowlisted and separate from confirmed payment status',()=>{
 const paid={...raw,paymentStatus:'paid',fiscal:{perform:'registered'}};
 assert.deepEqual(parsePaymeStatus(paid,id,1200),paid);
 const refunded={...raw,paymentStatus:'refunded',fiscal:{perform:'registered',cancel:'pending'}};
 assert.deepEqual(parsePaymeStatus(refunded,id,1200),refunded);
 for(const bad of [{...raw,fiscal:paid.fiscal},{...paid,fiscal:{perform:'registered',url:'https://untrusted.example'}},{...paid,fiscal:{perform:'registered',cancel:'registered'}},{...refunded,fiscal:{perform:'registered'}}])assert.throws(()=>parsePaymeStatus(bad,id,1200));
});
