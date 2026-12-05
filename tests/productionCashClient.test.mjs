import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {productionBackendEnabled,PRODUCTION_BUSINESS_ORIGIN} from '../src/domain/productionBackend.ts';
import {createFirestoreApi} from '../backend/firestore-api.mjs';
import {createBusinessGateway,BUSINESS_HOST,BUSINESS_ROUTES} from '../backend/production-business-gateway.mjs';
const good=['firestore-production','production','optovikn99',undefined,'enabled',PRODUCTION_BUSINESS_ORIGIN];
test('production client requires exact project, mode, explicit opt-in and owned planned origin',()=>{
 assert.equal(productionBackendEnabled(...good),true);
 assert.equal(productionBackendEnabled('firestore-candidate','staging','optovik-n99-staging',undefined,'enabled',PRODUCTION_BUSINESS_ORIGIN),false);
 for(const [i,v] of [[1,'staging'],[2,'other'],[3,'localhost'],[4,undefined],[5,'https://example.invalid']]){const a=[...good];a[i]=v;assert.throws(()=>productionBackendEnabled(...a));}
 assert.equal(PRODUCTION_BUSINESS_ORIGIN,'https://'+BUSINESS_HOST);
});
const auth='Bearer synthetic.jwt.signature';
function fixture(enabled=true,upstreamStatus=200,backend='firestore-production'){
 const calls=[];const gateway=createBusinessGateway();
 const env={N99_BUSINESS_GATEWAY_FORWARD:enabled?'enabled':'disabled',PRODUCTION:{fetch:async req=>{calls.push({url:req.url,method:req.method,auth:req.headers.get('Authorization'),cookie:req.headers.get('Cookie'),body:await req.json(),redirect:req.redirect});return Response.json({ok:true},{status:upstreamStatus,headers:{'X-N99-Backend':backend,'Set-Cookie':'private=1'}});}}};
 const run=(path='/v1/quote',body={},options={})=>gateway.fetch(new Request('https://'+BUSINESS_HOST+path,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json',Cookie:'private=1',Origin:'https://optovikn99.web.app'},body:JSON.stringify(body),...options}),env);
 return {calls,run};
}
test('cash gateway forwards only expected data to private worker and filters upstream headers',async()=>{
 const f=fixture();const res=await f.run('/v1/orders',{order:{tolov:'naqd'}});
 assert.equal(res.status,200);assert.equal(res.headers.get('X-N99-Backend'),'firestore-production');assert.equal(res.headers.get('Access-Control-Allow-Origin'),'https://optovikn99.web.app');assert.equal(res.headers.get('Set-Cookie'),null);
 assert.deepEqual(f.calls,[{url:'https://internal.test/v1/orders',method:'POST',auth,cookie:null,body:{order:{tolov:'naqd'}},redirect:'error'}]);
});
test('disabled ingress, internal and Payme routes, noncash orders and wrong origin never reach backend',async()=>{
 const f=fixture();for(const path of ['/','/v1/payme/merchant','/v1/payme/status','/v1/admin/fiscal/list','/v1/quote?x=1'])assert.equal((await f.run(path)).status,404);
 assert.equal((await f.run('/v1/orders',{order:{tolov:'payme'}})).status,400);
 assert.equal((await f.run('/v1/quote',{}, {headers:{Origin:'https://example.invalid'}})).status,403);
 assert.equal((await f.run('/v1/quote',{}, {headers:{'Content-Type':'application/json'}})).status,401);
 assert.equal((await f.run('/v1/admin/product',{patch:{fiscal:null}})).status,403);
 assert.equal(f.calls.length,0);const off=fixture(false);assert.equal((await off.run()).status,404);assert.equal(off.calls.length,0);
});
test('bounded request, preflight and wrong upstream identity fail closed',async()=>{
 const f=fixture();assert.equal((await f.run('/v1/quote',{x:'x'.repeat(33000)})).status,400);
 const pre=await f.run('/v1/quote',{}, {method:'OPTIONS',body:undefined,headers:{Origin:'https://optovikn99.firebaseapp.com','Access-Control-Request-Method':'POST'}});
 assert.equal(pre.status,204);assert.equal(f.calls.length,0);
 assert.equal((await fixture(true,200,'firestore-candidate').run()).status,503);
});
test('gateway config is private, disabled and cannot expose payment or diagnostic routes',()=>{
 const c=JSON.parse(readFileSync(new URL('../backend/wrangler.business-gateway.jsonc',import.meta.url),'utf8'));
 assert.equal(c.workers_dev,false);assert.equal(c.preview_urls,false);assert.equal(c.routes,undefined);assert.equal(c.vars.N99_BUSINESS_GATEWAY_FORWARD,'disabled');assert.equal(c.vars.N99_BUSINESS_PAYME_FORWARD,'disabled');assert.deepEqual(c.services,[{binding:'PRODUCTION',service:'optovik-n99-production'}]);
 assert.equal(BUSINESS_ROUTES.length,19);assert.ok(BUSINESS_ROUTES.every(x=>!x.includes('payme')&&!x.includes('fiscal')));
});

test('private production API rejects direct fiscal edits before transaction writes',async()=>{
 let calls=0;const api=createFirestoreApi({production:true,enabled:()=>true,authenticate:async()=> 'synthetic-admin',runner:async()=>async()=>{calls++;throw Error('unexpected write');}});
 for(const fiscal of [null,{mxik:'00000000000000001',packageCode:'1',vatPercent:0}]){
  const response=await api.fetch(new Request('https://internal.test/v1/admin/product',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'edit',cat:'synthetic',id:'synthetic',expectedRevision:1,patch:{fiscal}})}),{});
  assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:'fiscal-direct-edit-disabled'});
 }
 assert.equal(calls,0);
});
