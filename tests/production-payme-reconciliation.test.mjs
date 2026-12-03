import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcilePaymeStatements as reconcile} from '../backend/payme-reconciliation.mjs';
const from=1000,to=2000,capturedAt=5000;
const row=(id='txn1',state=2,amount=10000)=>({id,time:1000,amount,account:{order_id:'abcdefghijklmnopqrst'},transaction:id,create_time:1100,perform_time:state===2||state===-2?1200:0,cancel_time:state<0?1300:0,state,reason:state<0?5:null});
const snap=(source,transactions)=>({source,environment:'production',complete:true,merchantId:'a'.repeat(24),from,to,capturedAt,count:transactions.length,transactions});
const run=(a,b)=>reconcile({merchant:snap('merchant',a),provider:snap('provider',b)});
test('equal independently sourced statements include both inclusive time boundaries',()=>{
 const a=[row(),{...row('txn2',1),time:to,create_time:to}];
 const r=run(a,[...a].reverse());assert.equal(r.equal,true);assert.equal(r.matched,2);
 assert.equal(r.amountsTiyin.merchant.paid,'10000');assert.equal(r.amountsTiyin.merchant.pending,'10000');
});
test('missing entries and field differences are separately counted without exposing identifiers',()=>{
 const a=[row('txn1'),row('txn2'),row('txn3')];
 const b=[row('txn1'),{...row('txn2',-2,9000),account:{order_id:'-AAAAAAAAAAAAAAAAAAA'}},row('txn4')];
 const r=run(a,b);assert.equal(r.equal,false);assert.equal(r.matched,1);assert.equal(r.mismatched,1);assert.equal(r.missingInMerchant,1);assert.equal(r.missingInProvider,1);
 for(const f of ['amount','state','order_id','cancel_time','reason'])assert.equal(r.differences[f],1);
 assert.ok(!JSON.stringify(r).includes('txn'));assert.ok(!JSON.stringify(r).includes('abcdefghijklmnopqrst'));
});
test('reject mismatched scope, incomplete snapshots, and duplicate source labels',()=>{
 const a=snap('merchant',[row()]),b=snap('provider',[row()]);
 for(const bad of [{...b,complete:false},{...b,count:0},{...b,source:'merchant'},{...b,environment:'sandbox'},{...b,merchantId:'b'.repeat(24)},{...b,to:2001},{...b,capturedAt:1999}])assert.throws(()=>reconcile({merchant:a,provider:bad}),/invalid-or-incomplete-statement/);
});
test('reject duplicate IDs, bad time, amounts and impossible lifecycle',()=>{
 for(const a of [[row(),row()],[{...row(),time:999}],[row('txn1',2,0)],[{...row(),cancel_time:1}],[{...row('txn1',-2),cancel_time:1100}],[{...row(),perform_time:6000}],[{...row('txn1',1),reason:4}],[{...row(),amount:1.5}],[{...row(),account:{order_id:'bad'}}]])assert.throws(()=>run(a,[]),/invalid-or-incomplete-statement/);
});
test('integer totals stay exact beyond safe-number aggregate and exclude reversed payments from net',()=>{
 const a=[row('txn1',2,Number.MAX_SAFE_INTEGER),row('txn2',2,Number.MAX_SAFE_INTEGER),row('txn3',-2,500),row('txn4',-1,200)];
 const r=run(a,a);assert.equal(r.amountsTiyin.merchant.net,'18014398509481982');assert.equal(r.amountsTiyin.merchant.refunded,'500');assert.equal(r.amountsTiyin.merchant.canceled,'200');
});
test('empty complete statements are comparable; oversized statements are rejected instead of truncated',()=>{
 assert.equal(run([],[]).equal,true);assert.throws(()=>run(Array.from({length:1001},(_,i)=>row('txn'+i)),[]),/invalid-or-incomplete-statement/);
});
