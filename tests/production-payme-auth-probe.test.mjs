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

test('diagnostics report only fixed guard labels; external replies remain identical and no network is reached',async()=>{
 const phases=[];let calls=0;
 const worker=createProductionWorker({clock,probeDiagnostic:p=>phases.push(p),fetcher:async()=>{calls++;throw Error('network forbidden');}});
 const cases=[
  ['dataset',{...env,N99_DATASET:'staging'},request()],
  ['business-flags',{...env,N99_PRODUCTION_WRITES:'enabled'},request()],
  ['preflight-token',{...env,N99_PRODUCTION_PREFLIGHT_TOKEN:'synthetic-sensitive'},request()],
  ['deadline-format',{...env,N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:''},request()],
  ['deadline-window',{...env,N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:String(now)},request()],
  ['deadline-window',{...env,N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:String(now+900001)},request()],
  ['login-format',{...env,N99_PRODUCTION_PAYME_LOGIN:'invalid:synthetic'},request()],
  ['key-format',{...env,N99_PRODUCTION_PAYME_KEY:'synthetic-sensitive'},request()],
  ['sandbox-key-conflict',{...env,N99_PAYME_TEST_KEY:key},request()],
  ['request-shape',env,request({url:'https://internal.test'+path+'?private=synthetic'})],
  ['request-origin',env,request({url:'https://other.test'+path})]
 ];
 for(const [phase,e,req] of cases){
  const res=await worker.fetch(req,e);
  assert.equal(res.status,404);assert.deepEqual(await res.json(),{error:'not-found'});
  assert.equal(phases.at(-1),phase);
 }
 const res=await worker.fetch(request(),env);
 assert.equal((await res.json()).error.code,-32400);
 assert.deepEqual(phases,[...cases.map(c=>c[0]),'ready']);
 const before=phases.length;
 assert.equal((await worker.fetch(request(),{...env,N99_PRODUCTION_PAYME_AUTH_PROBE:'disabled'})).status,404);
 assert.equal(phases.length,before);assert.equal(calls,0);
});
test('diagnostic failure keeps probe closed',async()=>{
 const worker=createProductionWorker({clock,probeDiagnostic:()=>{throw Error('logging failed');},fetcher:async()=>{throw Error('network forbidden');}});
 const res=await worker.fetch(request(),env);
 assert.equal(res.status,404);assert.deepEqual(await res.json(),{error:'not-found'});
});

test('private status reports configuration booleans even when probe is off, with no credential material or network',async()=>{
 const {worker,count}=setup();
 const url='https://internal.test/internal/payme-auth-status';
 const off={...env,N99_PRODUCTION_PAYME_AUTH_PROBE:'disabled',N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL:''};
 const res=await worker.fetch(new Request(url),off);
 assert.equal(res.status,200);assert.equal(res.headers.get('Cache-Control'),'no-store');
 assert.deepEqual(await res.json(),{diagnostic:'payme-auth-status-v1',probeEnabled:false,deadlineFormat:false,deadlineValid:false,loginFormat:true,keyFormat:true,sandboxKeyConflict:false,businessDisabled:true});
 const active=await (await worker.fetch(new Request(url),env)).json();
 assert.equal(active.probeEnabled,true);assert.equal(active.deadlineValid,true);
 const malformed=await (await worker.fetch(new Request(url),{...off,N99_PRODUCTION_PAYME_KEY:'private-value',N99_PRODUCTION_PAYME_LOGIN:'bad:login'})).json();
 assert.equal(malformed.keyFormat,false);assert.equal(malformed.loginFormat,false);
 const conflict=await (await worker.fetch(new Request(url),{...off,N99_PAYME_TEST_KEY:key})).json();
 assert.equal(conflict.sandboxKeyConflict,true);assert.equal(count(),0);
});
test('private status is blocked outside the trusted origin and with any live flag or preflight token',async()=>{
 const {worker,count}=setup();
 const url='https://internal.test/internal/payme-auth-status';
 for(const req of [new Request(url+'?x=1'),new Request(url,{method:'POST'}),new Request(url,{headers:{Authorization:'Basic synthetic'}}),new Request(url.replace('https:','http:')),new Request(url.replace('internal.test','external.test'))]){
  assert.equal((await worker.fetch(req,env)).status,404);
 }
 for(const e of [{...env,N99_PRODUCTION_PREFLIGHT_TOKEN:'set'},{...env,N99_DATASET:'staging'},{...env,FIREBASE_PROJECT_ID:'staging'},{...env,N99_PRODUCTION_PAYME_AUTH_PROBE:'invalid'},...Object.entries(c.vars).filter(([k,v])=>v==='disabled'&&k!=='N99_PRODUCTION_PAYME_AUTH_PROBE').map(([k])=>({...env,[k]:'enabled'}))]){
  assert.equal((await worker.fetch(new Request(url),e)).status,404);
 }
 const gateway=createPaymeGateway();
 let forwarded=0;
 const res=await gateway.fetch(new Request('https://optovik-n99-payme-gateway.anvarjonaxtamov.workers.dev/internal/payme-auth-status',{method:'POST',headers:{'CF-Connecting-IP':'185.234.113.1',Authorization:auth},body:'{}'}),{N99_PAYME_GATEWAY_FORWARD:'enabled',PRODUCTION:{fetch:async()=>{forwarded++;return new Response('unexpected');}}});
 assert.equal(res.status,404);assert.equal(forwarded,0);assert.equal(count(),0);
});
