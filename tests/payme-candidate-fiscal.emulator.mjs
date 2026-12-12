// Candidate tax values from operator report, strictly LOCAL synthetic orders.
// No provider requests, real product IDs, credentials, or tax approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isLocalFirestoreHost,localFirestoreRunner} from '../backend/firestore-rest.mjs';
import {paths} from '../backend/firestore-orders.mjs';
import {syntheticDatasetRunner} from '../backend/firestore-isolation.mjs';
import {createFirestoreApi} from '../backend/firestore-api.mjs';
import {withPaymeRoute} from '../backend/payme-route.mjs';
import {PAYME_TIMEOUT_MS} from '../backend/payme-service.mjs';
const host=process.env.FIRESTORE_EMULATOR_HOST;
if(!isLocalFirestoreHost(host))throw Error('Local emulator required');
const run=(task,options)=>localFirestoreRunner({host,deadline:Date.now()+150000})(task,options);
const isolated=syntheticDatasetRunner(run);
const fiscal=Object.freeze({mxik:'08512001010000000',units:1350743,packageCode:'1350743',vatPercent:0});
const cat='candidate-local',buyer='synthetic-buyer',admin='synthetic-admin';
const products=['Cobalt','Gentra','Lacetti','Nexia 2','Damas'].map((name,i)=>({id:'test-'+i,nomi:'TEST '+name+' headlamp',narxi:1000+100*i,qoldiq:6,revision:1,archived:false,fiscal:{...fiscal}}));
const pp=products.map(p=>paths.product(cat,p.id)),start=1800000000000;
let tick=start;
const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_PAYME_MODE:'sandbox',N99_PAYME_LOGIN:'Paycom',N99_PAYME_TEST_KEY:'fixture-only',N99_PAYME_MERCHANT_ID:'1234567890abcdef12345678',N99_PAYME_FISCAL:'enabled',N99_PAYME_RECEIPTS:'enabled'};
const api=createFirestoreApi({enabled:()=>true,paymeEnabled:()=>true,fiscalRequired:()=>true,authenticate:async req=>req.headers.get('Authorization'),runner:async()=>isolated,clock:()=>tick});
const route=withPaymeRoute(api,{runner:async()=>isolated,clock:()=>tick});
const request=(path,body,actor=buyer)=>api.fetch(new Request('https://example.test'+path,{method:'POST',headers:{Authorization:actor,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
const call=async(path,b,actor)=>{tick++;const r=await request(path,b,actor);assert.equal(r.status,200,path);return r.json();};
const rpc=async(method,params,{config=env,key='fixture-only',outerId=true}={})=>{
 tick++;
 const r=await route.fetch(new Request('https://example.test/v1/payme/merchant',{method:'POST',headers:{Authorization:'Basic '+btoa('Paycom:'+key),'Content-Type':'text/json'},body:JSON.stringify({method,params,...(outerId?{id:9}:{})})}),config);
 return {status:r.status,body:r.status===200?await r.json():null};
};
const result=async(method,p,opts)=>{const r=await rpc(method,p,opts);assert.equal(r.status,200);assert.ok(!r.body.error,JSON.stringify(r.body));return r.body.result;};
const error=async(method,p,code,opts)=>{const r=await rpc(method,p,opts);assert.equal(r.status,200);assert.equal(r.body.error?.code,code);};
const read=p=>run(tx=>tx.get(p),{readOnly:true});
const stock=async()=> (await run(tx=>tx.getAll(pp),{readOnly:true})).map(p=>p.qoldiq);
const order=(id,items=products)=>{
 const subtotal=items.reduce((s,p)=>s+p.narxi*2,0),fee=0;
 return {id,raqam:234567,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov:'payme',til:'uz',platforma:'ios',items:{[cat]:Object.fromEntries(items.map(p=>[p.id,{narxi:p.narxi,soni:2}]))},summa:subtotal,jami:subtotal+fee,soni:items.length*2,yetkazishNarxi:fee}};
};
const receipt={receipt_id:101,status_code:0,message:'synthetic accepted',terminal_id:'TEST',fiscal_sign:'synthetic',qr_code_url:'https://example.invalid/receipt',date:'20261207120000'};
test('candidate codes through real local Firestore and staging Merchant handler',async t=>{
 const id='H'.repeat(20),tid='candidate-paid',body=order(id),amount=body.order.jami*100;
 await t.test('fresh synthetic dataset; five separate fixtures; closed production and wrong credentials',async()=>{
  assert.equal(await read(paths.dataset),null);
  await run(tx=>{tx.set(paths.dataset,{kind:'synthetic-only',version:1});tx.set(paths.admin(admin),true);tx.set(paths.settings,{name:'Synthetic candidate rehearsal',pickupEnabled:true,courierEnabled:true,courierFee:5000,freeDeliveryFrom:1000000});tx.set(paths.banners,{});products.forEach(({id,...p},i)=>tx.set(pp[i],p));});
  assert.equal((await rpc('CheckPerformTransaction',{account:{order_id:id},amount},{config:{...env,FIREBASE_PROJECT_ID:'optovikn99'}})).status,404);
  await error('CheckPerformTransaction',{account:{order_id:id},amount},-32504,{key:'wrong'});
  assert.deepEqual(await stock(),[6,6,6,6,6]);
 });
 await t.test('five item fiscal wire format, checkout test origin and exact tiyin amount',async()=>{
  await call('/v1/orders',body);
  const checkout=await call('/v1/payme/checkout',{id});assert.equal(new URL(checkout.checkoutUrl).origin,'https://test.paycom.uz');assert.equal(checkout.amount,amount);
  const checked=await result('CheckPerformTransaction',{account:{order_id:id},amount});
  assert.deepEqual(checked,{allow:true,detail:{receipt_type:0,items:products.map(p=>({title:p.nomi,price:p.narxi*100,count:2,code:fiscal.mxik,units:fiscal.units,package_code:fiscal.packageCode,vat_percent:0}))}});
  await error('CheckPerformTransaction',{account:{order_id:id},amount:amount+1},-31001);
  await error('CheckPerformTransaction',{account:{order_id:'Z'.repeat(20)},amount},-31050);
  assert.deepEqual(await stock(),[6,6,6,6,6]);
 });
 await t.test('create replay, second transaction rejection and reserve stock exactly once',async()=>{
  const params={id:tid,time:tick,account:{order_id:id},amount};
  assert.equal((await result('CreateTransaction',params)).state,1);
  assert.equal((await result('CreateTransaction',params)).state,1);
  await error('CreateTransaction',{...params,id:'candidate-duplicate'},-31050);
  assert.equal((await result('CheckTransaction',{id:tid})).state,1);
  assert.deepEqual(await stock(),[4,4,4,4,4]);
 });
 await t.test('perform replay and distinct fiscal callbacks; unknown callback ID fails closed',async()=>{
  assert.equal((await result('PerformTransaction',{id:tid})).state,2);
  assert.equal((await result('PerformTransaction',{id:tid})).state,2);
  assert.deepEqual(await stock(),[4,4,4,4,4]);
  const payload={id:tid,type:'PERFORM',fiscal_data:receipt};
  await error('SetFiscalData',{...payload,id:'unknown-provider-receipt'},-32001);
  assert.deepEqual(await result('SetFiscalData',payload,{outerId:false}),{success:true});
  assert.deepEqual(await result('SetFiscalData',payload),{success:true});
  assert.deepEqual((await call('/v1/payme/status',{id})).fiscal,{perform:'registered'});
 });
 await t.test('paid cancellation replay restores stock once and separate cancel receipt',async()=>{
  assert.equal((await result('CancelTransaction',{id:tid,reason:5})).state,-2);
  assert.equal((await result('CancelTransaction',{id:tid,reason:5})).state,-2);
  await error('SetFiscalData',{id:tid,type:'CANCEL',fiscal_data:receipt},-32602);
  assert.deepEqual(await result('SetFiscalData',{id:tid,type:'CANCEL',fiscal_data:{...receipt,receipt_id:102}}),{success:true});
  const status=await call('/v1/payme/status',{id});assert.equal(status.paymentStatus,'refunded');assert.deepEqual(status.fiscal,{perform:'registered',cancel:'registered'});
  assert.deepEqual(await stock(),[6,6,6,6,6]);
 });
 await t.test('unpaid cancellation and timeout restore reservation; no sale receipt for unpaid',async()=>{
  for(const [i,mode] of ['cancel','expire'].entries()){
   tick+=31000;const oid=(i?'J':'I').repeat(20),txid='candidate-'+mode,b=order(oid,[products[0]]);
   await call('/v1/orders',b);const params={id:txid,time:tick,account:{order_id:oid},amount:b.order.jami*100};
   await result('CreateTransaction',params);assert.equal((await stock())[0],4);
   if(i){tick+=PAYME_TIMEOUT_MS;assert.equal((await result('CheckTransaction',{id:txid})).state,-1);}
   else assert.equal((await result('CancelTransaction',{id:txid,reason:5})).state,-1);
   await error('SetFiscalData',{id:txid,type:'PERFORM',fiscal_data:receipt},-32602);
   assert.deepEqual(await stock(),[6,6,6,6,6]);
  }
 });
 await t.test('statement reconciles three terminal transactions and immutable candidate detail',async()=>{
  const rows=(await result('GetStatement',{from:start,to:tick})).transactions;
  assert.equal(rows.length,3);assert.deepEqual(rows.map(r=>r.state).sort(),[-1,-1,-2].sort());
  const entry=await read(paths.order(id));assert.equal(entry.paymeFiscalDetail.items.length,5);
  assert.ok(entry.paymeFiscalDetail.items.every(p=>p.code===fiscal.mxik&&p.units===1350743&&p.package_code==='1350743'&&p.vat_percent===0));
  assert.deepEqual(await stock(),[6,6,6,6,6]);
 });
});
