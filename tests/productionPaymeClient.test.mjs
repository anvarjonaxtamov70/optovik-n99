import test from 'node:test';
import assert from 'node:assert/strict';
import {productionPaymeMerchantId} from '../src/domain/productionBackend.ts';
import {parsePaymeCheckout,parsePaymeStatus} from '../src/domain/paymeClient.ts';
import {productionCheckoutLink,sandboxCheckoutLink} from '../backend/payme-checkout.mjs';
import {createBusinessGateway,BUSINESS_HOST} from '../backend/production-business-gateway.mjs';
const merchant='1234567890abcdef12345678',id='-N99abcdefghijklmnop',amount=120000;
const raw={id,amount,currency:'UZS',paymentStatus:'pending'};
const link=productionCheckoutLink({merchantId:merchant,id,amount,lang:'uz'});
test('native production payment requires explicit opt-in and configured merchant, never enabled by staging or web flags',()=>{
 for(const args of [[false,'ios','enabled',merchant],[true,'web','enabled',merchant],[true,'ios',undefined,merchant],[true,'android','disabled',merchant]])assert.equal(productionPaymeMerchantId(...args),null);
 for(const platform of ['ios','android'])assert.equal(productionPaymeMerchantId(true,platform,'enabled',merchant),merchant);
 for(const bad of [undefined,'', 'wrong'])assert.throws(()=>productionPaymeMerchantId(true,'ios','enabled',bad));
});
test('production checkout pins official host, configured merchant, invoice ID and exact tiyin amount; sandbox remains isolated',()=>{
 assert.equal(parsePaymeCheckout({...raw,checkoutUrl:link},id,1200,merchant),link);
 const sandbox=sandboxCheckoutLink({merchantId:merchant,id,amount,lang:'uz'});
 for(const bad of [sandbox,link+'?c=https://example.invalid',link.replace('checkout.paycom.uz','checkout.paycom.uz.invalid'),productionCheckoutLink({merchantId:'a'.repeat(24),id,amount,lang:'uz'}),productionCheckoutLink({merchantId:merchant,id,amount:1,lang:'uz'})])assert.throws(()=>parsePaymeCheckout({...raw,checkoutUrl:bad},id,1200,merchant));
 assert.throws(()=>parsePaymeCheckout({...raw,checkoutUrl:link},id,1200));
 assert.throws(()=>parsePaymeCheckout({...raw,paymentStatus:'paid',checkoutUrl:link},id,1200,merchant));
 assert.deepEqual(parsePaymeStatus({...raw,paymentStatus:'paid'},id,1200),{...raw,paymentStatus:'paid'});
});
function gateway(mode){
 const calls=[],g=createBusinessGateway();
 const env={N99_BUSINESS_GATEWAY_FORWARD:'enabled',N99_BUSINESS_PAYME_FORWARD:mode,PRODUCTION:{fetch:async req=>{calls.push({path:new URL(req.url).pathname,body:await req.json()});return Response.json({ok:true},{headers:{'X-N99-Backend':'firestore-production'}});}}};
 const run=(path,body={id})=>g.fetch(new Request('https://'+BUSINESS_HOST+path,{method:'POST',headers:{Authorization:'Bearer synthetic.jwt.signature','Content-Type':'application/json'},body:JSON.stringify(body)}),env);
 return {calls,run};
}
test('cash default and unknown payment mode block all new payment routes, but cash is unaffected',async()=>{
 for(const mode of [undefined,'disabled','unknown']){
  const g=gateway(mode);
  assert.equal((await g.run('/v1/payme/checkout')).status,404);assert.equal((await g.run('/v1/payme/status')).status,404);
  assert.equal((await g.run('/v1/orders',{order:{tolov:'payme'}})).status,400);
  assert.equal(g.calls.length,0);assert.equal((await g.run('/v1/orders',{order:{tolov:'naqd'}})).status,200);
 }
});
test('separate online gateway mode permits only customer checkout/status and payment order; merchant and fiscal endpoints stay isolated',async()=>{
 const g=gateway('enabled');
 for(const path of ['/v1/payme/checkout','/v1/payme/status'])assert.equal((await g.run(path)).status,200);
 assert.equal((await g.run('/v1/orders',{order:{tolov:'payme'}})).status,200);
 for(const path of ['/v1/payme/merchant','/internal/payme-auth-status','/v1/admin/fiscal/apply'])assert.equal((await g.run(path)).status,404);
 assert.equal(g.calls.length,3);
});
test('draining allows existing status only, cash continues and no new checkout or payment order is forwarded',async()=>{
 const g=gateway('draining');assert.equal((await g.run('/v1/payme/status')).status,200);
 assert.equal((await g.run('/v1/payme/checkout')).status,404);assert.equal((await g.run('/v1/orders',{order:{tolov:'payme'}})).status,400);
 assert.equal((await g.run('/v1/orders',{order:{tolov:'naqd'}})).status,200);assert.equal(g.calls.length,2);
});
