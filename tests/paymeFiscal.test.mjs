import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFiscalDetail,validateFiscalDetail,validateProductFiscal} from '../backend/payme-fiscal.mjs';
import {executeFirestoreOrder,paths} from '../backend/firestore-orders.mjs';
import {firestorePaymeAtomic} from '../backend/payme-firestore.mjs';
import {createPaymeService} from '../backend/payme-service.mjs';
import {syntheticSeed} from '../backend/firestore-seed.mjs';
import {makeCandidateBackup,verifyCandidateBackup} from '../scripts/firestore-backup-format.mjs';
// Synthetic values ONLY; no fiscal-code approval is implied.
const fiscal={mxik:'00000000000000001',packageCode:'123456',vatPercent:0};
const order={items:{optika:{part:{nomi:'Test part',narxi:1200,soni:2,eskiNarx:1500}}},summa:2400,soni:2,yetkazishNarxi:100,jami:2500};
test('fiscal snapshot uses charged unit price, quantity and delivery exactly once',()=>{
 const products={optika:{part:{fiscal}}};
 const detail=buildFiscalDetail(order,products);
 assert.deepEqual(detail,{receipt_type:0,items:[{title:'Test part',price:120000,count:2,code:fiscal.mxik,package_code:fiscal.packageCode,vat_percent:0}],shipping:{title:'Yetkazib berish',price:10000}});
 assert.equal(validateFiscalDetail(order,detail),detail);
 for(const patch of [{price:150000},{count:1},{code:'bad'},{vat_percent:undefined},{discount:30000}]) {
  const bad=structuredClone(detail);Object.assign(bad.items[0],patch);
  assert.throws(()=>validateFiscalDetail(order,bad));
 }
 assert.throws(()=>buildFiscalDetail(order,{}));
 assert.throws(()=>validateProductFiscal({...fiscal,vatPercent:-1}));
 assert.throws(()=>validateProductFiscal({...fiscal,packageCode:123456}));
 assert.throws(()=>validateFiscalDetail({...order,jami:2501},detail));
});
test('fiscal-required checkout rejects missing metadata, snapshots fiscal fields, and validates backup',async()=>{
 const db=syntheticSeed('admin'),path=paths.product('optika','synthetic-fara'),id='-FISCALAAAAAAAAAAAAA',uid='fiscal-test-buyer',now=1800000000000;
 const run=async fn=>{
  const writes=new Map();
  const tx={get:async p=>structuredClone(db.get(p)??null),getAll:async ps=>ps.map(p=>structuredClone(db.get(p)??null)),set:(p,v)=>writes.set(p,structuredClone(v))};
  const result=await fn(tx);
  for(const [p,v] of writes)db.set(p,v);
  return result;
 };
 const body={id,raqam:123456,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov:'payme',til:'uz',platforma:'ios',items:{optika:{'synthetic-fara':{narxi:100000,soni:1}}},summa:100000,jami:100000,soni:1,yetkazishNarxi:0}};
 const create=()=>executeFirestoreOrder(run,'create',uid,body,now,{paymeEnabled:true,fiscalRequired:true});
 await assert.rejects(create(),/fiscal-data-invalid/);
 assert.equal(db.has(paths.order(id)),false);
 db.set(path,{...db.get(path),fiscal});
 await create();
 const snapshot=db.get(paths.order(id)).paymeFiscalDetail;
 const {readPaymeCheckout}=await import('../backend/payme-checkout.mjs');
 const options={link:true,merchantId:'1234567890abcdef12345678',fiscalRequired:true};
 const checkout=await readPaymeCheckout(run,uid,{id},options);
 assert.equal(checkout.amount,10000000);
 const original=db.get(paths.order(id));
 const invalid={...original};delete invalid.paymeFiscalDetail;
 db.set(paths.order(id),invalid);
 await assert.rejects(readPaymeCheckout(run,uid,{id},options),/fiscal-data-invalid/);
 db.set(paths.order(id),original);

 assert.equal(snapshot.items[0].code,fiscal.mxik);
 // Subsequent catalog edits do not change the immutable snapshot.
 db.set(path,{...db.get(path),fiscal:{...fiscal,mxik:'00000000000000002'}});
 const service=createPaymeService({atomic:firestorePaymeAtomic(run,{fiscalRequired:true}),clock:()=>now+1});
 const params={id:'fiscal-transaction',time:now+1,amount:10000000,account:{order_id:id}};
 assert.deepEqual(await service('CheckPerformTransaction',params),{allow:true,detail:snapshot});
 await service('CreateTransaction',params);
 await service('PerformTransaction',{id:params.id});
 assert.deepEqual(db.get(paths.order(id)).paymeFiscalDetail,snapshot);
 const backup=makeCandidateBackup(db);
 assert.equal(verifyCandidateBackup(backup).paymeTransactions,1);
 backup.documents.find(d=>d.path===paths.order(id)).value.paymeFiscalDetail.items[0].price++;
 assert.throws(()=>verifyCandidateBackup(backup));
});
