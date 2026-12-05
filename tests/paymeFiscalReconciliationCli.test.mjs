import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,truncateSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const cli=fileURLToPath(new URL('../scripts/reconcile-payme-fiscal.mjs',import.meta.url));
const receipt={receipt_id:1,status_code:0,message:'accepted',terminal_id:'SYNTHETIC',fiscal_sign:'test-private-sign',qr_code_url:'https://example.invalid/private-receipt',date:'20261205110000'};
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'n99-fiscal-cli-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a=join(dir,'merchant.json'),b=join(dir,'provider.json');
 const base={environment:'staging',merchantId:'000000000000000000000001',from:0,to:20,capturedAt:21,complete:true,count:1,transactions:[{id:'private-test-id',time:10,state:2,receipts:{PERFORM:receipt}}]};
 const merchant=structuredClone({...base,source:'merchant'}),provider=structuredClone({...base,source:'provider'});
 const save=()=>{writeFileSync(a,JSON.stringify(merchant));writeFileSync(b,JSON.stringify(provider));};save();
 const run=(args=[a,b])=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:10000});
 return {a,b,merchant,provider,save,run};
}
test('fiscal CLI matches independent receipts, outputs counts only and never modifies inputs',t=>{
 const f=fixture(t),before=[readFileSync(f.a),readFileSync(f.b)],r=f.run();
 assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).readyForReview,true);
 assert.ok(!r.stdout.includes('private'));assert.deepEqual([readFileSync(f.a),readFileSync(f.b)],before);
});
test('fiscal CLI returns nonzero review-needed code on missing or failed receipt',t=>{
 const f=fixture(t);f.provider.transactions[0].receipts={};f.save();
 const r=f.run();assert.equal(r.status,2);assert.equal(JSON.parse(r.stdout).missingProviderReceipts,1);
});
test('fiscal CLI rejects same file, incomplete statement, wrong argument count and missing file without exposing paths',t=>{
 const f=fixture(t);f.provider.complete=false;f.save();
 for(const args of [[f.a,f.a],[f.a,f.b],[],[f.a,f.b+'.missing']]){
  const r=f.run(args);assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(r.stderr.trim(),'FISCAL RECONCILIATION INPUT INVALID OR UNAVAILABLE');
 }
});
test('fiscal CLI rejects oversized and malformed UTF-8 inputs safely',t=>{
 const f=fixture(t);truncateSync(f.b,16*1024*1024+1);assert.equal(f.run().status,1);
 writeFileSync(f.b,Buffer.from([0xc3,0x28]));assert.equal(f.run().status,1);
});
test('fiscal CLI does not certify an empty pair of statements',t=>{
 const f=fixture(t);for(const s of [f.merchant,f.provider]){s.transactions=[];s.count=0;}f.save();
 const r=f.run();assert.equal(r.status,2);assert.equal(JSON.parse(r.stdout).readyForReview,false);
});
