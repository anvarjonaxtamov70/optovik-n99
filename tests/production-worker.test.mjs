import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createProductionWorker,productionWriterToken,productionWorkerEnabled,productionPaymentsConfigured} from '../backend/production-worker.mjs';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'synthetic',alg:'RS256',use:'sig'};
const clock=()=>1800000000000,now=clock()/1000;
const source='b'.repeat(64),release='a'.repeat(32),uid='synthetic-user';
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_FIRESTORE_CANDIDATE:'disabled',N99_PRODUCTION_AUTH:'enabled',N99_PRODUCTION_HTTP:'enabled',N99_PRODUCTION_WRITES:'enabled',N99_PAYME_MODE:'disabled',N99_SMS_ENABLED:'disabled',N99_STUDIO_ENABLED:'disabled',N99_PRODUCTION_CUTOVER_ID:release,N99_PRODUCTION_SOURCE_SHA256:source,N99_PRODUCTION_FIREBASE_API_KEY:'synthetic-not-a-real-api-key',N99_PRODUCTION_WRITER_SERVICE_ACCOUNT:JSON.stringify({type:'service_account',project_id:'optovikn99',client_email:'n99-production-writer@optovikn99.iam.gserviceaccount.com',private_key_id:'synthetic',private_key:privateKey.export({format:'pem',type:'pkcs8'})})};
const marker={kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:release,sourceSha256:source,documents:15};
const b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const input=b64({alg:'RS256',kid:jwk.kid})+'.'+b64({aud:'optovikn99',iss:'https://securetoken.google.com/optovikn99',sub:uid,iat:now-10,exp:now+3600,auth_time:now-100,firebase:{sign_in_provider:'password'}});
const token=input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
const req=(path,body={},auth=token)=>new Request('https://example.test'+path,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
const prefix='projects/optovikn99/databases/(default)/documents';
function mock({active=true,admin=false,paymentMarker,seed={}}={}){
 const docs=new Map(Object.entries(seed));
 const calls=[],writes=[];
 const fetcher=async(url,o)=>{
  calls.push(url);assert.equal(o.redirect,'error');
  if(url.includes('/jwk/'))return Response.json({keys:[jwk]});
  if(url.includes('/accounts:lookup'))return Response.json({users:[{localId:uid,validSince:String(now-1000)}]});
  if(url==='https://oauth2.googleapis.com/token'){
   const assertion=o.body.get('assertion');
   const claims=JSON.parse(Buffer.from(assertion.split('.')[1],'base64url').toString());
   assert.equal(claims.iss,'n99-production-writer@optovikn99.iam.gserviceaccount.com');
   return Response.json({access_token:'synthetic-access',expires_in:3600});
  }
  assert.ok(url.startsWith('https://firestore.googleapis.com/v1/'+prefix+':'));
  assert.equal(o.headers.Authorization,'Bearer synthetic-access');
  const b=JSON.parse(o.body);
  if(url.endsWith(':beginTransaction'))return Response.json({transaction:'tx'});
  if(url.endsWith(':batchGet'))return Response.json(b.documents.map(name=>{
   const v=name===prefix+'/n99Settings/dataset'?{...marker,state:active?'active':'imported-not-active',...(paymentMarker?{payme:paymentMarker}:{})}:name===prefix+'/n99Admins/'+uid?admin:docs.get(name.slice(prefix.length+1))??null;
   return v===null?{missing:name}:{found:{name,fields:{payload:{stringValue:JSON.stringify(v)}}}};
  }));
  if(url.endsWith(':runQuery')){
   const q=b.structuredQuery;
   assert.deepEqual(q.from,[{collectionId:'n99PaymeTransactions'}]);
   if(q.orderBy?.[0]?.field?.fieldPath==='providerTime'){
    assert.deepEqual(q.orderBy,[{field:{fieldPath:'providerTime'},direction:'ASCENDING'}]);
    assert.equal(q.limit,1001);assert.equal(q.where.compositeFilter.op,'AND');
    const [lo,hi]=q.where.compositeFilter.filters.map(x=>x.fieldFilter);
    assert.equal(lo.field.fieldPath,'providerTime');assert.equal(hi.field.fieldPath,'providerTime');
    assert.equal(lo.op,'GREATER_THAN_OR_EQUAL');assert.equal(hi.op,'LESS_THAN_OR_EQUAL');
    const from=Number(lo.value.integerValue),to=Number(hi.value.integerValue);
    return Response.json([...docs.entries()].filter(([path,t])=>path.startsWith('n99PaymeTransactions/')&&t.time>=from&&t.time<=to).sort((a,b)=>a[1].time-b[1].time).slice(0,q.limit).map(([path,t])=>({document:{name:prefix+'/'+path,fields:{payload:{stringValue:JSON.stringify(t)}}}})));
   }
   assert.deepEqual(q.orderBy,[{field:{fieldPath:'pendingExpiry'},direction:'ASCENDING'}]);
   assert.equal(q.where.fieldFilter.field.fieldPath,'pendingExpiry');
   assert.equal(q.where.fieldFilter.op,'LESS_THAN_OR_EQUAL');
   assert.equal(q.limit,2);
   const cutoff=Number(q.where.fieldFilter.value.integerValue);
   return Response.json([...docs.entries()].filter(([path,t])=>path.startsWith('n99PaymeTransactions/')&&t.state===1&&t.time+43200000<=cutoff).sort((a,b)=>a[1].time-b[1].time).slice(0,q.limit).map(([path,t])=>({document:{name:prefix+'/'+path,fields:{payload:{stringValue:JSON.stringify(t)}}}})));
  }
  if(url.endsWith(':commit')){writes.push(...b.writes);for(const w of b.writes)docs.set(w.update.name.slice(prefix.length+1),JSON.parse(w.update.fields.payload.stringValue));return Response.json({});}
  assert.ok(url.endsWith(':rollback'));return Response.json({});
 };
 return {calls,writes,docs,worker:createProductionWorker({fetcher,clock}),fetcher};
}
test('default disabled, and unsupported payment and provider routes never touch network',async()=>{
 const m=mock();
 assert.equal(productionWorkerEnabled({}),false);
 assert.equal((await m.worker.fetch(req('/v1/account/role'),{})).status,503);
 for(const path of ['/v1/payme/checkout','/v1/payme/status','/payme','/v1/studio','/v1/sms','/telegram']){
  assert.equal((await m.worker.fetch(req(path),env)).status,404);
 }
 assert.equal(m.calls.length,0);
});
test('bad identity and staging credential never reach Firestore',async()=>{
 const m=mock();
 assert.equal((await m.worker.fetch(req('/v1/account/role',{},'invalid'),env)).status,401);
 await assert.rejects(productionWriterToken({...env,N99_PRODUCTION_WRITER_SERVICE_ACCOUNT:JSON.stringify({project_id:'optovik-n99-staging'})},clock()+10000,{clock,fetcher:m.fetcher}));
 assert.equal(m.calls.length,0);
});
test('verified identity plus active marker returns production role and no writes',async()=>{
 const m=mock({admin:true}),r=await m.worker.fetch(req('/v1/account/role'),env);
 assert.equal(r.status,200);assert.equal(r.headers.get('X-N99-Backend'),'firestore-production');
 assert.deepEqual(await r.json(),{admin:true});assert.equal(m.writes.length,0);
});
test('inactive migration marker refuses production business API',async()=>{
 const m=mock({active:false}),r=await m.worker.fetch(req('/v1/account/role'),env);
 assert.equal(r.status,503);assert.equal(m.writes.length,0);
});
test('profile update uses authenticated UID and production transaction',async()=>{
 const m=mock(),r=await m.worker.fetch(req('/v1/profile/save',{name:'Synthetic',phone:'+998901234567',address:'',apartment:'',landmark:''}),env);
 assert.equal(r.status,200);assert.equal(m.writes.length,1);
 assert.equal(m.writes[0].update.name,prefix+'/n99Customers/'+uid);
 assert.equal(JSON.parse(m.writes[0].update.fields.payload.stringValue).profile.name,'Synthetic');
});
test('nonadmin cannot modify settings and no commit occurs',async()=>{
 const m=mock(),r=await m.worker.fetch(req('/v1/admin/shop',{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0}),env);
 assert.equal(r.status,403);assert.equal(m.writes.length,0);
});

const merchant='d'.repeat(24),approval='c'.repeat(32),key='s'.repeat(36),id='abcdefghijklmnopqrst';
const live={...env,N99_PAYME_MODE:'production',N99_PRODUCTION_PAYME:'enabled',N99_PRODUCTION_PAYME_APPROVAL_ID:approval,N99_PAYME_MERCHANT_ID:merchant,N99_PAYME_FISCAL:'disabled',N99_PAYME_RECEIPTS:'disabled',N99_PRODUCTION_PAYME_LOGIN:'Paycom',N99_PRODUCTION_PAYME_KEY:key};
const paymentMarker={state:'active',approvalId:approval,merchantId:merchant,fiscal:'disabled',receipts:'disabled'};
const orderPath='n99Orders/'+id,productPath='n99Categories/c/products/p';
function seed(owner=uid){
 return {[productPath]:{nomi:'Synthetic',narxi:100,qoldiq:1,revision:0},[orderPath]:{order:{tolov:'payme',til:'uz',holat:'yangi',paymentStatus:'pending',raqam:123456,jami:100,summa:100,soni:1,yetkazishNarxi:0,items:{c:{p:{narxi:100,soni:1}}},tarix:{yangi:clock()},zaxira:false},index:{uid:owner,holat:'yangi',raqam:123456,jami:100,createdAt:clock()}}};
}
function rpc(method,params,secret=key){
 return new Request('https://example.test/v1/payme/merchant',{method:'POST',headers:{Authorization:'Basic '+btoa('Paycom:'+secret),'Content-Type':'text/json'},body:JSON.stringify({id:1,method,params})});
}
const invoice={id:'txn1',time:clock(),amount:10000,account:{order_id:id}};
test('production merchant credentials are mandatory, and a known sandbox key is rejected',async()=>{
 const m=mock({paymentMarker});
 assert.equal(productionPaymentsConfigured(live),true);
 for(const bad of [{...live,N99_PRODUCTION_PAYME_KEY:undefined,N99_PAYME_TEST_KEY:key},{...live,N99_PAYME_TEST_KEY:key},{...live,N99_PAYME_MODE:'sandbox'},env]){
  assert.equal(productionPaymentsConfigured(bad),false);
  assert.equal((await m.worker.fetch(rpc('CheckPerformTransaction',invoice),bad)).status,404);
 }
 assert.equal(m.calls.length,0);
});
test('wrong merchant password returns RPC authorization error before any upstream access',async()=>{
 const m=mock({paymentMarker});
 const r=await m.worker.fetch(rpc('CheckPerformTransaction',invoice,'wrong'),live);
 assert.equal(r.status,200);assert.equal((await r.json()).error.code,-32504);assert.equal(m.calls.length,0);
});
test('cash routes survive an absent payment marker; checkout cannot bypass it',async()=>{
 const m=mock({seed:seed()});
 assert.equal((await m.worker.fetch(req('/v1/account/role'),live)).status,200);
 assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id}),live)).status,503);
 assert.equal((await (await m.worker.fetch(rpc('CreateTransaction',invoice),live)).json()).error.code,-32400);
 assert.equal(m.writes.length,0);
});
test('customer checkout is owner-only, server-priced, and points to production',async()=>{
 const m=mock({paymentMarker,seed:seed()});
 const r=await m.worker.fetch(req('/v1/payme/checkout',{id}),live);assert.equal(r.status,200);
 const value=await r.json();assert.equal(value.amount,10000);
 assert.equal(value.checkoutUrl,'https://checkout.paycom.uz/'+btoa('m='+merchant+';ac.order_id='+id+';a=10000;l=uz'));
 assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id,amount:1}),live)).status,400);
 const other=mock({paymentMarker,seed:seed('other')});
 assert.equal((await other.worker.fetch(req('/v1/payme/checkout',{id}),live)).status,404);
 assert.equal((await other.worker.fetch(req('/v1/payme/status',{id}),live)).status,404);
 assert.equal(m.writes.length+other.writes.length,0);
});
test('Merchant RPC lifecycle and customer status agree, including duplicate cancellation',async()=>{
 const m=mock({paymentMarker,seed:seed()});
 const call=async(method,params)=>(await (await m.worker.fetch(rpc(method,params),live)).json()).result;
 assert.equal((await call('CheckPerformTransaction',invoice)).allow,true);
 assert.equal((await call('CreateTransaction',invoice)).state,1);
 assert.equal((await call('CreateTransaction',invoice)).state,1);
 assert.equal(m.docs.get(productPath).qoldiq,0);
 assert.equal((await call('PerformTransaction',{id:invoice.id})).state,2);
 assert.equal((await (await m.worker.fetch(req('/v1/payme/status',{id}),live)).json()).paymentStatus,'paid');
 assert.equal((await call('CancelTransaction',{id:invoice.id,reason:5})).state,-2);
 assert.equal((await call('CancelTransaction',{id:invoice.id,reason:5})).state,-2);
 assert.equal(m.docs.get(productPath).qoldiq,1);
 assert.equal((await (await m.worker.fetch(req('/v1/payme/status',{id}),live)).json()).paymentStatus,'refunded');
 assert.equal(m.calls.filter(x=>x.endsWith(':commit')).length,3);
});

test('cash and Payme order creation remain separate and require an approved marker for online payment',async()=>{
 const orderId='-AAAAAAAAAAAAAAAAAAA';
 const body=tolov=>({id:orderId,raqam:123456,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov,til:'uz',platforma:'ios',items:{c:{p:{narxi:100,soni:1}}},summa:100,jami:100,soni:1,yetkazishNarxi:0}});
 const stockSeed={[productPath]:{nomi:'Synthetic',narxi:100,qoldiq:1,revision:0},'n99Settings/shop':{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0}};
 const cash=mock({seed:stockSeed});
 assert.equal((await cash.worker.fetch(req('/v1/orders',body('naqd')),live)).status,200);
 assert.equal(cash.docs.get('n99Orders/'+orderId).order.tolov,'naqd');
 assert.equal(cash.docs.get(productPath).qoldiq,1);
 const blocked=mock({seed:stockSeed});
 assert.equal((await blocked.worker.fetch(req('/v1/orders',body('payme')),live)).status,503);
 assert.equal(blocked.writes.length,0);
 const online=mock({paymentMarker,seed:stockSeed});
 assert.equal((await online.worker.fetch(req('/v1/orders',body('payme')),live)).status,200);
 const entry=online.docs.get('n99Orders/'+orderId);
 assert.equal(entry.order.tolov,'payme');
 assert.equal(entry.order.paymentStatus,'pending');
 assert.equal(entry.index.uid,uid);
 assert.equal(online.docs.get(productPath).qoldiq,1);
 assert.equal((await online.worker.fetch(req('/v1/payme/checkout',{id:orderId}),live)).status,200);
});

const pilotEnv={...live,N99_PRODUCTION_PAYME:'pilot'};
const pilot={uid,orderId:id,amountTiyin:10000,opensAt:clock()-1000,expiresAt:clock()+60000};
const pilotMarker={...paymentMarker,state:'pilot',pilot};
const pilotOrder=(orderId=id,tolov='payme')=>({id:orderId,raqam:123456,order:{
 mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov,til:'uz',platforma:'ios',
 items:{c:{p:{narxi:100,soni:1}}},summa:100,jami:100,soni:1,yetkazishNarxi:0,
}});

test('pilot gates real entrypoints by verified UID, fixed invoice and server-priced amount',async()=>{
 const otherId='-AAAAAAAAAAAAAAAAAAA';
 const productSeed={[productPath]:seed()[productPath],'n99Settings/shop':{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0}};
 const other=mock({paymentMarker:{...pilotMarker,pilot:{...pilot,uid:'other'}},seed:productSeed});
 assert.equal((await other.worker.fetch(req('/v1/orders',{...pilotOrder(),uid:'other'}),pilotEnv)).status,409);
 assert.equal(other.writes.length,0);

 const wrongPrice=mock({paymentMarker:{...pilotMarker,pilot:{...pilot,amountTiyin:10100}},seed:productSeed});
 assert.equal((await wrongPrice.worker.fetch(req('/v1/orders',pilotOrder()),pilotEnv)).status,409);
 assert.equal(wrongPrice.writes.length,0);

 const m=mock({paymentMarker:pilotMarker,seed:productSeed});
 assert.equal((await m.worker.fetch(req('/v1/orders',pilotOrder(otherId)),pilotEnv)).status,409);
 assert.equal((await m.worker.fetch(req('/v1/orders',pilotOrder()),live)).status,503);
 assert.equal(m.writes.length,0);
 assert.equal((await m.worker.fetch(req('/v1/orders',pilotOrder()),pilotEnv)).status,200);
 const writes=m.writes.length;
 assert.equal((await m.worker.fetch(req('/v1/orders',pilotOrder()),pilotEnv)).status,200);
 assert.equal(m.writes.length,writes);
 assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id:otherId}),pilotEnv)).status,409);
 const checkout=await m.worker.fetch(req('/v1/payme/checkout',{id}),pilotEnv);
 assert.equal(checkout.status,200);
 assert.equal((await checkout.json()).amount,pilot.amountTiyin);
 const cash=mock({paymentMarker:pilotMarker,seed:productSeed});
 assert.equal((await cash.worker.fetch(req('/v1/orders',pilotOrder(otherId,'naqd')),pilotEnv)).status,200);
 assert.equal(cash.docs.get('n99Orders/'+otherId).order.tolov,'naqd');
});

test('pilot merchant confines new invoices and retains existing processing after expiry',async()=>{
 const otherId='-AAAAAAAAAAAAAAAAAAA';
 const m=mock({paymentMarker:pilotMarker,seed:{...seed(),['n99Orders/'+otherId]:seed()[orderPath]}});
 const call=async(method,params,worker=m.worker)=>(await (await worker.fetch(rpc(method,params),pilotEnv)).json());
 assert.equal((await call('CheckPerformTransaction',{...invoice,account:{order_id:otherId}})).error.code,-31050);
 assert.equal((await call('CreateTransaction',{...invoice,amount:10100})).error.code,-31001);
 assert.equal(m.writes.length,0);
 assert.equal((await call('CreateTransaction',invoice)).result.state,1);
 assert.equal(m.docs.get(productPath).qoldiq,0);

 const later=createProductionWorker({fetcher:m.fetcher,clock:()=>pilot.expiresAt});
 assert.equal((await later.fetch(req('/v1/payme/checkout',{id}),pilotEnv)).status,409);
 assert.equal((await call('CreateTransaction',{...invoice,id:'another-transaction'},later)).error.code,-31050);
 assert.equal((await call('CreateTransaction',invoice,later)).result.state,1);
 assert.equal((await call('PerformTransaction',{id:invoice.id},later)).result.state,2);
 const original=m.docs.get('n99PaymeTransactions/'+invoice.id);
 m.docs.set('n99PaymeTransactions/foreign',{...original,id:'foreign',transaction:'foreign',order_id:otherId});
 assert.equal((await call('CheckTransaction',{id:'foreign'},later)).error.code,-31003);
 const statement=await call('GetStatement',{from:clock()-1,to:clock()+1},later);
 assert.deepEqual(statement.result.transactions.map(tx=>tx.id),[invoice.id]);
 assert.equal((await call('CancelTransaction',{id:invoice.id,reason:5},later)).result.state,-2);
 assert.equal((await (await later.fetch(req('/v1/payme/status',{id}),pilotEnv)).json()).paymentStatus,'refunded');
 assert.equal(m.docs.get(productPath).qoldiq,1);
 assert.equal(m.calls.filter(x=>x.endsWith(':commit')).length,3);
});

test('pilot requires its own marker and keeps cash and scoped status available in drain',async()=>{
 const wrong=[paymentMarker,{...pilotMarker,pilot:undefined},{...pilotMarker,pilot:{...pilot,expiresAt:pilot.opensAt+1800001}}];
 for(const paymentMarker of wrong){
  const m=mock({paymentMarker,seed:seed()});
  assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id}),pilotEnv)).status,503);
  assert.equal((await m.worker.fetch(req('/v1/account/role'),pilotEnv)).status,200);
  assert.equal(m.writes.length,0);
 }
 const m=mock({paymentMarker:{...pilotMarker,state:'draining'},seed:seed()});
 assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id}),pilotEnv)).status,409);
 assert.equal((await m.worker.fetch(req('/v1/payme/status',{id}),pilotEnv)).status,200);
 assert.equal(m.writes.length,0);
});

const expiryEnv={...live,N99_PRODUCTION_PAYME_EXPIRY:'enabled'};
const expiryWorker=(m,offset=43200000)=>createProductionWorker({fetcher:m.fetcher,clock:()=>clock()+offset});
const reserve=async m=>{
 const reply=await (await m.worker.fetch(rpc('CreateTransaction',invoice),live)).json();
 assert.equal(reply.result.state,1);
 assert.equal(m.docs.get(productPath).qoldiq,0);
};
test('scheduled expiry is disabled by default and refuses staging or missing payment credentials',async()=>{
 const m=mock({paymentMarker,seed:seed()});
 for(const e of [live,env,{...expiryEnv,FIREBASE_PROJECT_ID:'optovik-n99-staging'},{...expiryEnv,N99_PRODUCTION_PAYME_KEY:undefined}]){
  assert.equal(await m.worker.scheduled({},e),undefined);
 }
 assert.equal(m.calls.length,0);
});
test('expiry preserves reservation before deadline, cancels at 12 hours and releases inventory once',async()=>{
 const m=mock({paymentMarker,seed:seed()});
 await reserve(m);
 assert.deepEqual(await expiryWorker(m,43199999).scheduled({},expiryEnv),{scanned:0,expired:0,unchanged:0,failed:0});
 assert.equal(m.docs.get(productPath).qoldiq,0);
 const worker=expiryWorker(m);
 assert.deepEqual(await worker.scheduled({},expiryEnv),{scanned:1,expired:1,unchanged:0,failed:0});
 const ledger=m.docs.get('n99PaymeTransactions/'+invoice.id);
 assert.equal(ledger.state,-1);assert.equal(ledger.reason,4);assert.equal(ledger.cancel_time,clock()+43200000);
 assert.equal(m.docs.get(orderPath).order.paymentStatus,'canceled');
 assert.equal(m.docs.get(productPath).qoldiq,1);
 const count=m.writes.length;
 assert.deepEqual(await worker.scheduled({},expiryEnv),{scanned:0,expired:0,unchanged:0,failed:0});
 assert.equal(m.writes.length,count);assert.equal(m.docs.get(productPath).qoldiq,1);
});
test('expiry ignores paid transactions, including when the reservation would otherwise be overdue',async()=>{
 const m=mock({paymentMarker,seed:seed()});
 await reserve(m);
 const reply=await (await m.worker.fetch(rpc('PerformTransaction',{id:invoice.id}),live)).json();
 assert.equal(reply.result.state,2);
 const count=m.writes.length;
 assert.deepEqual(await expiryWorker(m).scheduled({},expiryEnv),{scanned:0,expired:0,unchanged:0,failed:0});
 assert.equal(m.writes.length,count);assert.equal(m.docs.get(productPath).qoldiq,0);
 assert.equal(m.docs.get(orderPath).order.paymentStatus,'paid');
});
test('expiry remains available during drain but not before approved production cutover',async()=>{
 const m=mock({paymentMarker,seed:seed()});
 await reserve(m);
 const drain=mock({paymentMarker:{...paymentMarker,state:'draining'},seed:Object.fromEntries(m.docs)});
 assert.deepEqual(await expiryWorker(drain).scheduled({},expiryEnv),{scanned:1,expired:1,unchanged:0,failed:0});
 assert.equal(drain.docs.get(productPath).qoldiq,1);
 const blocked=mock({active:false,paymentMarker,seed:Object.fromEntries(m.docs)});
 await assert.rejects(expiryWorker(blocked).scheduled({},expiryEnv),/production-payme-cutover-required/);
 assert.equal(blocked.writes.length,0);
 assert.ok(!blocked.calls.some(x=>x.endsWith(':runQuery')));
});
test('expiry fails visibly without partial inventory or ledger changes if reservation is inconsistent',async()=>{
 const m=mock({paymentMarker,seed:seed()});
 await reserve(m);
 m.docs.delete(productPath);
 const count=m.writes.length;
 await assert.rejects(expiryWorker(m).scheduled({},expiryEnv),/production-payme-expiry-incomplete/);
 assert.equal(m.writes.length,count);
 assert.equal(m.docs.get('n99PaymeTransactions/'+invoice.id).state,1);
 assert.equal(m.docs.get(orderPath).order.paymentStatus,'reserved');
});

const fiscalEnv={...live,N99_PAYME_FISCAL:'enabled',N99_PAYME_RECEIPTS:'enabled'};
const fiscalMarker={...paymentMarker,fiscal:'enabled',receipts:'enabled'};
const fiscalSeed=()=>{
 const s=seed();
 s[orderPath].order.items.c.p.nomi='Synthetic';
 s[orderPath].paymeFiscalDetail={receipt_type:0,items:[{title:'Synthetic',price:10000,count:1,code:'00702001001000001',package_code:'123456',vat_percent:12}]};
 return s;
};
const receipt={receipt_id:'1',status_code:0,message:'accepted',terminal_id:'synthetic-terminal',fiscal_sign:'synthetic-sign',qr_code_url:'https://example.test/receipt',date:'20261203120000'};
const resultOf=async(m,method,params,e=live,secret=key)=>(await (await m.worker.fetch(rpc(method,params,secret),e)).json());
test('production statement is authenticated, inclusive, read-only and available while draining',async()=>{
 const m=mock({paymentMarker,seed:seed()});await reserve(m);
 await resultOf(m,'PerformTransaction',{id:invoice.id});
 const d=mock({paymentMarker:{...paymentMarker,state:'draining'},seed:Object.fromEntries(m.docs)});
 const range={from:clock(),to:clock()};
 assert.equal((await resultOf(d,'GetStatement',range,live,'bad')).error.code,-32504);
 assert.equal(d.calls.length,0);
 const r=await resultOf(d,'GetStatement',range);
 assert.equal(r.result.transactions.length,1);
 assert.deepEqual(r.result.transactions[0],{id:invoice.id,time:clock(),amount:10000,account:{order_id:id},create_time:clock(),perform_time:clock(),cancel_time:0,transaction:invoice.id,state:2,reason:null});
 assert.deepEqual((await resultOf(d,'GetStatement',{from:clock()+1,to:clock()+2})).result.transactions,[]);
 assert.equal(d.writes.length,0);
});
test('production statement refuses overflow rather than silently dropping transactions',async()=>{
 const entries=Object.fromEntries(Array.from({length:1001},(_,i)=>{
  const tid='synthetic'+i;
  return ['n99PaymeTransactions/'+tid,{id:tid,time:clock(),amount:10000,order_id:id,create_time:clock(),perform_time:0,cancel_time:0,transaction:tid,state:1,reason:null}];
 }));
 const m=mock({paymentMarker,seed:entries});
 assert.equal((await resultOf(m,'GetStatement',{from:clock(),to:clock()})).error.code,-32400);
 assert.equal(m.writes.length,0);
});
test('fiscal-enabled checkout and reservation refuse missing or changed price detail',async()=>{
 for(const s of [seed(),fiscalSeed()]){
  if(s[orderPath].paymeFiscalDetail)s[orderPath].paymeFiscalDetail.items[0].price=1;
  const m=mock({paymentMarker:fiscalMarker,seed:s});
  assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id}),fiscalEnv)).status,409);
  assert.equal((await resultOf(m,'CreateTransaction',invoice,fiscalEnv)).error.code,-32400);
  assert.equal(m.writes.length,0);assert.equal(m.docs.get(productPath).qoldiq,1);
 }
});
test('production receipt callback is separate from payment and refunds, authenticates and is idempotent',async()=>{
 const m=mock({paymentMarker:fiscalMarker,seed:fiscalSeed()});
 const call=(method,params)=>resultOf(m,method,params,fiscalEnv);
 const p={id:invoice.id,type:'PERFORM',fiscal_data:receipt};
 assert.equal((await call('CheckPerformTransaction',invoice)).result.detail.items[0].price,10000);
 assert.equal((await call('CreateTransaction',invoice)).result.state,1);
 assert.equal((await call('SetFiscalData',p)).error.code,-32602);
 assert.equal((await call('PerformTransaction',{id:invoice.id})).result.state,2);
 const status=async()=>(await (await m.worker.fetch(req('/v1/payme/status',{id}),fiscalEnv)).json());
 assert.deepEqual((await status()).fiscal,{perform:'pending'});
 const count=m.writes.length;
 assert.equal((await resultOf(m,'SetFiscalData',p,fiscalEnv,'bad')).error.code,-32504);
 assert.equal(m.writes.length,count);
 assert.equal((await call('SetFiscalData',p)).result.success,true);
 assert.equal(m.writes.length,count+1);
 assert.equal((await call('SetFiscalData',p)).result.success,true);
 assert.equal(m.writes.length,count+1);
 assert.deepEqual((await status()).fiscal,{perform:'registered'});
 assert.equal((await call('CancelTransaction',{id:invoice.id,reason:5})).result.state,-2);
 assert.deepEqual((await status()).fiscal,{perform:'registered',cancel:'pending'});
 assert.equal((await call('SetFiscalData',{...p,type:'CANCEL',fiscal_data:{...receipt,receipt_id:'2'}})).result.success,true);
 assert.deepEqual((await status()).fiscal,{perform:'registered',cancel:'registered'});
 assert.equal(m.docs.get(productPath).qoldiq,1);
});
test('production fiscal configuration must match the approved marker',async()=>{
 const m=mock({paymentMarker,seed:fiscalSeed()});
 assert.equal((await resultOf(m,'CheckPerformTransaction',invoice,fiscalEnv)).error.code,-32400);
 assert.equal(m.writes.length,0);
});
