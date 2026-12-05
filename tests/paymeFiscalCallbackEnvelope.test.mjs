import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaymeHandler,PaymeError} from '../backend/payme-protocol.mjs';
const auth='Basic '+btoa('Paycom:synthetic-only');
const receipt={receipt_id:121,status_code:0,message:'accepted',terminal_id:'SYNTHETIC',fiscal_sign:'test-sign',qr_code_url:'https://example.invalid/receipt',date:'20261204120000'};
const params={id:'synthetic-transaction',type:'PERFORM',fiscal_data:receipt};
const envelope={method:'SetFiscalData',params};
function fixture(options={}){
 const calls=[];
 const handler=createPaymeHandler({username:'Paycom',key:'synthetic-only',enabled:true,receiptsEnabled:true,service:async(method,p)=>{calls.push({method,p});return {success:true};},...options});
 const call=async(body=envelope,header=auth)=>{
  const response=await handler(new Request('https://example.invalid/v1/payme/merchant',{method:'POST',headers:{Authorization:header},body:JSON.stringify(body)}));
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  return response.json();
 };
 return {calls,call};
}
test('documented callback without RPC id returns only successful result with protected response headers',async()=>{
 const f=fixture();assert.deepEqual(await f.call(),{result:{success:true}});
 assert.deepEqual(f.calls,[{method:'SetFiscalData',p:{...params,fiscal_data:{...receipt,receipt_id:'121'}}}]);
});
test('disabled fiscal callbacks with or without RPC id reject before service access',async()=>{
 const f=fixture({receiptsEnabled:false});
 assert.deepEqual(await f.call(),{error:{code:-32601,message:'Метод не найден'}});
 assert.deepEqual(await f.call({...envelope,id:17}),{error:{code:-32601,message:'Метод не найден'},id:17});
 assert.deepEqual(f.calls,[]);
});
test('wrong credentials and disabled business service never reach fiscal storage',async()=>{
 const f=fixture();assert.equal((await f.call(envelope,'Basic '+btoa('Paycom:wrong'))).error.code,-32504);assert.deepEqual(f.calls,[]);
 const off=fixture({enabled:false});assert.equal((await off.call()).error.code,-32400);assert.deepEqual(off.calls,[]);
});
test('invalid callback envelopes, IDs, receipt types and injected fields do not reach service',async()=>{
 const f=fixture();
 for(const body of [{...envelope,id:'bad'},{...envelope,jsonrpc:'1.0'},{...envelope,params:{...params,id:'__proto__'}},{...envelope,params:{...params,type:'REFUND'}},{...envelope,params:{...params,amount:1}},{...envelope,params:{...params,fiscal_data:{...receipt,amount:1}}},{...envelope,params:{...params,fiscal_data:{...receipt,qr_code_url:'http://example.invalid'}}}]){
  const result=await f.call(body);assert.equal(result.error.code,-32602);assert.equal(typeof result.error.message,'string');assert.ok(!Object.hasOwn(result,'result'));
 }
 assert.deepEqual(f.calls,[]);
});
test('provider receipt-not-found and internal failures expose only fixed fiscal errors',async()=>{
 for(const [err,code] of [[new PaymeError(-32001,'private-id'),-32001],[new Error('private-secret'),-32400]]){
  const f=fixture({service:async()=>{throw err;}});const out=await f.call();
  assert.equal(out.error.code,code);assert.equal(typeof out.error.message,'string');assert.ok(!JSON.stringify(out).includes('private'));assert.ok(!Object.hasOwn(out,'id'));
 }
 const f=fixture({service:async()=>({success:false})});assert.equal((await f.call()).error.code,-32400);
});
test('ordinary Merchant RPC errors retain multilingual response contract',async()=>{
 const f=fixture();const out=await f.call({id:42,method:'Unknown',params:{}});
 assert.equal(out.id,42);assert.equal(out.error.code,-32601);assert.equal(typeof out.error.message.uz,'string');assert.deepEqual(f.calls,[]);
});
