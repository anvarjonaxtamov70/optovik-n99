import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createProductionWorker,productionWriterToken,productionWorkerEnabled} from '../backend/production-worker.mjs';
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
function mock({active=true,admin=false}={}){
 const calls=[],writes=[],docs=new Map();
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
   const p=name.slice(prefix.length+1);
   const v=docs.has(p)?docs.get(p):name===prefix+'/n99Settings/dataset'?{...marker,state:active?'active':'imported-not-active'}:name===prefix+'/n99Admins/'+uid?admin:null;
   return v===null?{missing:name}:{found:{name,fields:{payload:{stringValue:JSON.stringify(v)}}}};
  }));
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

const mid='d'.repeat(24),approval='c'.repeat(32),payKey='P'.repeat(36),testKey='T'.repeat(36);
const paymentEnv={...env,N99_PAYME_MODE:'production',N99_PRODUCTION_PAYME:'enabled',N99_PRODUCTION_PAYME_APPROVAL_ID:approval,N99_PAYME_MERCHANT_ID:mid,N99_PAYME_FISCAL:'disabled',N99_PAYME_RECEIPTS:'disabled',N99_PAYME_PRODUCTION_LOGIN:'Paycom',N99_PAYME_PRODUCTION_KEY:payKey,N99_PAYME_TEST_KEY:testKey,N99_PRODUCTION_PAYME_ADMISSION:'enabled'};
const paymentMarker={...marker,payme:{state:'active',approvalId:approval,merchantId:mid,fiscal:'disabled',receipts:'disabled'}};
const id='abcdefghijklmnopqrst',op='n99Orders/'+id,pp='n99Categories/optika/products/fara';
const orderRequest=(method='payme',oid=id)=>({id:oid,raqam:123456,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov:method,til:'uz',platforma:'ios',items:{optika:{fara:{narxi:100,soni:1}}},summa:100,jami:100,soni:1,yetkazishNarxi:0}});
function paymentMock(options){
 const m=mock(options);
 m.docs.set('n99Settings/dataset',structuredClone(paymentMarker));
 m.docs.set('n99Settings/shop',{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0});
 m.docs.set(pp,{nomi:'Synthetic',narxi:100,qoldiq:2,revision:0});
 return m;
}
function merchantReq(method,params,key=payKey,protocol='https:'){
 return new Request(protocol+'//example.test/v1/payme/merchant',{method:'POST',headers:{Authorization:'Basic '+btoa('Paycom:'+key),'Content-Type':'text/json'},body:JSON.stringify({id:1,method,params})});
}
const payParams={id:'synthetic-tx',time:clock(),amount:10000,account:{order_id:id}};
const callMerchant=async(m,method,params,e=paymentEnv,key=payKey)=>(await m.worker.fetch(merchantReq(method,params,key),e)).json();
test('merchant rejects sandbox key, insecure transport and disabled or reused credentials before network',async()=>{
 const m=paymentMock();
 assert.equal((await m.worker.fetch(merchantReq('CheckTransaction',{id:'x'}),env)).status,404);
 assert.equal((await m.worker.fetch(merchantReq('CheckTransaction',{id:'x'},payKey,'http:'),paymentEnv)).status,404);
 assert.equal((await m.worker.fetch(merchantReq('CheckTransaction',{id:'x'}),{...paymentEnv,N99_PAYME_PRODUCTION_KEY:testKey})).status,404);
 assert.equal((await callMerchant(m,'CheckTransaction',{id:'x'},paymentEnv,testKey)).error.code,-32504);
 assert.equal(m.calls.length,0);
});
test('cash remains usable in configured payment mode and with no payment approval marker',async()=>{
 const m=paymentMock();
 m.docs.set('n99Settings/dataset',marker);
 const r=await m.worker.fetch(req('/v1/orders',orderRequest('naqd')),paymentEnv);
 assert.equal(r.status,200);
 assert.equal(m.docs.get(op).order.tolov,'naqd');
 assert.equal(m.docs.get(pp).qoldiq,2);
});
test('unapproved marker blocks payment creation, checkout and merchant RPC',async()=>{
 const m=paymentMock();
 m.docs.set('n99Settings/dataset',marker);
 assert.equal((await m.worker.fetch(req('/v1/orders',orderRequest()),paymentEnv)).status,409);
 assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id}),paymentEnv)).status,503);
 assert.equal((await callMerchant(m,'CheckPerformTransaction',payParams)).error.code,-32400);
 assert.equal(m.writes.length,0);
});
test('customer creates pending invoice, receives live checkout and can only read their own status',async()=>{
 const m=paymentMock();
 assert.equal((await m.worker.fetch(req('/v1/orders',orderRequest()),paymentEnv)).status,200);
 assert.equal(m.docs.get(op).order.paymentStatus,'pending');
 assert.equal(m.docs.get(pp).qoldiq,2);
 const r=await m.worker.fetch(req('/v1/payme/checkout',{id}),paymentEnv);
 assert.equal(r.status,200);
 const checkout=await r.json();
 assert.equal(atob(checkout.checkoutUrl.slice('https://checkout.paycom.uz/'.length)),'m='+mid+';ac.order_id='+id+';a=10000;l=uz');
 assert.equal((await m.worker.fetch(req('/v1/payme/status',{id}),paymentEnv)).status,200);
 m.docs.get(op).index.uid='other';
 assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id}),paymentEnv)).status,404);
});
test('closing payment admission blocks new orders and links but preserves pending merchant settlement and status',async()=>{
 const m=paymentMock();
 assert.equal((await m.worker.fetch(req('/v1/orders',orderRequest()),paymentEnv)).status,200);
 const paused={...paymentEnv,N99_PRODUCTION_PAYME_ADMISSION:'disabled'};
 assert.equal((await m.worker.fetch(req('/v1/orders',orderRequest('payme','bcdefghijklmnopqrstu')),paused)).status,409);
 assert.equal((await m.worker.fetch(req('/v1/payme/checkout',{id}),paused)).status,409);
 assert.equal((await callMerchant(m,'CheckPerformTransaction',payParams,paused)).result.allow,true);
 assert.equal((await callMerchant(m,'CreateTransaction',payParams,paused)).result.state,1);
 assert.equal((await callMerchant(m,'CreateTransaction',payParams,paused)).result.state,1);
 assert.equal(m.docs.get(pp).qoldiq,1);
 assert.equal((await callMerchant(m,'PerformTransaction',{id:payParams.id},paused)).result.state,2);
 const status=await (await m.worker.fetch(req('/v1/payme/status',{id}),paused)).json();
 assert.equal(status.paymentStatus,'paid');
 assert.equal((await callMerchant(m,'CancelTransaction',{id:payParams.id,reason:5},paused)).result.state,-2);
 assert.equal((await callMerchant(m,'CancelTransaction',{id:payParams.id,reason:5},paused)).result.state,-2);
 assert.equal(m.docs.get(pp).qoldiq,2);
});
test('admin may fulfill paid order but cannot cancel via ordinary business route',async()=>{
 const m=paymentMock({admin:true});
 assert.equal((await m.worker.fetch(req('/v1/orders',orderRequest()),paymentEnv)).status,200);
 assert.equal((await callMerchant(m,'CreateTransaction',payParams)).result.state,1);
 assert.equal((await callMerchant(m,'PerformTransaction',{id:payParams.id})).result.state,2);
 const change=(next)=>m.worker.fetch(req('/v1/transition',{id,uid,expected:'tasdiqlandi',next}),paymentEnv);
 assert.equal((await change('bekor')).status,409);
 assert.equal((await change('tayyor')).status,200);
 assert.equal(m.docs.get(op).order.paymentStatus,'paid');
 assert.equal(m.docs.get(op).order.holat,'tayyor');
 assert.equal(m.docs.get(pp).qoldiq,1);
});
