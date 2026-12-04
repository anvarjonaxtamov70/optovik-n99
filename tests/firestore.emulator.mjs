// Functional migration/transaction rehearsal on a disposable local Firestore only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {localFirestoreRunner,isLocalFirestoreHost} from '../backend/firestore-rest.mjs';
import {executeFirestoreOrder,paths} from '../backend/firestore-orders.mjs';
import {mutateFirestoreProduct,saveFirestoreOrderNote,readFirestoreOrder,updateFirestoreDelivery} from '../backend/firestore-admin.mjs';
import {listFirestoreOrders,listFirestoreProducts} from '../backend/firestore-readers.mjs';
import {syntheticDatasetRunner,listBanners,mutateBanner} from '../backend/firestore-isolation.mjs';
import {createFirestoreApi} from '../backend/firestore-api.mjs';
import {planFirestoreImport} from '../backend/firestore-migration.mjs';
import {createOrder,transition} from '../backend/staging-worker.mjs';
const host=process.env.FIRESTORE_EMULATOR_HOST;
if(!isLocalFirestoreHost(host))throw new Error('Local emulator required');
// Local emulator lock release can take 30s per attempt; production deadlines are separate.
const run=(task,options)=>localFirestoreRunner({host,deadline:Date.now()+150000})(task,options);
const uid='synthetic',admin='testadmin',id='-AAAAAAAAAAAAAAAAAAA',now=1800000000000;
const request=(key=id)=>({id:key,raqam:123456,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov:'naqd',til:'uz',platforma:'ios',items:{optika:{fara:{narxi:100,soni:1}}},summa:100,jami:100,soni:1,yetkazishNarxi:0}});
test('local Firestore imports synthetic reserved order and continues fulfillment',async()=>{
 const root={admins:{[admin]:true},tovarlar:{optika:{fara:{nomi:'Synthetic',narxi:100,qoldiq:2,revision:1}}},settings:{shop:{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0}}};
 createOrder(root,uid,request(),now);
 transition(root,admin,{uid,id,expected:'yangi',next:'tasdiqlandi'},now+1);
 const plan=planFirestoreImport(root);
 await run(async tx=>{for(const [path,value] of plan.docs)tx.set(path,value);});
 const product=()=>run(tx=>tx.get(paths.product('optika','fara')));
 assert.equal((await product()).qoldiq,1);
 await executeFirestoreOrder(run,'change',admin,{uid,id,expected:'tasdiqlandi',next:'bekor'},now+2);
 assert.equal((await product()).qoldiq,2);
 const second='-BBBBBBBBBBBBBBBBBBB';
 const submitted=await executeFirestoreOrder(run,'create','second',request(second),now+30001);
 assert.equal(submitted.recovered,false);
 assert.equal((await executeFirestoreOrder(run,'create','second',request(second),now+30002)).recovered,true);
 await executeFirestoreOrder(run,'change',admin,{uid:'second',id:second,expected:'yangi',next:'tasdiqlandi'},now+30003);
 assert.equal((await product()).qoldiq,1);
 assert.equal((await run(tx=>tx.get(paths.order(second)))).index.holat,'tasdiqlandi');
 const current=await product();
 const edit=(actor,action,expectedRevision,patch)=>mutateFirestoreProduct(run,actor,{cat:'optika',id:'fara',action,expectedRevision,patch},now+30004);
 await assert.rejects(edit(admin,'quick',current.revision-1,{qoldiq:10}),/product-conflict/);
 await edit(admin,'quick',current.revision,{narxi:120});
 await edit(admin,'archive',current.revision+1);
 await executeFirestoreOrder(run,'change',admin,{uid:'second',id:second,expected:'tasdiqlandi',next:'bekor'},now+30005);
 assert.equal((await product()).qoldiq,2);
 assert.equal((await product()).archived,true);
 await saveFirestoreOrderNote(run,admin,{uid:'second',id:second,note:'Synthetic'});
 assert.equal((await readFirestoreOrder(run,'second',second)).adminIzoh,undefined);
 assert.equal((await readFirestoreOrder(run,admin,second,'second')).adminIzoh,'Synthetic');
 await updateFirestoreDelivery(run,admin,{courierFee:5000});
 assert.equal((await run(tx=>tx.get(paths.settings))).courierFee,5000);
 const mine=await listFirestoreOrders(run,'second',{limit:1});
 assert.equal(mine.items.length,1);assert.equal(mine.items[0].id,second);
 const first=await listFirestoreOrders(run,admin,{admin:true,limit:1});
 assert.equal(first.items[0].id,second);assert.ok(first.next);
 const next=await listFirestoreOrders(run,admin,{admin:true,limit:1,cursor:first.next});
 assert.equal(next.items[0].id,id);assert.equal(next.next,null);
 assert.equal((await listFirestoreProducts(run)).items.length,0);
 for(const key of ['new-a','new-b'])await mutateFirestoreProduct(run,admin,{cat:'optika',id:key,action:'create',expectedRevision:null,patch:{nomi:'Synthetic',narxi:120,qoldiq:2}},now+30006);
 const catalog=await listFirestoreProducts(run,{limit:1});assert.equal(catalog.items[0].id,'new-a');assert.ok(catalog.next);
 const nextProduct=await listFirestoreProducts(run,{limit:1,cursor:catalog.next});assert.equal(nextProduct.items[0].id,'new-b');assert.equal(nextProduct.next,null);
 const api=createFirestoreApi({enabled:()=>true,authenticate:async req=>req.headers.get('Authorization'),runner:async()=>run,clock:()=>now+60000});
 const call=(path,body,actor='second')=>api.fetch(new Request('https://example.test'+path,{method:'POST',headers:{Authorization:actor,'Content-Type':'application/json'},body:JSON.stringify(body)}),{});
 const page=await call('/v1/catalog/list',{limit:1});assert.equal(page.status,200);assert.equal((await page.json()).items[0].id,'new-a');
 const history=await call('/v1/orders/list',{uid,admin:true});assert.equal(history.status,200);assert.equal((await history.json()).items[0].id,second);
 assert.equal((await call('/v1/admin/orders/list',{})).status,403);
 assert.equal((await call('/v1/admin/product',{cat:'optika',id:'new-a',action:'quick',expectedRevision:1,patch:{narxi:130}},admin)).status,200);
 assert.equal((await run(tx=>tx.get(paths.product('optika','new-a')))).narxi,130);

 await run(async tx=>tx.set(paths.dataset,{kind:'synthetic-only',version:1}));
 const isolated=syntheticDatasetRunner(run);
 const bannerId='-CCCCCCCCCCCCCCCCCCC';
 await mutateBanner(isolated,admin,{id:bannerId,action:'save',banner:{title:{uz:'Test',ru:'Test'},text:{uz:'',ru:''},cta:{uz:'Go',ru:'Go'},link:'catalog',theme:'brand',order:0,active:false}});
 assert.equal((await listBanners(isolated,admin,true)).banners[bannerId].active,false);
 assert.equal(Object.keys((await listBanners(isolated,'second')).banners).length,0);
 await mutateBanner(isolated,admin,{id:bannerId,action:'delete'});
 assert.equal(Object.keys((await listBanners(isolated,admin,true)).banners).length,0);

 // Exercise the candidate dispatch wrapper with a synthetic actor in the local emulator.
 const candidate=createFirestoreApi({enabled:()=>true,authenticate:async req=>req.headers.get('Authorization'),runner:async()=>isolated,clock:()=>now+120000});
 const send=(path,body,actor='candidate-guest')=>candidate.fetch(new Request('https://example.test'+path,{method:'POST',headers:{Authorization:actor,'Content-Type':'application/json'},body:JSON.stringify(body)}),{});
 const quote=await send('/v1/quote',{ids:['optika/new-a']});
 assert.equal(quote.status,200);assert.equal((await quote.json()).products[0].data.narxi,130);
 assert.equal(quote.headers.get('X-N99-Backend'),'firestore-candidate');
 const third='-DDDDDDDDDDDDDDDDDDD';
 const checkout=request(third);
 checkout.order.items={optika:{'new-a':{narxi:130,soni:1}}};checkout.order.summa=130;checkout.order.jami=130;
 const accepted=await send('/v1/orders',checkout);assert.equal(accepted.status,200);assert.equal((await accepted.json()).recovered,false);
 const repeated=await send('/v1/orders',checkout);assert.equal(repeated.status,200);assert.equal((await repeated.json()).recovered,true);
 const profile={name:'Synthetic Guest',phone:'+998900000000',address:'',apartment:'',landmark:''};
 assert.equal((await send('/v1/profile/save',profile)).status,200);
 assert.equal((await run(tx=>tx.get(paths.customer('candidate-guest')))).lastOrderAt,now+120000);
 assert.equal((await (await send('/v1/profile/get',{})).json()).profile.name,'Synthetic Guest');
 assert.equal((await send('/v1/transition',{uid:'candidate-guest',id:third,expected:'yangi',next:'tasdiqlandi'},admin)).status,200);
 assert.equal((await run(tx=>tx.get(paths.product('optika','new-a')))).qoldiq,1);
 assert.equal((await send('/v1/transition',{uid:'candidate-guest',id:third,expected:'tasdiqlandi',next:'bekor'},admin)).status,200);
 assert.equal((await run(tx=>tx.get(paths.product('optika','new-a')))).qoldiq,2);

});

test('read-only isolated snapshot retains dataset guard and cannot commit writes',async()=>{
 const isolated=syntheticDatasetRunner(run);
 const marker=await isolated(tx=>tx.get(paths.dataset),[],{readOnly:true});
 assert.equal(marker.kind,'synthetic-only');
 await assert.rejects(isolated(tx=>tx.set(paths.dataset,{kind:'invalid'}),[],{readOnly:true}),/read-only-transaction/);
 assert.equal((await isolated(tx=>tx.get(paths.dataset),[],{readOnly:true})).kind,'synthetic-only');
});

test('catalog bootstrap returns bounded catalog and public content in one isolated read',async()=>{
 const isolated=syntheticDatasetRunner(run);
 const page=await listFirestoreProducts((task,initial)=>isolated(task,initial,{readOnly:true}),{limit:1,includeContent:true});
 assert.equal(page.items.length,1);assert.equal(page.settings.pickupEnabled,true);assert.deepEqual(page.banners,{});
});

test('parallel confirmations of the last unit cannot oversell; repeated cancellation restores once',async()=>{
 const cat='race',pid='last-unit',a='race-customer-a',b='race-customer-b';
 const first='-EEEEEEEEEEEEEEEEEEE',second='-FFFFFFFFFFFFFFFFFFF';
 const productPath=paths.product(cat,pid);
 await run(async tx=>tx.set(productPath,{nomi:'Synthetic concurrency',narxi:100,qoldiq:1,revision:1,archived:false}));
 const isolated=syntheticDatasetRunner(run);
 const make=id=>{const body=request(id);body.order.items={[cat]:{[pid]:{narxi:100,soni:1}}};return body;};
 const submit=(actor,id)=>executeFirestoreOrder(isolated,'create',actor,make(id),now+180000);
 // Separate customer orders are both legitimate until reservation at confirmation.
 await Promise.all([submit(a,first),submit(b,second)]);
 const change=(uid,id,expected,next)=>executeFirestoreOrder(isolated,'change',admin,{uid,id,expected,next},now+180001);
 const out=await Promise.allSettled([change(a,first,'yangi','tasdiqlandi'),change(b,second,'yangi','tasdiqlandi')]);
 const outcomes=out.map(x=>x.status==='fulfilled'?{status:x.status}:{status:x.status,error:x.reason?.message,code:x.reason?.status,phase:x.reason?.phase});
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1,JSON.stringify(outcomes));
 const rejected=out.find(x=>x.status==='rejected');
 assert.equal(rejected.reason.message,'stock-unavailable');
 const [product,one,two]=await run(tx=>tx.getAll([productPath,paths.order(first),paths.order(second)]));
 assert.equal(product.qoldiq,0);assert.equal(product.revision,2);
 assert.deepEqual([one.index.holat,two.index.holat].sort(),['tasdiqlandi','yangi']);
 const winner=one.index.holat==='tasdiqlandi'?[a,first]:[b,second];
 const loser=one.index.holat==='tasdiqlandi'?[b,second]:[a,first];
 const canceled=await Promise.allSettled([change(...winner,'tasdiqlandi','bekor'),change(...winner,'tasdiqlandi','bekor')]);
 assert.equal(canceled.filter(x=>x.status==='fulfilled').length,2,JSON.stringify(canceled.map(x=>x.status==='fulfilled'?{status:x.status}:{status:x.status,error:x.reason?.message,code:x.reason?.status,phase:x.reason?.phase})));
 const restored=await run(tx=>tx.get(productPath));
 assert.equal(restored.qoldiq,1);assert.equal(restored.revision,3);
 await change(...loser,'yangi','tasdiqlandi');
 assert.equal((await run(tx=>tx.get(productPath))).qoldiq,0);
 await change(...loser,'tasdiqlandi','bekor');
 assert.equal((await run(tx=>tx.get(productPath))).qoldiq,1);
});

test('concurrent identical checkout recovers the same order without a second reservation',async()=>{
 const actor='race-replay',id='-GGGGGGGGGGGGGGGGGGG',cat='race',pid='replay-unit';
 const productPath=paths.product(cat,pid);
 await run(tx=>{tx.set(productPath,{nomi:'Synthetic replay',narxi:100,qoldiq:2,revision:1,archived:false});});
 const isolated=syntheticDatasetRunner(run);
 const body=request(id);body.order.items={[cat]:{[pid]:{narxi:100,soni:1}}};
 const submit=()=>executeFirestoreOrder(isolated,'create',actor,body,now+240000);
 const results=await Promise.all([submit(),submit()]);
 assert.deepEqual(results.map(x=>x.recovered).sort(),[false,true]);
 assert.equal((await run(tx=>tx.get(productPath))).qoldiq,2);
 const confirm=()=>executeFirestoreOrder(isolated,'change',admin,{uid:actor,id,expected:'yangi',next:'tasdiqlandi'},now+240001);
 await Promise.all([confirm(),confirm()]);
 const product=await run(tx=>tx.get(productPath));
 assert.equal(product.qoldiq,1);assert.equal(product.revision,2);
 const orders=await listFirestoreOrders(isolated,actor,{limit:10});
 assert.equal(orders.items.length,1);assert.equal(orders.items[0].id,id);
});

test('encrypted synthetic candidate backup restores into a separate disposable emulator namespace',async()=>{
 const {syntheticSeed}=await import('../backend/firestore-seed.mjs');
 const {documentFields}=await import('../backend/firestore-rest.mjs');
 const {makeCandidateBackup}=await import('../scripts/firestore-backup-format.mjs');
 const {sealBackup,openBackup}=await import('../scripts/backup-crypto.mjs');
 const {randomBytes}=await import('node:crypto');
 const {rehearseCandidate}=await import('../scripts/firestore-backup-rehearse.mjs');
 const seed=syntheticSeed('backup-restore-admin');
 const key=randomBytes(32);
 const original=Buffer.from(JSON.stringify(makeCandidateBackup(seed)));
 const restored=JSON.parse(openBackup(sealBackup(original,key),key).bytes.toString());
 const target='projects/demo-n99-firestore-restore/databases/(default)/documents';
 const base='http://'+host+'/v1/'+target;
 const names=restored.documents.map(d=>target+'/'+d.path);
 const request=async(method,body)=>{
  const res=await fetch(base+':'+method,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  assert.equal(res.status,200);return res.json();
 };
 // Create-only writes: even an accidentally reused local namespace cannot be overwritten.
 await request('commit',{writes:restored.documents.map((d,i)=>({update:{name:names[i],fields:documentFields(d.path,d.value)},currentDocument:{exists:false}}))});
 const rows=await request('batchGet',{documents:names});
 assert.equal(rows.length,names.length);
 const actual=new Map(rows.map(row=>[row.found.name.slice(target.length+1),JSON.parse(row.found.fields.payload.stringValue)]));
 assert.deepEqual(actual,seed);
 const result=await rehearseCandidate(restored,{host});
 assert.equal(result.restored,seed.size??seed.length);
 assert.equal(result.verified,result.restored);
});


test('Payme checkout, atomic ledger, reservation, concurrent buyers and cancellation on actual emulator',async()=>{
 const {firestorePaymeAtomic}=await import('../backend/payme-firestore.mjs');
 const {createPaymeService}=await import('../backend/payme-service.mjs');
 const isolated=syntheticDatasetRunner(run);
 const a='-PAYMEAAAAAAAAAAAAAA',b='-PAYMEBBBBBBBBBBBBBB';
 const actor='payme-test-admin', buyer='payme-test-buyer',buyer2='payme-test-buyer2';
 const product=paths.product('payme-test','item');
 const time=1800000999000;
 await run(async tx=>{
  tx.set(paths.dataset,{kind:'synthetic-only',version:1});
  tx.set(paths.admin(actor),true);
  tx.set(paths.settings,{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0});
  tx.set(product,{nomi:'Payme synthetic',narxi:1200,qoldiq:1,revision:1});
 });
 const make=id=>({id,raqam:234567,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov:'payme',til:'uz',platforma:'ios',items:{'payme-test':{item:{narxi:1200,soni:1}}},summa:1200,jami:1200,soni:1,yetkazishNarxi:0}});
 const get=id=>run(tx=>tx.get(paths.order(id)));
 const stock=async()=>(await run(tx=>tx.get(product))).qoldiq;
 await assert.rejects(executeFirestoreOrder(isolated,'create',buyer,make(a),time),/payment-disabled/);
 await executeFirestoreOrder(isolated,'create',buyer,make(a),time,{paymeEnabled:true});
 await executeFirestoreOrder(isolated,'create',buyer2,make(b),time,{paymeEnabled:true});
 assert.equal((await get(a)).order.paymentStatus,'pending');
 assert.equal(await stock(),1);
 const checkoutApi=createFirestoreApi({enabled:()=>true,paymeEnabled:env=>env.enabled===true,authenticate:async request=>request.headers.get('Authorization'),runner:async()=>isolated,clock:()=>time});
 const checkoutEnv={enabled:true,N99_PAYME_MERCHANT_ID:'1234567890abcdef12345678'};
 const customerCall=(path,body,user=buyer,env=checkoutEnv)=>checkoutApi.fetch(new Request('https://example.test/v1/payme/'+path,{method:'POST',headers:{Authorization:user,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
 const urlResponse=await customerCall('checkout',{id:a});
 assert.equal(urlResponse.status,200);
 const paymentLink=await urlResponse.json();
 assert.equal(new URL(paymentLink.checkoutUrl).origin,'https://test.paycom.uz');
 assert.equal(paymentLink.amount,120000);
 assert.equal((await customerCall('checkout',{id:a},buyer2)).status,404);
 assert.equal((await customerCall('checkout',{id:a,amount:1})).status,400);
 assert.equal((await customerCall('checkout',{id:a},buyer,{enabled:false})).status,409);

 await assert.rejects(executeFirestoreOrder(isolated,'change',actor,{id:a,uid:buyer,expected:'yangi',next:'tasdiqlandi'},time),/payment-transition-blocked/);
 let tick=time;
 const service=createPaymeService({atomic:firestorePaymeAtomic(isolated),clock:()=>tick});
 const makeTx=(id,oid)=>({id,time,amount:120000,account:{order_id:oid}});
 await assert.rejects(service('CheckPerformTransaction',{amount:1,account:{order_id:a}}),{code:-31001});
 const choices=[makeTx('payme-emulator-a',a),makeTx('payme-emulator-b',b)];
 const results=await Promise.allSettled(choices.map(p=>service('CreateTransaction',p)));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 const pos=results.findIndex(x=>x.status==='fulfilled'),p=choices[pos],winner=p.account.order_id,owner=pos===0?buyer:buyer2;
 assert.equal(await stock(),0);
 assert.equal((await get(winner)).order.paymentStatus,'reserved');
 assert.equal((await get(winner)).order.holat,'yangi');
 assert.deepEqual(await service('CreateTransaction',p),results[pos].value);
 await assert.rejects(service('CreateTransaction',{...p,id:'payme-emulator-duplicate'}),{code:-31050});
 assert.equal(await stock(),0);
 assert.equal(await run(tx=>tx.get('n99PaymeTransactions/payme-emulator-duplicate')),null);
 await assert.rejects(executeFirestoreOrder(isolated,'change',owner,{id:winner,uid:owner,expected:'yangi',next:'bekor'},time),/payment-transition-blocked/);
 tick++;
 const paid=await service('PerformTransaction',{id:p.id});
 assert.equal(paid.state,2);assert.deepEqual(await service('PerformTransaction',{id:p.id}),paid);
 assert.equal((await get(winner)).order.paymentStatus,'paid');assert.equal(await stock(),0);
 const paidStatus=await customerCall('status',{id:winner},owner);
 assert.equal(paidStatus.status,200);
 assert.deepEqual(await paidStatus.json(),{id:winner,paymentStatus:'paid',amount:120000,currency:'UZS'});
 assert.equal((await customerCall('checkout',{id:winner},owner)).status,409);

 await assert.rejects(executeFirestoreOrder(isolated,'change',actor,{id:winner,uid:owner,expected:'tasdiqlandi',next:'bekor'},tick),/payment-transition-blocked/);
 tick++;
 const refunded=await service('CancelTransaction',{id:p.id,reason:1});
 assert.equal(refunded.state,-2);assert.equal(await stock(),1);
 assert.deepEqual(await service('CancelTransaction',{id:p.id,reason:2}),refunded);
 assert.equal(await stock(),1);assert.equal((await get(winner)).order.paymentStatus,'refunded');
 const statement=await service('GetStatement',{from:time,to:time});
 assert.equal(statement.transactions.length,1);assert.equal(statement.transactions[0].id,p.id);assert.equal(statement.transactions[0].state,-2);
 const {withPaymeRoute}=await import('../backend/payme-route.mjs');
 const route=withPaymeRoute({fetch:async()=>new Response(null,{status:404})},{runner:async()=>isolated,clock:()=>tick});
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_FIRESTORE_CANDIDATE:'enabled',N99_DATASET:'synthetic-only',N99_PAYME_MODE:'sandbox',N99_PAYME_LOGIN:'Paycom',N99_PAYME_TEST_KEY:'test-only'};
 const invoke=(method,params)=>route.fetch(new Request('https://example.test/v1/payme/merchant',{method:'POST',headers:{Authorization:'Basic '+btoa('Paycom:test-only'),'Content-Type':'text/json'},body:JSON.stringify({method,params,id:99})}),env);
 const httpStatement=await invoke('GetStatement',{from:time,to:time});
 assert.equal(httpStatement.status,200);
 assert.deepEqual(await httpStatement.json(),{result:statement,id:99});
 const httpCheck=await invoke('CheckTransaction',{id:p.id});
 assert.equal((await httpCheck.json()).result.state,-2);
 // The unsuccessful competing order is still pending, and can now reserve the released item.
 const loser=choices[1-pos];
 tick+=100;
 const abandoned={...loser,time:tick};
 await service('CreateTransaction',abandoned);
 assert.equal(await stock(),0);
 const {sweepPaymeReservations}=await import('../backend/payme-expiry.mjs');
 const {PAYME_TIMEOUT_MS}=await import('../backend/payme-service.mjs');
 const sweep=()=>sweepPaymeReservations({runner:async()=>isolated,clock:()=>tick});
 tick+=PAYME_TIMEOUT_MS-1;
 assert.deepEqual(await sweep(),{scanned:0,expired:0,unchanged:0,failed:0});
 tick++;
 assert.deepEqual(await sweep(),{scanned:1,expired:1,unchanged:0,failed:0});
 assert.equal(await stock(),1);
 assert.equal((await get(abandoned.account.order_id)).order.paymentStatus,'canceled');
 const expired=await service('CheckTransaction',{id:abandoned.id});
 assert.equal(expired.state,-1);assert.equal(expired.reason,4);
 assert.deepEqual(await sweep(),{scanned:0,expired:0,unchanged:0,failed:0});
 await assert.rejects(service('PerformTransaction',{id:abandoned.id}),{code:-31008});
 assert.equal(await stock(),1);
 // Restore an encrypted, self-contained financial snapshot to a new local namespace.
 const {makeCandidateBackup}=await import('../scripts/firestore-backup-format.mjs');
 const {sealBackup,openBackup}=await import('../scripts/backup-crypto.mjs');
 const {rehearseCandidate}=await import('../scripts/firestore-backup-rehearse.mjs');
 const {randomBytes}=await import('node:crypto');
 const snapshotPaths=[paths.dataset,paths.settings,paths.banners,product,paths.order(a),paths.order(b),'n99PaymeTransactions/'+p.id,'n99PaymeTransactions/'+abandoned.id];
 const values=await run(tx=>tx.getAll(snapshotPaths));
 const docs=new Map(snapshotPaths.map((path,i)=>[path,values[i]]));
 const snapshot=makeCandidateBackup(docs);
 const key=randomBytes(32);
 try{
  const opened=openBackup(sealBackup(Buffer.from(JSON.stringify(snapshot)),key),key);
  const restored=await rehearseCandidate(JSON.parse(opened.bytes.toString('utf8')),{host:process.env.FIRESTORE_EMULATOR_HOST});
  assert.equal(restored.paymeTransactions,2);assert.equal(restored.verified,snapshotPaths.length);
 }finally{key.fill(0);}
 // A fulfilled paid order must keep its original payment ledger binding after admin writes.
 const third='-PAYMECccccccccccccc',buyer3='payme-test-third';
 tick+=100;
 await executeFirestoreOrder(isolated,'create',buyer3,make(third),tick,{paymeEnabled:true});
 const thirdTx={id:'payme-emulator-fulfill',time:tick,amount:120000,account:{order_id:third}};
 await service('CreateTransaction',thirdTx);
 await service('PerformTransaction',{id:thirdTx.id});
 tick++;
 await executeFirestoreOrder(isolated,'change',actor,{id:third,uid:buyer3,expected:'tasdiqlandi',next:'tayyor'},tick);
 assert.equal((await get(third)).paymeTransaction,thirdTx.id);
 assert.equal((await get(third)).order.paymentStatus,'paid');
 const after=await customerCall('status',{id:third},buyer3);
 assert.equal(after.status,200);
 assert.equal((await after.json()).paymentStatus,'paid');
 await assert.rejects(service('CancelTransaction',{id:thirdTx.id,reason:1}),{code:-31007});
 assert.equal(await stock(),0);




});


test('studio quota reservation is atomic in local Firestore, never invokes provider',async()=>{
 const {reserveStudioAttempt,STUDIO_QUOTA}=await import('../backend/product-studio-quota.mjs');
 const a='studio-admin-a',b='studio-admin-b',at=now+360000;
 await run(tx=>{
  tx.set(paths.dataset,{kind:'synthetic-only',version:1});
  tx.set(paths.admin(a),true);tx.set(paths.admin(b),true);
  for(const k of ['global','admin_'+a,'admin_'+b])tx.set('n99StudioQuota/'+k,{attempts:[]});
 });
 const isolated=syntheticDatasetRunner(run);
 const out=await Promise.allSettled([reserveStudioAttempt(isolated,a,at),reserveStudioAttempt(isolated,b,at)]);
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(out.find(x=>x.status==='rejected').reason.message,'studio-cooldown');
 const [g,aa,bb]=await run(tx=>tx.getAll(['n99StudioQuota/global','n99StudioQuota/admin_'+a,'n99StudioQuota/admin_'+b]));
 assert.deepEqual(g.attempts,[at]);assert.equal(aa.attempts.length+bb.attempts.length,1);
 await assert.rejects(reserveStudioAttempt(isolated,'studio-guest',at+STUDIO_QUOTA.cooldownMs),/forbidden/);
 assert.equal((await reserveStudioAttempt(isolated,a,at+STUDIO_QUOTA.cooldownMs)).remainingGlobal,18);
});

test('RTDB migration rehearsal writes create-only into a separate local namespace and checks exact fields',async()=>{
 const {rehearseRtdb}=await import('../scripts/rtdb-firestore-rehearse.mjs');
 const root={admins:{[admin]:true},tovarlar:{optika:{fara:{nomi:'Synthetic',narxi:100,qoldiq:2,revision:1}}},settings:{shop:{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0},private:{secret:'synthetic'}}};
 createOrder(root,uid,request(),now);
 const report=await rehearseRtdb(root,{host});
 assert.equal(report.orders,1);assert.equal(report.linked,1);
 assert.equal(report.restored,report.documents);assert.equal(report.verified,report.documents);
 assert.equal(report.productionWrites,0);
});

test('fiscal template storage persists independent approvals and immutable history in local Firestore',async()=>{
 const {fiscalStoragePaths:p,readFiscalTemplate,mutateFiscalTemplate}=await import('../backend/firestore-fiscal-templates.mjs');
 const editor='fiscal-editor-test',reviewer='fiscal-reviewer-test',id='fiscal-emulator-template',at=now+400000;
 await run(tx=>{
  tx.set(paths.dataset,{kind:'synthetic-only',version:1});
  tx.set(paths.admin(editor),true);tx.set(paths.admin(reviewer),true);
  tx.set(p.role(editor),{editor:true,reviewer:false});
  tx.set(p.role(reviewer),{editor:false,reviewer:true});
 });
 const data={label:'Synthetic part',sourceRef:'synthetic-catalog-reference',fiscal:{mxik:'00000000000000001',packageCode:'0001',vatPercent:0}};
 const draft=await mutateFiscalTemplate(run,editor,{action:'create',id,expectedRevision:null,data},at);
 assert.equal(draft.template.revision,1);
 const approve={action:'approve',id,expectedRevision:1,approvalRef:'synthetic-review'};
 await assert.rejects(mutateFiscalTemplate(run,editor,approve,at+1),/forbidden/);
 const approved=await mutateFiscalTemplate(run,reviewer,approve,at+1);
 assert.equal(approved.template.state,'approved');
 await assert.rejects(mutateFiscalTemplate(run,reviewer,approve,at+2),/fiscal-template-conflict/);
 assert.deepEqual(await readFiscalTemplate(run,editor,id),approved);
 const history=await run(tx=>tx.getAll([p.history(id,1),p.history(id,2)]));
 assert.equal(history[0].template.state,'draft');assert.equal(history[1].template.state,'approved');
 assert.equal(history[1].actorId,reviewer);
 await run(tx=>tx.set(p.role(reviewer),{editor:false,reviewer:false}));
 await assert.rejects(readFiscalTemplate(run,reviewer,id),/forbidden/);
});

test('fiscal admin API exercises real local Firestore with server-selected roles and pagination',async()=>{
 const {fiscalStoragePaths:p}=await import('../backend/firestore-fiscal-templates.mjs');
 const editor='fiscal-api-editor',reviewer='fiscal-api-reviewer',at=now+450000;
 await run(tx=>{
  tx.set(paths.dataset,{kind:'synthetic-only',version:1});
  tx.set(paths.admin(editor),true);tx.set(paths.admin(reviewer),true);
  tx.set(p.role(editor),{editor:true,reviewer:false});tx.set(p.role(reviewer),{editor:false,reviewer:true});
 });
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_FISCAL_TEMPLATES:'enabled'};
 // The identity stub and runner are restricted to the disposable local test.
 const api=createFirestoreApi({enabled:()=>true,authenticate:async req=>req.headers.get('Authorization'),runner:async()=>syntheticDatasetRunner(run),clock:()=>at});
 const call=(action,body={},actor=editor,e=env)=>api.fetch(new Request('https://example.test/v1/admin/fiscal/'+action,{method:'POST',headers:{Authorization:actor,'Content-Type':'application/json'},body:JSON.stringify(body)}),e);
 const data={label:'Synthetic API part',sourceRef:'synthetic',fiscal:{mxik:'00000000000000001',packageCode:'0001',vatPercent:0}};
 for(const id of ['api-fiscal-a','api-fiscal-b']){
  const created=await call('mutate',{action:'create',id,expectedRevision:null,data});assert.equal(created.status,200);
 }
 assert.equal((await call('list',{},'fiscal-api-guest')).status,403);
 const approve={action:'approve',id:'api-fiscal-a',expectedRevision:1,approvalRef:'synthetic-review'};
 assert.equal((await call('mutate',approve,reviewer)).status,200);
 const first=await call('list',{limit:1});assert.equal(first.status,200);
 const page=await first.json();assert.equal(page.items[0].template.id,'api-fiscal-a');assert.equal(page.next,'api-fiscal-a');
 const second=await call('list',{limit:1,cursor:page.next});assert.equal(second.status,200);assert.equal((await second.json()).items[0].template.id,'api-fiscal-b');
 const past=await call('history',{id:'api-fiscal-a',revision:1});assert.equal(past.status,200);assert.equal((await past.json()).history.template.state,'draft');
 const current=await call('get',{id:'api-fiscal-a'});assert.equal(current.status,200);assert.equal((await current.json()).template.template.state,'approved');
 assert.equal((await call('get',{id:'api-fiscal-a'},editor,{...env,N99_FISCAL_TEMPLATES:'disabled'})).status,404);
});

test('atomic fiscal assignment in local Firestore preserves stock, detects stale preview and deduplicates retries',async()=>{
 const {fiscalStoragePaths:p,mutateFiscalTemplate,assignFiscalTemplate}=await import('../backend/firestore-fiscal-templates.mjs');
 const editor='fiscal-batch-editor',reviewer='fiscal-batch-reviewer',id='fiscal-batch-template',at=now+500000,cat='fiscal-batch-parts';
 const a=paths.product(cat,'a'),b=paths.product(cat,'b');
 const fiscal={mxik:'00000000000000001',packageCode:'0001',vatPercent:0};
 await run(tx=>{
  tx.set(paths.dataset,{kind:'synthetic-only',version:1});
  tx.set(paths.admin(editor),true);tx.set(paths.admin(reviewer),true);
  tx.set(p.role(editor),{editor:true,reviewer:false});tx.set(p.role(reviewer),{editor:false,reviewer:true});
  tx.set(a,{nomi:'Synthetic A',narxi:100,qoldiq:2,revision:1});
  tx.set(b,{nomi:'Synthetic B',narxi:200,qoldiq:0,revision:1});
 });
 await mutateFiscalTemplate(run,editor,{action:'create',id,expectedRevision:null,data:{label:'Synthetic',sourceRef:'synthetic',fiscal}},at);
 await mutateFiscalTemplate(run,reviewer,{action:'approve',id,expectedRevision:1,approvalRef:'synthetic'},at+1);
 const request={templateId:id,expectedTemplateRevision:2,products:[{cat,id:'a',expectedName:'Synthetic A',expectedRevision:1},{cat,id:'b',expectedName:'Synthetic B',expectedRevision:1}]};
 assert.equal((await assignFiscalTemplate(run,editor,request,at+2)).safe,true);
 await mutateFirestoreProduct(run,editor,{action:'quick',cat,id:'b',expectedRevision:1,patch:{narxi:210}},at+3);
 const batch={...request,batchId:'fiscal-emulator-batch'};
 await assert.rejects(assignFiscalTemplate(run,editor,batch,at+4,{apply:true}),/fiscal-assignment-conflict/);
 const blocked=await run(tx=>tx.getAll([a,b,p.batch(batch.batchId)]));
 assert.equal(blocked[0].fiscal,undefined);assert.equal(blocked[1].fiscal,undefined);assert.equal(blocked[2],null);
 const corrected={...batch,products:[request.products[0],{...request.products[1],expectedRevision:2}]};
 const result=await assignFiscalTemplate(run,editor,corrected,at+5,{apply:true});
 assert.equal(result.applied.length,2);
 const committed=await run(tx=>tx.getAll([a,b,p.batch(batch.batchId)]));
 assert.deepEqual(committed[0].fiscal,fiscal);assert.deepEqual(committed[1].fiscal,fiscal);
 assert.equal(committed[0].qoldiq,2);assert.equal(committed[1].qoldiq,0);assert.equal(committed[1].narxi,210);
 assert.equal(committed[0].revision,2);assert.equal(committed[1].revision,3);
 assert.equal(committed[2].actorId,editor);
 assert.equal((await assignFiscalTemplate(run,editor,corrected,at+6,{apply:true})).replayed,true);
 assert.deepEqual(await run(tx=>tx.getAll([a,b,p.batch(batch.batchId)])),committed);
});

test('local fiscal role grants and history survive encrypted create-only restore',async()=>{
 const {fiscalStoragePaths:p,readFiscalRole}=await import('../backend/firestore-fiscal-templates.mjs');
 const {fiscalRolePaths:rp,changeFiscalRole}=await import('../backend/firestore-fiscal-roles.mjs');
 const {syntheticSeed}=await import('../backend/firestore-seed.mjs');
 const {makeCandidateBackup}=await import('../scripts/firestore-backup-format.mjs');
 const {sealBackup,openBackup}=await import('../scripts/backup-crypto.mjs');
 const {rehearseCandidate}=await import('../scripts/firestore-backup-rehearse.mjs');
 const {randomBytes}=await import('node:crypto');
 const manager='fiscal-role-manager-test',target='fiscal-role-target-test',at=now+600000;
 const editor={editor:true,reviewer:false},off={editor:false,reviewer:false};
 await run(tx=>{
  tx.set(paths.dataset,{kind:'synthetic-only',version:1});tx.set(paths.admin(manager),true);tx.set(paths.admin(target),true);tx.set(rp.manager(manager),true);
 });
 await changeFiscalRole(run,manager,{targetUid:target,expectedRevision:0,expectedRole:null,role:editor},at);
 assert.deepEqual(await readFiscalRole(run,target),editor);
 await changeFiscalRole(run,manager,{targetUid:target,expectedRevision:1,expectedRole:editor,role:off},at+1);
 await assert.rejects(readFiscalRole(run,target),/forbidden/);
 await assert.rejects(changeFiscalRole(run,manager,{targetUid:target,expectedRevision:1,expectedRole:editor,role:off},at+2),/fiscal-role-conflict/);
 const selected=[paths.admin(target),rp.manager(manager),p.role(target),rp.control(target),rp.change(target,1),rp.change(target,2)];
 const values=await run(tx=>tx.getAll(selected));
 const docs=syntheticSeed(manager);selected.forEach((k,i)=>docs.set(k,values[i]));
 const snapshot=makeCandidateBackup(docs,new Date(at+100).toISOString()),key=randomBytes(32);
 try{
  const opened=openBackup(sealBackup(Buffer.from(JSON.stringify(snapshot)),key),key);
  const restored=await rehearseCandidate(JSON.parse(opened.bytes.toString('utf8')),{host});
  assert.equal(restored.fiscalRoleChanges,2);assert.equal(restored.fiscalRoles,1);assert.equal(restored.verified,docs.size);
 }finally{key.fill(0);}
});

test('fiscal role manager HTTP flow uses real local transaction and rejects stale permissions',async()=>{
 const {fiscalRolePaths:rp}=await import('../backend/firestore-fiscal-roles.mjs');
 const {fiscalStoragePaths:p}=await import('../backend/firestore-fiscal-templates.mjs');
 const manager='fiscal-http-manager',target='fiscal-http-target',at=now+700000;
 await run(tx=>{
  tx.set(paths.dataset,{kind:'synthetic-only',version:1});tx.set(paths.admin(manager),true);tx.set(paths.admin(target),true);tx.set(rp.manager(manager),true);
 });
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_FISCAL_TEMPLATES:'enabled'};
 const api=createFirestoreApi({enabled:()=>true,authenticate:async req=>req.headers.get('Authorization'),runner:async()=>syntheticDatasetRunner(run),clock:()=>at});
 const call=(route,body={},actor=manager)=>api.fetch(new Request('https://example.test/v1/admin/fiscal/'+route,{method:'POST',headers:{Authorization:actor,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
 const editor={editor:true,reviewer:false},off={editor:false,reviewer:false};
 assert.equal((await call('manager',{},target)).status,403);
 assert.equal((await call('manager')).status,200);
 const before=await (await call('role-target',{targetUid:target})).json();
 assert.equal(before.revision,0);
 const grant={targetUid:target,expectedRevision:before.revision,expectedRole:before.role,role:editor};
 assert.equal((await call('role-change',grant)).status,200);
 assert.equal((await call('role',{},target)).status,200);
 assert.equal((await call('role-change',{...grant,role:off})).status,409);
 assert.equal((await call('role-change',{targetUid:target,expectedRevision:1,expectedRole:editor,role:off})).status,200);
 assert.equal((await call('role',{},target)).status,403);
 assert.deepEqual(await run(tx=>tx.get(p.role(target))),off);
 assert.equal((await run(tx=>tx.get(rp.change(target,2)))).actorId,manager);
});

test('integrated fiscal release rehearsal: manager to template, assignment, merchant payment/refund, callbacks and encrypted restore',async()=>{
 const {fiscalRolePaths:rp}=await import('../backend/firestore-fiscal-roles.mjs');
 const {fiscalStoragePaths:fp}=await import('../backend/firestore-fiscal-templates.mjs');
 const {withPaymeRoute}=await import('../backend/payme-route.mjs');
 const {makeCandidateBackup}=await import('../scripts/firestore-backup-format.mjs');
 const {sealBackup,openBackup}=await import('../scripts/backup-crypto.mjs');
 const {rehearseCandidate}=await import('../scripts/firestore-backup-rehearse.mjs');
 const {randomBytes}=await import('node:crypto');
 const manager='final-fiscal-manager',editor='final-fiscal-editor',reviewer='final-fiscal-reviewer',buyer='final-fiscal-buyer';
 const templateId='final-fiscal-template',batchId='final-fiscal-batch',cat='final-fiscal-parts',pid='part',orderId='F'.repeat(20),tid='final-fiscal-tx';
 const product=paths.product(cat,pid),ledger='n99PaymeTransactions/'+tid;
 let tick=now+800000;
 const baseDocs=new Map([[paths.dataset,{kind:'synthetic-only',version:1}],[paths.settings,{name:'Synthetic final rehearsal',pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0}],[paths.banners,{}],[paths.admin(manager),true],[paths.admin(editor),true],[paths.admin(reviewer),true],[rp.manager(manager),true],[product,{nomi:'Synthetic final part',narxi:1200,qoldiq:2,revision:1,archived:false}]]);
 await run(tx=>{for(const [path,value] of baseDocs)tx.set(path,value);});
 const isolated=syntheticDatasetRunner(run);
 const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_DATASET:'synthetic-only',N99_FIRESTORE_CANDIDATE:'enabled',N99_FISCAL_TEMPLATES:'enabled',N99_PAYME_MODE:'sandbox',N99_PAYME_LOGIN:'Paycom',N99_PAYME_TEST_KEY:'fixture-only',N99_PAYME_MERCHANT_ID:'1234567890abcdef12345678',N99_PAYME_FISCAL:'enabled',N99_PAYME_RECEIPTS:'enabled'};
 const api=createFirestoreApi({enabled:()=>true,paymeEnabled:()=>true,fiscalRequired:()=>true,authenticate:async request=>request.headers.get('Authorization'),runner:async()=>isolated,clock:()=>tick});
 const request=(path,body,actor)=>api.fetch(new Request('https://example.test'+path,{method:'POST',headers:{Authorization:actor,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
 const call=async(path,body,actor)=>{tick++;const response=await request(path,body,actor);assert.equal(response.status,200,path);return response.json();};
 const fiscal=(route,b,actor)=>call('/v1/admin/fiscal/'+route,b,actor);
 for(const [targetUid,role] of [[editor,{editor:true,reviewer:false}],[reviewer,{editor:false,reviewer:true}]]){
  assert.equal((await fiscal('role-change',{targetUid,expectedRevision:0,expectedRole:null,role},manager)).revision,1);
 }
 const data={label:'Synthetic final',sourceRef:'synthetic only',fiscal:{mxik:'00000000000000001',packageCode:'0001',vatPercent:0}};
 const draft=await fiscal('mutate',{action:'create',id:templateId,expectedRevision:null,data},editor);
 assert.equal(draft.template.state,'draft');
 const selection={templateId,expectedTemplateRevision:2,products:[{cat,id:pid,expectedName:'Synthetic final part',expectedRevision:1}]};
 assert.equal((await request('/v1/admin/fiscal/apply',{...selection,batchId},editor)).status,409);
 const approved=await fiscal('mutate',{action:'approve',id:templateId,expectedRevision:1,approvalRef:'synthetic review'},reviewer);
 assert.equal(approved.template.state,'approved');
 assert.equal((await fiscal('preview',selection,editor)).safe,true);
 assert.equal((await fiscal('apply',{...selection,batchId},editor)).applied.length,1);
 assert.equal((await fiscal('apply',{...selection,batchId},editor)).replayed,true);
 const orderBody={id:orderId,raqam:234567,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov:'payme',til:'uz',platforma:'ios',items:{[cat]:{[pid]:{narxi:1200,soni:1}}},summa:1200,jami:1200,soni:1,yetkazishNarxi:0}};
 await call('/v1/orders',orderBody,buyer);
 const checkout=await call('/v1/payme/checkout',{id:orderId},buyer);
 assert.equal(new URL(checkout.checkoutUrl).origin,'https://test.paycom.uz');
 assert.equal(checkout.amount,120000);
 const route=withPaymeRoute(api,{runner:async()=>isolated,clock:()=>tick});
 const rpc=async(method,params)=>{tick++;const response=await route.fetch(new Request('https://example.test/v1/payme/merchant',{method:'POST',headers:{Authorization:'Basic '+btoa('Paycom:fixture-only'),'Content-Type':'text/json'},body:JSON.stringify({method,params,id:9})}),env);assert.equal(response.status,200);return response.json();};
 const check={account:{order_id:orderId},amount:120000};
 const detail=(await rpc('CheckPerformTransaction',check)).result.detail;
 assert.equal(detail.items[0].code,data.fiscal.mxik);assert.equal(detail.items[0].price,120000);
 const create={...check,id:tid,time:tick};
 assert.equal((await rpc('CreateTransaction',create)).result.state,1);
 assert.equal((await rpc('CreateTransaction',create)).result.state,1);
 assert.equal((await run(tx=>tx.get(product))).qoldiq,1);
 assert.equal((await rpc('PerformTransaction',{id:tid})).result.state,2);
 assert.equal((await rpc('PerformTransaction',{id:tid})).result.state,2);
 const receipt={receipt_id:101,status_code:0,message:'accepted',terminal_id:'TEST',fiscal_sign:'synthetic',qr_code_url:'https://example.invalid/receipt',date:'20261204120000'};
 assert.equal((await rpc('SetFiscalData',{id:tid,type:'PERFORM',fiscal_data:receipt})).result.success,true);
 assert.deepEqual((await call('/v1/payme/status',{id:orderId},buyer)).fiscal,{perform:'registered'});
 assert.equal((await rpc('CancelTransaction',{id:tid,reason:1})).result.state,-2);
 assert.equal((await rpc('CancelTransaction',{id:tid,reason:1})).result.state,-2);
 assert.equal((await rpc('SetFiscalData',{id:tid,type:'CANCEL',fiscal_data:{...receipt,receipt_id:102}})).result.success,true);
 const status=await call('/v1/payme/status',{id:orderId},buyer);
 assert.equal(status.paymentStatus,'refunded');assert.deepEqual(status.fiscal,{perform:'registered',cancel:'registered'});
 assert.equal((await run(tx=>tx.get(product))).qoldiq,2);
 const selected=[...baseDocs.keys(),fp.role(editor),fp.role(reviewer),rp.control(editor),rp.control(reviewer),rp.change(editor,1),rp.change(reviewer,1),fp.template(templateId),fp.history(templateId,1),fp.history(templateId,2),fp.batch(batchId),paths.order(orderId),paths.customer(buyer),ledger];
 const values=await run(tx=>tx.getAll(selected));assert.ok(values.every(v=>v!==null));
 const docs=new Map(selected.map((p,i)=>[p,values[i]]));
 const backup=makeCandidateBackup(docs,new Date(tick+1000).toISOString()),key=randomBytes(32);
 try{
  const opened=openBackup(sealBackup(Buffer.from(JSON.stringify(backup)),key),key);
  assert.equal(opened.counts.fiscalAssignments,1);assert.equal(opened.counts.fiscalRoleChanges,2);assert.equal(opened.counts.paymeTransactions,1);
  const restored=await rehearseCandidate(JSON.parse(opened.bytes.toString('utf8')),{host});
  assert.equal(restored.verified,docs.size);
 }finally{key.fill(0);}
});
