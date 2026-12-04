import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaymeHandler,PaymeError,PAYME_METHODS} from '../backend/payme-protocol.mjs';
import {createPaymeService,sumToTiyin,PAYME_TIMEOUT_MS} from '../backend/payme-service.mjs';

const order='-N99abcdefghijklmnop', other='-N98abcdefghijklmnop';
const start=1800000000000, auth='Basic '+btoa('Paycom:fixture-only');
const req=(method,params,id=8,header=auth)=>new Request('https://example.invalid/v1/payme/merchant',{method:'POST',headers:{Authorization:header,'Content-Type':'text/json'},body:JSON.stringify({method,params,id})});
const check={account:{order_id:order},amount:120000};
const create={...check,id:'tx1',time:start};
const code=(promise,n)=>assert.rejects(promise,{code:n});
function fixture(){
 let now=start, data={orders:{[order]:{amount:120000,status:'new'},[other]:{amount:120000,status:'new'}},stock:1,transactions:{}}, queue=Promise.resolve();
 const atomic=fn=>{
  const result=queue.then(async()=>{
   const d=structuredClone(data);
   const tx={
    getInvoice:async id=>d.orders[id]?{amount:d.orders[id].amount,payable:d.orders[id].status==='new'&&d.stock>0,activeTransaction:d.orders[id].status==='reserved'}:null,
    getTransaction:async id=>d.transactions[id]??null,
    verifyReceiptOrder:async t=>{const o=d.orders[t.order_id];if(!o||o.tid!==t.id||o.amount!==t.amount||o.status!==(t.state===2?'paid':'canceled'))throw new PaymeError(-32400);},
    listTransactions:async(from,to)=>Object.values(d.transactions).filter(t=>t.time>=from&&t.time<=to),
    reserveOrder:async(id,tid,amount)=>{
     const o=d.orders[id];if(!o||o.status!=='new'||o.amount!==amount||d.stock<1)throw new PaymeError(-31008);
     o.status='reserved';o.tid=tid;d.stock--;
    },
    payOrder:async(id,tid,amount)=>{
     const o=d.orders[id];if(!o||o.status!=='reserved'||o.tid!==tid||o.amount!==amount)throw new PaymeError(-31008);
     o.status='paid';
    },
    cancelOrder:async(id,tid,{paid})=>{
     const o=d.orders[id];if(o?.status==='fulfilled')throw new PaymeError(-31007);
     if(!o||o.tid!==tid||o.status!==(paid?'paid':'reserved'))throw new PaymeError(-32400);
     o.status='canceled';d.stock++;
    },
    putTransaction:async t=>{d.transactions[t.id]=t;}
   };
   const value=await fn(tx);data=d;return value;
  });queue=result.catch(()=>{});return result;
 };
 return {service:createPaymeService({atomic,clock:()=>now}),snapshot:()=>structuredClone(data),setNow:v=>{now=v;},fulfill:()=>{data.orders[order].status='fulfilled';}};
}
test('HTTP 200, id echo, Basic auth, and disabled default',async()=>{
 let calls=0;const service=async()=>{calls++;return {allow:true};};
 const disabled=createPaymeHandler({service,username:'Paycom',key:'fixture-only'});
 let r=await disabled(req('CheckPerformTransaction',check));assert.equal(r.status,200);assert.equal((await r.json()).error.code,-32400);
 const h=createPaymeHandler({service,username:'Paycom',key:'fixture-only',enabled:true});
 r=await h(req('CheckPerformTransaction',check,12,'Basic '+btoa('Paycom:wrong')));
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{id:12,error:{code:-32504,message:{uz:'Ruxsat yo‘q',ru:'Недостаточно прав',en:'Unauthorized'},data:null}});
 assert.equal(calls,0);
 r=await h(req('CheckPerformTransaction',check,0));assert.deepEqual(await r.json(),{result:{allow:true},id:0});assert.equal(calls,1);
});
test('invalid requests, money, account, method and oversized body cannot reach service',async()=>{
 let calls=0;const h=createPaymeHandler({enabled:true,username:'Paycom',key:'fixture-only',service:async()=>{calls++;return {};}});
 for(const [m,p,c] of [['Unknown',{},-32601],['CheckPerformTransaction',{...check,amount:1.5},-31001],['CheckPerformTransaction',{...check,account:{order_id:'bad'}},-31050],['CreateTransaction',{...create,time:-1},-32600],['GetStatement',{from:2,to:1},-32600],['PerformTransaction',{id:'__proto__'},-32600]]){
  const j=await (await h(req(m,p))).json();assert.equal(j.error.code,c);
  if(c===-31050)assert.equal(j.error.data,'order_id');
 }
 assert.equal((await (await h(new Request('https://example.invalid',{method:'GET'}))).json()).error.code,-32300);
 assert.equal((await (await h(new Request('https://example.invalid',{method:'POST',body:'{' }))).json()).error.code,-32700);
 assert.equal((await (await h(new Request('https://example.invalid',{method:'POST',body:'x'.repeat(17000)}))).json()).error.code,-32600);
 assert.equal(calls,0);
});
test('all six method names dispatch; untrusted extra parameters removed',async()=>{
 const seen=[];const h=createPaymeHandler({enabled:true,username:'Paycom',key:'fixture-only',service:async(m,p)=>{seen.push([m,p]);return {};}});
 const params=[check,create,{id:'tx1'},{id:'tx1',reason:1},{id:'tx1'},{from:start,to:start}];
 for(let i=0;i<PAYME_METHODS.length;i++)assert.equal((await (await h(req(PAYME_METHODS[i],{...params[i],private:'secret'}))).json()).error,undefined);
 assert.deepEqual(seen,PAYME_METHODS.map((m,i)=>[m,params[i]]));
});
test('unexpected backend errors return sanitized system error',async()=>{
 const h=createPaymeHandler({enabled:true,username:'Paycom',key:'fixture-only',service:async()=>{throw Error('private-secret');}});
 const response=await h(req('CheckPerformTransaction',check));const j=await response.text();
 assert.equal(JSON.parse(j).error.code,-32400);assert.ok(!j.includes('private-secret'));
});
test('integer tiyin conversion and wrong totals',async()=>{
 assert.equal(sumToTiyin(1200),120000);for(const v of [0,-1,1.1,Number.MAX_SAFE_INTEGER,NaN])assert.throws(()=>sumToTiyin(v),{code:-31001});
 const f=fixture();await code(f.service('CheckPerformTransaction',{...check,amount:1200}),-31001);
 await code(f.service('CreateTransaction',{...create,amount:1200}),-31001);assert.equal(f.snapshot().stock,1);
});
test('create, retry, perform, retry, check and cancel are idempotent',async()=>{
 const f=fixture();const s=f.service;
 assert.deepEqual(await s('CheckPerformTransaction',check),{allow:true});
 const a=await s('CreateTransaction',create);assert.deepEqual(await s('CreateTransaction',create),a);assert.equal(f.snapshot().stock,0);
 f.setNow(start+10);const b=await s('PerformTransaction',{id:'tx1'});assert.equal(b.state,2);assert.deepEqual(await s('PerformTransaction',{id:'tx1'}),b);
 assert.equal((await s('CheckTransaction',{id:'tx1'})).perform_time,start+10);
 f.setNow(start+20);const c=await s('CancelTransaction',{id:'tx1',reason:1});assert.equal(c.state,-2);
 assert.deepEqual(await s('CancelTransaction',{id:'tx1',reason:2}),c);assert.equal(f.snapshot().stock,1);
 await code(s('PerformTransaction',{id:'tx1'}),-31008);
});
test('two concurrent buyers cannot reserve one unit twice',async()=>{
 const f=fixture();const results=await Promise.allSettled([f.service('CreateTransaction',create),f.service('CreateTransaction',{...create,id:'tx2',account:{order_id:other}})]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.snapshot().stock,0);assert.equal(Object.keys(f.snapshot().transactions).length,1);
});
test('timeout releases stock before returning failure and cannot perform afterward',async()=>{
 const f=fixture();await f.service('CreateTransaction',create);f.setNow(start+PAYME_TIMEOUT_MS);
 await code(f.service('PerformTransaction',{id:'tx1'}),-31008);
 const t=await f.service('CheckTransaction',{id:'tx1'});assert.equal(t.state,-1);assert.equal(t.reason,4);assert.equal(f.snapshot().stock,1);
 await code(f.service('PerformTransaction',{id:'tx1'}),-31008);assert.equal(f.snapshot().stock,1);
});
test('cancel prior to payment and refuse refund after fulfillment',async()=>{
 const f=fixture();await f.service('CreateTransaction',create);
 assert.equal((await f.service('CancelTransaction',{id:'tx1',reason:1})).state,-1);assert.equal(f.snapshot().stock,1);
 const g=fixture();await g.service('CreateTransaction',create);await g.service('PerformTransaction',{id:'tx1'});g.fulfill();
 await code(g.service('CancelTransaction',{id:'tx1',reason:1}),-31007);assert.equal(g.snapshot().stock,0);
});
test('transaction identity mismatch and missing transaction cannot change stock',async()=>{
 const f=fixture();await f.service('CreateTransaction',create);
 await code(f.service('CreateTransaction',{...create,account:{order_id:other}}),-31008);
 await code(f.service('PerformTransaction',{id:'missing'}),-31003);assert.equal(f.snapshot().stock,0);
});
test('statement uses inclusive provider time and excludes failed transactions',async()=>{
 const f=fixture();await f.service('CreateTransaction',create);f.setNow(start+1);
 await code(f.service('CreateTransaction',{...create,id:'failed',amount:5}),-31050);
 await f.service('CancelTransaction',{id:'tx1',reason:1});
 await f.service('CreateTransaction',{...create,id:'tx2',time:start+1,account:{order_id:other}});
 const x=await f.service('GetStatement',{from:start,to:start+1});assert.deepEqual(x.transactions.map(t=>t.id),['tx1','tx2']);
 assert.equal(x.transactions[0].state,-1);assert.equal(x.transactions[1].account.order_id,other);
 assert.deepEqual((await f.service('GetStatement',{from:start+2,to:start+2})).transactions,[]);
});


test('staging webhook routes only HTTPS synthetic sandbox and refuses auth before touching Firestore',async()=>{
 const {withPaymeRoute,paymeTestEnabled}=await import('../backend/payme-route.mjs');
 let reads=0,delegated=0;
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_FIRESTORE_CANDIDATE:'enabled',N99_DATASET:'synthetic-only',N99_PAYME_MODE:'sandbox',N99_PAYME_LOGIN:'Paycom',N99_PAYME_TEST_KEY:'fixture-only'};
 const app=withPaymeRoute({fetch:async()=>{delegated++;return new Response('cash');}},{clock:()=>start,runner:async()=>{
  reads++;return async fn=>fn({get:async()=>null});
 }});
 assert.equal(paymeTestEnabled(env),true);
 for(const patch of [{N99_PAYME_MODE:'disabled'},{N99_PAYME_LOGIN:''},{N99_PAYME_TEST_KEY:''},{N99_DATASET:'real'},{N99_FIRESTORE_CANDIDATE:'disabled'},{FIREBASE_PROJECT_ID:'production'}]){
  assert.equal((await app.fetch(req('CheckPerformTransaction',check),{...env,...patch})).status,404);
 }
 const invalid=await app.fetch(req('CheckPerformTransaction',check,8,'Basic '+btoa('Paycom:wrong')),env);
 assert.equal(invalid.status,200);assert.equal((await invalid.json()).error.code,-32504);assert.equal(reads,0);
 const badAccount=await app.fetch(req('CheckPerformTransaction',{...check,account:{order_id:'invalid'}}),env);
 assert.equal((await badAccount.json()).error.code,-31050);assert.equal(reads,0);
 const missing=await app.fetch(req('CheckPerformTransaction',check),env);
 assert.equal(missing.status,200);assert.equal((await missing.json()).error.code,-31050);assert.equal(reads,1);
 const response=await app.fetch(new Request('https://example.invalid/v1/orders'),env);
 assert.equal(await response.text(),'cash');assert.equal(delegated,1);
 const insecure=await app.fetch(new Request('http://example.invalid/v1/payme/merchant'),env);
 assert.equal(insecure.status,404);assert.equal(reads,1);
});
test('statement uses dedicated read-only query and never silently truncates 1001 records',async()=>{
 const {firestorePaymeAtomic}=await import('../backend/payme-firestore.mjs');
 let count=1000;
 const run=async(fn,paths,options)=>{
  assert.deepEqual(paths,[]);assert.deepEqual(options,{readOnly:true,paymeStatement:true});
  return fn({query:async q=>{
   assert.equal(q.limit,1001);
   return Array.from({length:count},(_,i)=>({path:'n99PaymeTransactions/tx'+i,value:{id:'tx'+i,time:start,amount:120000,order_id:order,transaction:'tx'+i,create_time:start,perform_time:0,cancel_time:0,state:1,reason:null}}));
  }});
 };
 const service=createPaymeService({atomic:firestorePaymeAtomic(run,{statement:true}),clock:()=>start});
 assert.equal((await service('GetStatement',{from:start,to:start})).transactions.length,1000);
 count=1001;await code(service('GetStatement',{from:start,to:start}),-32400);
});


test('expiry maintenance rechecks paid state and releases expired reserve only once',async()=>{
 const {expirePaymeTransaction}=await import('../backend/payme-service.mjs');
 // The maintenance entrypoint must re-read current state, not trust a scan snapshot.
 let state={id:'tx1',time:start,amount:120000,order_id:order,transaction:'tx1',create_time:start,perform_time:0,cancel_time:0,state:1,reason:null}, releases=0;
 const atomic=async fn=>fn({getTransaction:async()=>structuredClone(state),cancelOrder:async()=>{releases++;},putTransaction:async t=>{state=t;}});
 assert.equal(await expirePaymeTransaction(atomic,'tx1',start+PAYME_TIMEOUT_MS-1),false);
 assert.equal(await expirePaymeTransaction(atomic,'tx1',start+PAYME_TIMEOUT_MS),true);
 assert.equal(state.state,-1);assert.equal(state.reason,4);
 assert.equal(await expirePaymeTransaction(atomic,'tx1',start+PAYME_TIMEOUT_MS+1),false);
 assert.equal(releases,1);
 state={...state,state:2,perform_time:start+1,cancel_time:0,reason:null};
 assert.equal(await expirePaymeTransaction(atomic,'tx1',start+PAYME_TIMEOUT_MS+2),false);
 assert.equal(state.state,2);assert.equal(releases,1);
});
test('CheckTransaction commits timeout cancellation and returns final state',async()=>{
 const f=fixture();await f.service('CreateTransaction',create);
 f.setNow(start+PAYME_TIMEOUT_MS);
 const state=await f.service('CheckTransaction',{id:'tx1'});
 assert.equal(state.state,-1);assert.equal(state.reason,4);assert.equal(f.snapshot().stock,1);
 assert.deepEqual(await f.service('CheckTransaction',{id:'tx1'}),state);
 assert.equal(f.snapshot().stock,1);
});


test('customer checkout uses exact server amount, sandbox host and no caller-supplied URL',async()=>{
 const {readPaymeCheckout,sandboxCheckoutLink}=await import('../backend/payme-checkout.mjs');
 const merchantId='1234567890abcdef12345678';
 const entry={index:{uid:'owner',jami:1200,holat:'yangi'},order:{tolov:'payme',jami:1200,holat:'yangi',paymentStatus:'pending',til:'uz'}};
 let reads=0;
 const run=async(fn,paths)=>{assert.deepEqual(paths,['n99Orders/'+order]);reads++;return fn({get:async()=>structuredClone(entry)},[structuredClone(entry)]);};
 const data=await readPaymeCheckout(run,'owner',{id:order},{link:true,merchantId});
 const url=new URL(data.checkoutUrl);
 assert.equal(url.origin,'https://test.paycom.uz');
 assert.equal(atob(url.pathname.slice(1)),'m='+merchantId+';ac.order_id='+order+';a=120000;l=uz');
 assert.equal(data.amount,120000);
 assert.equal(data.paymentStatus,'pending');
 await assert.rejects(readPaymeCheckout(run,'stranger',{id:order},{link:true,merchantId}),{status:404});
 await assert.rejects(readPaymeCheckout(run,'owner',{id:order,amount:1},{link:true,merchantId}),{status:400});
 await assert.rejects(readPaymeCheckout(run,'owner',{id:order,callback:'https://evil.example'},{link:true,merchantId}),{status:400});
 await assert.rejects(readPaymeCheckout(run,'owner',{id:order},{link:true,merchantId:'bad;id'}),{status:409});
 assert.equal(reads,2);
 assert.throws(()=>sandboxCheckoutLink({merchantId,id:order,amount:1.5,lang:'uz'}));
});
test('customer status checks ledger and never issues another link for paid order',async()=>{
 const {readPaymeCheckout}=await import('../backend/payme-checkout.mjs');
 const entry={index:{uid:'owner',jami:1200,holat:'tasdiqlandi'},order:{tolov:'payme',jami:1200,holat:'tasdiqlandi',paymentStatus:'paid',zaxira:true,til:'ru'},paymeTransaction:'tx1'};
 const t={id:'tx1',order_id:order,amount:120000,state:2};
 const run=async fn=>fn({get:async path=>path==='n99PaymeTransactions/tx1'?t:entry},[entry]);
 assert.deepEqual(await readPaymeCheckout(run,'owner',{id:order}),{id:order,paymentStatus:'paid',amount:120000,currency:'UZS'});
 await assert.rejects(readPaymeCheckout(run,'owner',{id:order},{link:true,merchantId:'1234567890abcdef12345678'}),{status:409});
 t.amount=1;
 await assert.rejects(readPaymeCheckout(run,'owner',{id:order}),{status:503});
});


test('optional SetFiscalData is authenticated, separate by type, idempotent and cannot change money or stock',async()=>{
 const f=fixture(),s=f.service;
 const receipt={receipt_id:121,status_code:0,message:'accepted',terminal_id:'TEST',fiscal_sign:'123456789',qr_code_url:'https://example.invalid/receipt/121',date:'20261130132000'};
 const call=(type,data=receipt,id='tx1')=>s('SetFiscalData',{id,type,fiscal_data:data});
 await code(call('PERFORM'),-32001);
 await s('CreateTransaction',create);
 await code(call('PERFORM'),-32602);
 await s('PerformTransaction',{id:'tx1'});
 await code(call('CANCEL'),-32602);
 const failed={receipt_id:121,status_code:5,message:'test error'};
 assert.deepEqual(await call('PERFORM',failed),{success:true});
 assert.deepEqual(await call('PERFORM'),{success:true});
 const before=f.snapshot();
 assert.deepEqual(await call('PERFORM'),{success:true});
 assert.deepEqual(f.snapshot(),before);
 await code(call('PERFORM',{...receipt,fiscal_sign:'changed'}),-32602);
 await s('CancelTransaction',{id:'tx1',reason:1});
 assert.deepEqual(await call('CANCEL',{...receipt,receipt_id:122}),{success:true});
 const after=f.snapshot();
 assert.equal(after.stock,1);
 assert.equal(after.transactions.tx1.state,-2);
 assert.equal(after.transactions.tx1.fiscal.perform_data.receipt_id,'121');
 assert.equal(after.transactions.tx1.fiscal.cancel_data.receipt_id,'122');
 const h=createPaymeHandler({service:s,username:'Paycom',key:'fixture-only',enabled:true,receiptsEnabled:true});
 const request=(header=auth)=>new Request('https://example.invalid/v1/payme/merchant',{method:'POST',headers:{Authorization:header},body:JSON.stringify({method:'SetFiscalData',params:{id:'tx1',type:'PERFORM',fiscal_data:receipt}})});
 assert.deepEqual(await (await h(request())).json(),{result:{success:true}});
 assert.equal((await (await h(request('Basic '+btoa('Paycom:wrong')))).json()).error.code,-32504);
 const disabled=createPaymeHandler({service:s,username:'Paycom',key:'fixture-only',enabled:true});
 assert.equal((await (await disabled(req('SetFiscalData',{id:'tx1',type:'PERFORM',fiscal_data:receipt}))).json()).error.code,-32601);
 assert.deepEqual(f.snapshot(),after);
});

test('sandbox one-time invoice rejects a distinct transaction with -31050 and preserves original reservation',async()=>{
 const f=fixture();const first=await f.service('CreateTransaction',create);
 const h=createPaymeHandler({service:f.service,username:'Paycom',key:'fixture-only',enabled:true});
 const r=await h(req('CreateTransaction',{...create,id:'another-tx'}));
 assert.equal(r.status,200);const rejected=await r.json();assert.equal(rejected.error.code,-31050);assert.equal(rejected.error.data,'order_id');
 assert.equal(f.snapshot().stock,0);assert.equal(Object.keys(f.snapshot().transactions).length,1);
 assert.deepEqual(await f.service('CreateTransaction',create),first);
 await code(f.service('CreateTransaction',{...create,id:'unknown-tx',account:{order_id:'-UNKNOWNAAAAAAAAAAAA'}}),-31050);
});

test('checkout readiness diagnoses every missing configuration flag without exposing credentials or relaxing gates',async()=>{
 const {paymeCheckoutReadiness,paymeCheckoutEnabled}=await import('../backend/firestore-worker.mjs');
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_FIRESTORE_CANDIDATE:'enabled',N99_DATASET:'synthetic-only',N99_PAYME_MODE:'sandbox',N99_PAYME_LOGIN:'Paycom',N99_PAYME_TEST_KEY:'fixture-key-only',N99_PAYME_MERCHANT_ID:'abcdef0123456789abcdef01'};
 assert.equal(paymeCheckoutEnabled(env),true);
 assert.ok(Object.values(paymeCheckoutReadiness(env)).every(v=>v===true));
 for(const [field,flag] of [['FIREBASE_PROJECT_ID','staging'],['N99_FIRESTORE_CANDIDATE','candidate'],['N99_DATASET','synthetic'],['N99_PAYME_MODE','sandbox'],['N99_PAYME_LOGIN','loginValid'],['N99_PAYME_TEST_KEY','testKeyPresent'],['N99_PAYME_MERCHANT_ID','merchantFormatValid']]){
  const invalid={...env,[field]:''};assert.equal(paymeCheckoutEnabled(invalid),false);assert.equal(paymeCheckoutReadiness(invalid)[flag],false);
 }
 const malformed={...env,N99_PAYME_MERCHANT_ID:env.N99_PAYME_MERCHANT_ID+' '};
 assert.equal(paymeCheckoutEnabled(malformed),false);assert.equal(paymeCheckoutReadiness(malformed).merchantPresent,true);assert.equal(paymeCheckoutReadiness(malformed).merchantFormatValid,false);
 const messages=[];const previous=console.warn;try{console.warn=(...args)=>messages.push(args);assert.equal(paymeCheckoutEnabled({...malformed,N99_PAYME_DIAGNOSTICS:'enabled'}),false);assert.equal(paymeCheckoutEnabled(malformed),false);assert.equal(paymeCheckoutEnabled({...malformed,FIREBASE_PROJECT_ID:'production',N99_PAYME_DIAGNOSTICS:'enabled'}),false);}finally{console.warn=previous;}
 assert.equal(messages.length,1);assert.equal(messages[0][0],'n99-payme-config');assert.deepEqual(JSON.parse(messages[0][1]),paymeCheckoutReadiness(malformed));assert.ok(!JSON.stringify(messages).includes(env.N99_PAYME_TEST_KEY));assert.ok(!JSON.stringify(messages).includes(env.N99_PAYME_MERCHANT_ID));
});
