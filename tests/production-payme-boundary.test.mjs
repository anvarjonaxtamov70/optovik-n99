import test from 'node:test';
import assert from 'node:assert/strict';
import {productionPaymeEnabled,productionFirestorePaymeRunner,productionFirestoreBusinessRunner} from '../backend/firestore-rest.mjs';
import {productionCheckoutLink,sandboxCheckoutLink} from '../backend/payme-checkout.mjs';
import {firestorePaymeAtomic} from '../backend/payme-firestore.mjs';
import {createPaymeService} from '../backend/payme-service.mjs';
const release='a'.repeat(32),source='b'.repeat(64),approval='c'.repeat(32),merchant='d'.repeat(24),id='abcdefghijklmnopqrst';
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_FIRESTORE_CANDIDATE:'disabled',N99_PRODUCTION_WRITES:'enabled',N99_PAYME_MODE:'production',N99_PRODUCTION_PAYME:'enabled',N99_PRODUCTION_CUTOVER_ID:release,N99_PRODUCTION_SOURCE_SHA256:source,N99_PRODUCTION_PAYME_APPROVAL_ID:approval,N99_PAYME_MERCHANT_ID:merchant,N99_PAYME_FISCAL:'disabled',N99_PAYME_RECEIPTS:'disabled'};
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:release,sourceSha256:source,documents:15,payme:{state:'active',approvalId:approval,merchantId:merchant,fiscal:'disabled',receipts:'disabled'}};
const prefix='projects/optovikn99/databases/(default)/documents',base='https://firestore.googleapis.com/v1/'+prefix;
function mock({state=marker}={}){
 const calls=[],docs=new Map();
 if(state!==null)docs.set('n99Settings/dataset',state);
 const fetcher=async(url,o)=>{
  assert.ok(url.startsWith(base+':'));assert.equal(o.redirect,'error');assert.equal(o.headers.Authorization,'Bearer synthetic');
  const op=url.slice(base.length+1),b=JSON.parse(o.body);calls.push({op,b});
  if(op==='beginTransaction')return Response.json({transaction:'tx'});
  if(op==='batchGet')return Response.json(b.documents.map(name=>{
   const p=name.slice(prefix.length+1);
   return docs.has(p)?{found:{name,fields:{payload:{stringValue:JSON.stringify(docs.get(p))}}}}:{missing:name};
  }));
  if(op==='runQuery')return Response.json([]);
  if(op==='commit'){
   for(const w of b.writes)docs.set(w.update.name.slice(prefix.length+1),JSON.parse(w.update.fields.payload.stringValue));
   return Response.json({});
  }
  assert.equal(op,'rollback');return Response.json({});
 };
 return {calls,docs,fetcher};
}
const runner=(m,e=env)=>productionFirestorePaymeRunner({env:e,token:'synthetic',deadline:Date.now()+20000,fetcher:m.fetcher});
test('payment environment defaults off and refuses sandbox and incomplete approval',()=>{
 const m=mock();
 for(const e of [{},{...env,FIREBASE_PROJECT_ID:'optovik-n99-staging'},{...env,N99_PAYME_MODE:'sandbox'},{...env,N99_PRODUCTION_PAYME:'disabled'},{...env,N99_PAYME_FISCAL:undefined},{...env,N99_PRODUCTION_PAYME_APPROVAL_ID:'bad'}]){
  assert.equal(productionPaymeEnabled(e),false);assert.throws(()=>runner(m,e),/production-payme-disabled/);
 }
 assert.equal(m.calls.length,0);
});
test('merchant, fiscal and release mismatches cannot reach transaction task',async()=>{
 for(const state of [null,{...marker,state:'imported-not-active'},{...marker,payme:undefined},{...marker,payme:{...marker.payme,merchantId:'e'.repeat(24)}},{...marker,payme:{...marker.payme,fiscal:'enabled'}},{...marker,legacyWritesFrozen:false}]){
  const m=mock({state});let called=false;
  await assert.rejects(runner(m)(()=>{called=true;}),/production-payme-cutover-required/);
  assert.equal(called,false);assert.ok(!m.calls.some(c=>c.op==='commit'));
 }
});
test('merchant capability cannot access roles, activation, profiles or cash orders for writes',async()=>{
 const m=mock(),run=runner(m);
 for(const p of ['n99Admins/user','n99Settings/dataset','n99Customers/user']){
  await assert.rejects(run(tx=>tx.get(p)),/production-payme-path-forbidden/);
  await assert.rejects(run(tx=>tx.set(p,{})),/production-payme-path-forbidden/);
 }
 await assert.rejects(run(tx=>tx.set('n99Orders/'+id,{order:{tolov:'naqd'}})),/production-payme-order-required/);
 await assert.rejects(run(tx=>tx.set('n99PaymeTransactions/t1',{id:'other'})),/production-payme-ledger-mismatch/);
 assert.ok(!m.calls.some(c=>c.op==='commit'));
});
test('statement is read-only, limited to merchant ledger, and shares approval transaction',async()=>{
 const m=mock(),run=runner(m);
 const service=createPaymeService({atomic:firestorePaymeAtomic(run,{statement:true})});
 assert.deepEqual(await service('GetStatement',{from:1,to:2}),{transactions:[]});
 assert.deepEqual(m.calls.map(x=>x.op),['beginTransaction','batchGet','runQuery','rollback']);
 assert.equal(m.calls[2].b.structuredQuery.limit,1001);
 await assert.rejects(run(tx=>tx.query({from:[{collectionId:'n99Customers'}],limit:1}),[],{readOnly:true}),/production-payme-query-forbidden/);
 await assert.rejects(run(tx=>tx.set('n99PaymeTransactions/t1',{id:'t1',time:1}),[],{readOnly:true}),/read-only-transaction/);
 assert.ok(!m.calls.some(c=>c.op==='commit'));
});
test('merchant service atomically reserves, pays and refunds synthetic order exactly once',async()=>{
 const m=mock(),run=runner(m),now=1800000000000,orderPath='n99Orders/'+id,productPath='n99Categories/c/products/p';
 m.docs.set(productPath,{nomi:'Synthetic',narxi:100,qoldiq:1,revision:0});
 m.docs.set(orderPath,{order:{tolov:'payme',holat:'yangi',paymentStatus:'pending',raqam:123456,jami:100,summa:100,soni:1,yetkazishNarxi:0,items:{c:{p:{narxi:100,soni:1}}},tarix:{yangi:now},zaxira:false},index:{uid:'user',holat:'yangi',raqam:123456,jami:100,createdAt:now}});
 const service=createPaymeService({atomic:firestorePaymeAtomic(run),clock:()=>now});
 const p={id:'t1',time:now,amount:10000,account:{order_id:id}};
 assert.equal((await service('CheckPerformTransaction',p)).allow,true);
 assert.equal((await service('CreateTransaction',p)).state,1);
 assert.equal(m.docs.get(productPath).qoldiq,0);
 assert.equal((await service('CreateTransaction',p)).state,1);
 assert.equal(m.docs.get(productPath).qoldiq,0);
 assert.equal((await service('PerformTransaction',{id:'t1'})).state,2);
 assert.equal(m.docs.get(orderPath).order.paymentStatus,'paid');
 assert.equal((await service('CancelTransaction',{id:'t1',reason:5})).state,-2);
 assert.equal((await service('CancelTransaction',{id:'t1',reason:5})).state,-2);
 assert.equal(m.docs.get(productPath).qoldiq,1);
 assert.equal(m.docs.get(orderPath).order.paymentStatus,'refunded');
 assert.equal(m.calls.filter(x=>x.op==='commit').length,3);
});
test('checkout origin is fixed and encodes only validated invoice parameters',()=>{
 const args={merchantId:merchant,id,amount:10000,lang:'uz'};
 const live=productionCheckoutLink(args),sandbox=sandboxCheckoutLink(args);
 assert.ok(live.startsWith('https://checkout.paycom.uz/'));assert.ok(sandbox.startsWith('https://test.paycom.uz/'));
 assert.equal(atob(live.slice('https://checkout.paycom.uz/'.length)),'m='+merchant+';ac.order_id='+id+';a=10000;l=uz');
 for(const a of [{...args,amount:0},{...args,merchantId:'bad'},{...args,id:'bad;injection'},{...args,lang:'en'}])assert.throws(()=>productionCheckoutLink(a));
});

test('draining merchant marker preserves statement access and rejects new invoices',async()=>{
 const m=mock({state:{...marker,payme:{...marker.payme,state:'draining'}}});
 const run=runner(m);
 assert.equal(await run(tx=>tx.acceptNewPayments),false);
 const service=createPaymeService({atomic:firestorePaymeAtomic(run)});
 await assert.rejects(service('CheckPerformTransaction',{account:{order_id:id},amount:100}),{code:-31050});
 assert.deepEqual(await createPaymeService({atomic:firestorePaymeAtomic(run,{statement:true})})('GetStatement',{from:1,to:2}),{transactions:[]});
 assert.ok(!m.calls.some(c=>c.op==='commit'));
});
test('drain refuses a new reservation before reading the invoice',async()=>{
 const m=mock({state:{...marker,payme:{...marker.payme,state:'draining'}}});
 await assert.rejects(firestorePaymeAtomic(runner(m))(tx=>tx.reserveOrder(id,'synthetic',100,1)),{code:-31050});
 assert.ok(!m.calls.some(c=>c.op==='commit'));
 assert.equal(m.calls.filter(c=>c.op==='batchGet').length,1);
});
test('drain retains replay, perform and refund for an existing reservation',async()=>{
 const m=mock(),run=runner(m),now=1800000000000,orderPath='n99Orders/'+id,productPath='n99Categories/c/products/p';
 m.docs.set(productPath,{nomi:'Synthetic',narxi:100,qoldiq:1,revision:0});
 m.docs.set(orderPath,{order:{tolov:'payme',holat:'yangi',paymentStatus:'pending',raqam:123456,jami:100,summa:100,soni:1,yetkazishNarxi:0,items:{c:{p:{narxi:100,soni:1}}},tarix:{yangi:now},zaxira:false},index:{uid:'user',holat:'yangi',raqam:123456,jami:100,createdAt:now}});
 const service=createPaymeService({atomic:firestorePaymeAtomic(run),clock:()=>now});
 const p={id:'t1',time:now,amount:10000,account:{order_id:id}};
 assert.equal((await service('CheckPerformTransaction',p)).allow,true);
 assert.equal((await service('CreateTransaction',p)).state,1);
 assert.equal(m.docs.get(productPath).qoldiq,0);
 m.docs.set('n99Settings/dataset',{...marker,payme:{...marker.payme,state:'draining'}});
 await assert.rejects(service('CreateTransaction',{...p,id:'new-txn'}),{code:-31050});
 assert.equal((await service('CheckTransaction',{id:'t1'})).state,1);
 assert.equal((await service('CreateTransaction',p)).state,1);
 assert.equal(m.docs.get(productPath).qoldiq,0);
 assert.equal((await service('PerformTransaction',{id:'t1'})).state,2);
 assert.equal(m.docs.get(orderPath).order.paymentStatus,'paid');
 assert.equal((await service('CancelTransaction',{id:'t1',reason:5})).state,-2);
 assert.equal((await service('CancelTransaction',{id:'t1',reason:5})).state,-2);
 assert.equal(m.docs.get(productPath).qoldiq,1);
 assert.equal(m.docs.get(orderPath).order.paymentStatus,'refunded');
 assert.equal(m.calls.filter(x=>x.op==='commit').length,3);
});

test('business drain blocks new online orders and checkout but retains status and cash writes',async()=>{
 const m=mock({state:{...marker,payme:{...marker.payme,state:'draining'}}});
 const run=productionFirestoreBusinessRunner({env:{...env,N99_PRODUCTION_AUTH:'enabled'},token:'synthetic',deadline:Date.now()+20000,fetcher:m.fetcher});
 let called=false;
 await assert.rejects(run(()=>{called=true;},[],{newPayment:true}),{status:409,message:'payment-disabled'});
 assert.equal(called,false);
 assert.equal(await run(()=> 'status',[],{paymentRequired:true,readOnly:true}),'status');
 const cash={order:{tolov:'naqd',raqam:123456,holat:'yangi'},index:{uid:'user',createdAt:1,holat:'yangi',raqam:123456}};
 await assert.rejects(run(tx=>tx.set('n99Orders/'+id,{...cash,index:{...cash.index,raqam:undefined}})),/invalid-query-field/);
 assert.ok(!m.calls.some(c=>c.op==='commit'));
 await run(tx=>tx.set('n99Orders/'+id,cash));
 assert.equal(m.docs.get('n99Orders/'+id).index.raqam,123456);
 assert.equal(m.docs.get('n99Orders/'+id).order.tolov,'naqd');
 assert.equal(m.calls.filter(x=>x.op==='commit').length,1);
});
