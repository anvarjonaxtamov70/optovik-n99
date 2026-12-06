import test from 'node:test';
import assert from 'node:assert/strict';
import {syntheticSeed} from '../backend/firestore-seed.mjs';
import {paths,executeFirestoreOrder} from '../backend/firestore-orders.mjs';
import {firestorePaymeAtomic} from '../backend/payme-firestore.mjs';
import {createPaymeService,PAYME_TIMEOUT_MS} from '../backend/payme-service.mjs';
import {readPaymeCheckout} from '../backend/payme-checkout.mjs';
import {makeCandidateBackup,verifyCandidateBackup} from '../scripts/firestore-backup-format.mjs';
const start=1800000000000,id='-FISCALAAAAAAAAAAAAA',uid='synthetic-buyer',tid='fiscal-audit-tx';
const op=paths.order(id),pp=paths.product('optika','synthetic-fara'),lp='n99PaymeTransactions/'+tid;
const fiscal={mxik:'00000000000000001',packageCode:'0001',vatPercent:0};
const receipt={receipt_id:121,status_code:0,message:'accepted',terminal_id:'SYNTHETIC',fiscal_sign:'test-sign',qr_code_url:'https://example.invalid/receipt',date:'20261204120000'};
async function fixture(){
 const db=syntheticSeed('admin');db.set(pp,{...db.get(pp),fiscal});
 let now=start;
 const run=async(fn,initial=[])=>{
  const writes=new Map();
  const get=async p=>{assert.equal(writes.size,0);return structuredClone(db.get(p)??null);};
  const result=await fn({get,getAll:ps=>Promise.all(ps.map(get)),set:(p,v)=>writes.set(p,structuredClone(v))},await Promise.all(initial.map(get)));
  for(const [p,v] of writes)db.set(p,v);
  return result;
 };
 await executeFirestoreOrder(run,'create',uid,{id,raqam:123456,order:{mijoz:{ism:'Synthetic',telefon:'+998900000000'},yetkazish:{turi:'olib'},tolov:'payme',til:'uz',platforma:'ios',items:{optika:{'synthetic-fara':{narxi:100000,soni:1}}},summa:100000,jami:100000,soni:1,yetkazishNarxi:0}},start,{paymeEnabled:true,fiscalRequired:true});
 const service=createPaymeService({atomic:firestorePaymeAtomic(run,{fiscalRequired:true}),clock:()=>now});
 now=start+1;
 await service('CreateTransaction',{id:tid,time:now,amount:10000000,account:{order_id:id}});
 const perform=()=>service('PerformTransaction',{id:tid});
 const cancel=()=>service('CancelTransaction',{id:tid,reason:1});
 const callback=(type,data=receipt)=>service('SetFiscalData',{id:tid,type,fiscal_data:data});
 return {db,run,perform,cancel,callback,service,setNow:v=>{now=v;}};
}
test('receipt callbacks verify linked order and amount and preserve stock on mismatch',async()=>{
 const f=await fixture();await f.perform();
 const original=structuredClone(f.db.get(op));
 for(const entry of [null,{...original,paymeTransaction:'another-tx'},{...original,index:{...original.index,jami:1}},{...original,order:{...original.order,paymentStatus:'reserved'}},{...original,paymeFiscalDetail:{}}]){
  if(entry===null)f.db.delete(op);else f.db.set(op,entry);
  const before=structuredClone(f.db);
  await assert.rejects(f.callback('PERFORM'),{code:-32400});assert.deepEqual(f.db,before);
 }
 f.db.set(op,original);
 assert.deepEqual(await f.callback('PERFORM'),{success:true});
 const before=structuredClone(f.db);await f.callback('PERFORM');assert.deepEqual(f.db,before);
 f.db.get(lp).amount++;
 const corrupt=structuredClone(f.db);await assert.rejects(f.callback('PERFORM'),{code:-32400});assert.deepEqual(f.db,corrupt);
});
test('refund and reservation expiry reject mismatched ledger amount without inventory writes',async()=>{
 for(const mode of ['reserved','paid','expiry']){
  const f=await fixture();if(mode==='paid')await f.perform();
  f.db.get(lp).amount++;
  if(mode==='expiry')f.setNow(start+1+PAYME_TIMEOUT_MS);
  const before=structuredClone(f.db);
  await assert.rejects(mode==='expiry'?f.service('CheckTransaction',{id:tid}):f.cancel(),{code:-32400});assert.deepEqual(f.db,before);
 }
});
test('clock rollback cannot perform or cancel a transaction before its prior timestamp',async()=>{
 const f=await fixture();f.setNow(start);
 let before=structuredClone(f.db);
 await assert.rejects(f.perform(),{code:-32400});await assert.rejects(f.cancel(),{code:-32400});assert.deepEqual(f.db,before);
 f.setNow(start+10);await f.perform();f.setNow(start+5);before=structuredClone(f.db);
 await assert.rejects(f.cancel(),{code:-32400});assert.deepEqual(f.db,before);
});
test('paid refund accepts separate receipts out of order and rejects same receipt reuse',async()=>{
 const f=await fixture();await f.perform();await f.cancel();
 assert.equal(f.db.get(pp).qoldiq,6);
 await f.callback('CANCEL',{...receipt,receipt_id:122});
 const before=structuredClone(f.db);
 await assert.rejects(f.callback('PERFORM',{...receipt,receipt_id:122}),{code:-32602});assert.deepEqual(f.db,before);
 await f.callback('PERFORM');
 assert.deepEqual((await readPaymeCheckout(f.run,uid,{id},{fiscalRequired:true})).fiscal,{perform:'registered',cancel:'registered'});
 const after=structuredClone(f.db);
 await f.cancel();await f.callback('CANCEL',{...receipt,receipt_id:122});assert.deepEqual(f.db,after);
 const backup=makeCandidateBackup(f.db,new Date(start+100).toISOString());
 assert.equal(verifyCandidateBackup(backup).paymeTransactions,1);
 backup.documents.find(d=>d.path===lp).value.fiscal.cancel_data.receipt_id='121';
 assert.throws(()=>verifyCandidateBackup(backup));
});
test('unpaid canceled order cannot receive a sale or refund fiscal receipt',async()=>{
 const f=await fixture();await f.cancel();const before=structuredClone(f.db);
 for(const type of ['PERFORM','CANCEL'])await assert.rejects(f.callback(type),{code:-32602});
 assert.deepEqual(f.db,before);
});

test('required fiscal callback fails closed if immutable snapshot is missing',async()=>{
 const f=await fixture();await f.perform();
 const original=structuredClone(f.db.get(op)),missing={...original};delete missing.paymeFiscalDetail;f.db.set(op,missing);
 const before=structuredClone(f.db);
 await assert.rejects(f.callback('PERFORM'),{code:-32400});assert.deepEqual(f.db,before);
 f.db.set(op,original);assert.deepEqual(await f.callback('PERFORM'),{success:true});
});
