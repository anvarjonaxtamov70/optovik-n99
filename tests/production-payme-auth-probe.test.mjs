import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createProductionWorker,productionWorkerEnabled} from '../backend/production-worker.mjs';
import {createPaymeGateway} from '../backend/production-payme-gateway.mjs';

const now=1800000000000,clock=()=>now;
const c=JSON.parse(readFileSync(new URL('../backend/wrangler.production.jsonc',import.meta.url),'utf8'));
const login='synthetic',key='s'.repeat(36);
const env={...c.vars,N99_PRODUCTION_PAYME_AUTH_PROBE:'enabled',N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:String(now+600000),N99_PRODUCTION_PAYME_LOGIN:login,N99_PRODUCTION_PAYME_KEY:key};
const auth='Basic '+btoa(login+':'+key);
const path='/v1/payme/merchant';
const request=({authorization=auth,method='GetStatement',url='https://internal.test'+path,body}={})=>new Request(url,{method:'POST',headers:{Authorization:authorization,'Content-Type':'application/json'},body:body??JSON.stringify({id:1,method,params:{}})});
function setup(){
 let calls=0;
 const worker=createProductionWorker({clock,fetcher:async()=>{calls++;throw Error('network forbidden');}});
 return {worker,count:()=>calls};
}
test('credential probe default is off and cannot activate payment or customer APIs',async()=>{
 const {worker,count}=setup();
 assert.equal(c.vars.N99_PRODUCTION_PAYME_AUTH_PROBE,'disabled');
 assert.equal(c.vars.N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL,'');
 assert.equal((await worker.fetch(request(),{...env,N99_PRODUCTION_PAYME_AUTH_PROBE:'disabled'})).status,404);
 assert.equal(productionWorkerEnabled(env),false);
 assert.equal((await worker.fetch(new Request('https://internal.test/'),env)).status,200);
 assert.equal((await (await worker.fetch(new Request('https://internal.test/'),env)).json()).paymentConfigured,false);
 for(const route of ['/v1/orders','/v1/payme/checkout','/v1/payme/status']){
  assert.notEqual((await worker.fetch(request({url:'https://internal.test'+route}),env)).status,200);
 }
 await worker.scheduled({},env);assert.equal(count(),0);
});
test('correct credentials yield deliberate unavailable and incorrect credentials yield unauthorized; no method can succeed',async()=>{
 const {worker,count}=setup();
 for(const method of ['CheckPerformTransaction','CreateTransaction','PerformTransaction','CancelTransaction','CheckTransaction','GetStatement','SetFiscalData','Unknown']){
  for(const [authorization,code] of [[auth,-32400],['Basic '+btoa(login+':wrong'),-32504]]){
   const res=await worker.fetch(request({authorization,method}),env);
   assert.equal(res.status,200);const b=await res.json();
   assert.equal(b.id,1);assert.equal(b.error.code,code);assert.equal(b.result,undefined);
  }
 }
 assert.equal(count(),0);
});
test('probe rejects expired, excessive, missing deadlines, wrong target, bad credentials config and any enabled production flag',async()=>{
 const {worker,count}=setup();
 const disabled=Object.entries(c.vars).filter(([k,v])=>v==='disabled'&&k!=='N99_PRODUCTION_PAYME_AUTH_PROBE').map(([k])=>k);
 for(const e of [{...env,N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:String(now)},{...env,N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:String(now+900001)},{...env,N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:''},{...env,FIREBASE_PROJECT_ID:'staging'},{...env,N99_DATASET:'staging'},{...env,N99_PRODUCTION_PREFLIGHT_TOKEN:'present'},{...env,N99_PRODUCTION_PAYME_KEY:'bad'},{...env,N99_PAYME_TEST_KEY:key},{...env,N99_PRODUCTION_PAYME_LOGIN:'bad:login'},...disabled.map(k=>({...env,[k]:'enabled'})),...disabled.map(k=>({...env,[k]:undefined}))]){
  assert.equal((await worker.fetch(request(),e)).status,404);
 }
 for(const url of ['http://internal.test'+path,'https://public.test'+path,'https://internal.test'+path+'?foo=1'])assert.equal((await worker.fetch(request({url}),env)).status,404);
 assert.equal((await worker.fetch(new Request('https://internal.test/internal/preflight'),env)).status,404);
 assert.equal(count(),0);
});
test('gateway keeps IP and forward guards for the auth-only Worker; end-to-end no network',async()=>{
 const {worker,count}=setup(),gateway=createPaymeGateway();
 const gatewayEnv={N99_PAYME_GATEWAY_FORWARD:'enabled',PRODUCTION:{fetch:r=>worker.fetch(r,env)}};
 const req=(ip,authorization=auth)=>new Request('https://optovik-n99-payme-gateway.anvarjonaxtamov.workers.dev'+path,{method:'POST',headers:{Authorization:authorization,'CF-Connecting-IP':ip,'X-Forwarded-For':'185.234.113.1','Content-Type':'application/json'},body:JSON.stringify({id:1,method:'GetStatement',params:{from:0,to:0}})});
 assert.equal((await gateway.fetch(req('185.234.113.1'),{...gatewayEnv,N99_PAYME_GATEWAY_FORWARD:'disabled'})).status,404);
 assert.equal((await gateway.fetch(req('1.1.1.1'),gatewayEnv)).status,403);
 assert.equal((await (await gateway.fetch(req('185.234.113.1'),gatewayEnv)).json()).error.code,-32400);
 assert.equal((await (await gateway.fetch(req('185.234.113.1','Basic '+btoa(login+':wrong')),gatewayEnv)).json()).error.code,-32504);
 assert.equal(count(),0);
});
