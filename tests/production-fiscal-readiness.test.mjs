import test from 'node:test';
import assert from 'node:assert/strict';
import {auditFiscalCatalog} from '../backend/payme-fiscal-audit.mjs';
import {readPaymeCheckout} from '../backend/payme-checkout.mjs';
import {mergeFiscalReceipt} from '../backend/payme-receipts.mjs';
const fiscal={mxik:'00702001001000001',packageCode:'123456',vatPercent:12};
test('catalog audit counts missing and invalid active records, even with no stock',()=>{
 const root={tovarlar:{c:{p:{fiscal,qoldiq:0},q:{qoldiq:1},r:{fiscal:{...fiscal,mxik:'bad'}},s:{archived:true},t:{fiscal}}}};
 const before=JSON.stringify(root);
 assert.deepEqual(auditFiscalCatalog(root),{products:5,archived:1,active:4,valid:2,missing:1,invalid:1,distinctMxik:1,formatReady:false});
 assert.equal(JSON.stringify(root),before);
});
test('valid syntax is counted without returning actual product or fiscal identifiers',()=>{
 const r=auditFiscalCatalog({tovarlar:{privateCategory:{privateProduct:{fiscal},q:{fiscal:{...fiscal,mxik:'00000000000000002'}}}}});
 assert.equal(r.formatReady,true);assert.equal(r.distinctMxik,2);
 assert.ok(!JSON.stringify(r).includes(fiscal.mxik));assert.ok(!JSON.stringify(r).includes('private'));
});
test('empty or archived-only catalog is not ready; malformed input is rejected',()=>{
 assert.equal(auditFiscalCatalog({tovarlar:{}}).formatReady,false);
 assert.equal(auditFiscalCatalog({tovarlar:{c:{p:{archived:true}}}}).formatReady,false);
 for(const root of [{},{tovarlar:[]},{tovarlar:{c:null}},{tovarlar:{c:{p:{archived:'true'}}}}])assert.throws(()=>auditFiscalCatalog(root),/invalid-fiscal-catalog/);
});
const id='abcdefghijklmnopqrst',uid='synthetic-user',tid='txn1';
const ledger={id:tid,order_id:id,amount:10000,state:2};
const receipt={receipt_id:'1',status_code:0,message:'accepted',terminal_id:'synthetic-terminal',fiscal_sign:'synthetic-sign',qr_code_url:'https://example.test/receipt',date:'20261203120000'};
function status({state=2,fiscalRequired=true,detail=false,stored=ledger,actor=uid}={}){
 const statuses={1:'reserved',2:'paid','-1':'canceled','-2':'refunded'};
 const holat=state===1?'yangi':state===2?'tasdiqlandi':'bekor';
 const entry={index:{uid,jami:100,holat},order:{tolov:'payme',jami:100,holat,zaxira:state>0,paymentStatus:statuses[state]},paymeTransaction:tid,...(detail?{paymeFiscalDetail:{}}:{})};
 const run=async(fn)=>fn({get:async path=>{assert.equal(path,'n99PaymeTransactions/'+tid);return {...stored,state};}},[entry]);
 return readPaymeCheckout(run,actor,{id},{fiscalRequired});
}
test('paid and refunded orders report pending fiscal receipts even before callbacks',async()=>{
 assert.deepEqual((await status()).fiscal,{perform:'pending'});
 assert.deepEqual((await status({state:-2})).fiscal,{perform:'pending',cancel:'pending'});
 assert.equal((await status({state:1})).fiscal,undefined);
 assert.equal((await status({state:-1})).fiscal,undefined);
 assert.equal((await status({fiscalRequired:false})).fiscal,undefined);
 assert.deepEqual((await status({fiscalRequired:false,detail:true})).fiscal,{perform:'pending'});
});
test('fiscal failure does not change payment status and successful callback cannot be replaced',async()=>{
 const failed=mergeFiscalReceipt(ledger,'PERFORM',{receipt_id:'1',status_code:7,message:'synthetic failure'});
 const a=await status({stored:failed});assert.equal(a.paymentStatus,'paid');assert.deepEqual(a.fiscal,{perform:'failed'});
 const success=mergeFiscalReceipt(failed,'PERFORM',receipt);
 assert.deepEqual((await status({stored:success})).fiscal,{perform:'registered'});
 assert.equal(mergeFiscalReceipt(success,'PERFORM',receipt),success);
 assert.throws(()=>mergeFiscalReceipt(success,'PERFORM',{...receipt,receipt_id:'2'}));
 await assert.rejects(status({stored:success,actor:'another-user'}),{status:404});
});
test('refund receipt is independent of payment receipt and no raw receipt metadata is exposed',async()=>{
 const refunded={...mergeFiscalReceipt(ledger,'PERFORM',receipt),state:-2};
 const both=mergeFiscalReceipt(refunded,'CANCEL',{...receipt,receipt_id:'2'});
 assert.deepEqual((await status({state:-2,stored:refunded})).fiscal,{perform:'registered',cancel:'pending'});
 const result=await status({state:-2,stored:both});
 assert.equal(result.paymentStatus,'refunded');assert.deepEqual(result.fiscal,{perform:'registered',cancel:'registered'});
 assert.ok(!JSON.stringify(result).includes('synthetic-sign'));assert.ok(!JSON.stringify(result).includes('example.test'));
});
