import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPaymeGateway} from '../backend/production-payme-gateway.mjs';
import {createProductionWorker} from '../backend/production-worker.mjs';
const url='https://optovik-n99-payme-gateway.anvarjonaxtamov.workers.dev/v1/payme/merchant';
const auth='Basic '+btoa('synthetic:synthetic');
const body=JSON.stringify({id:1,method:'GetStatement',params:{from:1,to:2}});
const request=({ip='185.234.113.1',address=url,method='POST',authorization=auth,length,extra={}}={})=>new Request(address,{method,headers:{...(ip===null?{}:{'CF-Connecting-IP':ip}),...(authorization===null?{}:{Authorization:authorization}),...(length===undefined?{}:{'Content-Length':length}),...extra},...(method==='POST'?{body}:{})});
const gateway=createPaymeGateway();
function mock(forward='enabled'){
 const calls=[];
 const env={N99_PAYME_GATEWAY_FORWARD:forward,PRODUCTION:{async fetch(r){calls.push({url:r.url,method:r.method,headers:Object.fromEntries(r.headers),body:await r.text()});return new Response('synthetic-response');}}};
 return {calls,env};
}
test('gateway defaults to private and disabled; config binds only the private production Worker',()=>{
 const c=JSON.parse(readFileSync(new URL('../backend/wrangler.payme-gateway.jsonc',import.meta.url),'utf8'));
 assert.equal(c.workers_dev,false);assert.equal(c.preview_urls,false);assert.equal(c.route,undefined);assert.equal(c.routes,undefined);
 assert.equal(c.vars.N99_PAYME_GATEWAY_FORWARD,'disabled');
 assert.deepEqual(c.services,[{binding:'PRODUCTION',service:'optovik-n99-production'}]);
 const p=JSON.parse(readFileSync(new URL('../backend/wrangler.production.jsonc',import.meta.url),'utf8'));
 assert.equal(p.workers_dev,false);assert.equal(p.preview_urls,false);assert.equal(p.vars.N99_PRODUCTION_PAYME,'disabled');
});
test('disabled forwarding or wrong URL and method never contact private service',async()=>{
 const m=mock('disabled');assert.equal((await gateway.fetch(request(),m.env)).status,404);assert.equal(m.calls.length,0);
 const n=mock();for(const r of [request({address:url.replace('https:','http:')}),request({address:url.replace('optovik-n99-payme-gateway','wrong')}),request({address:url.replace('/v1/payme/merchant','/internal/preflight')}),request({address:url+'?x=1'}),request({method:'GET'})])assert.equal((await gateway.fetch(r,n.env)).status,404);
 assert.equal(n.calls.length,0);
});
test('all fifteen documented source addresses forward only required headers',async()=>{
 const m=mock();
 for(let i=1;i<=15;i++){
  const r=await gateway.fetch(request({ip:'185.234.113.'+i,extra:{'X-Forwarded-For':'fake','Cookie':'private','X-Real-IP':'fake'}}),m.env);
  assert.equal(r.status,200);assert.equal(await r.text(),'synthetic-response');
 }
 assert.equal(m.calls.length,15);
 for(const c of m.calls)assert.deepEqual(c,{url:'https://internal.test/v1/payme/merchant',method:'POST',headers:{authorization:auth,'content-type':'application/json'},body});
});
test('unlisted or missing IP and forwarded header spoofing are rejected',async()=>{
 const m=mock();
 for(const ip of [null,'185.234.113.0','185.234.113.16','185.234.113.1, 1.1.1.1','::ffff:185.234.113.1','1.1.1.1'])assert.equal((await gateway.fetch(request({ip,extra:{'X-Forwarded-For':'185.234.113.1','X-Real-IP':'185.234.113.1'}}),m.env)).status,403);
 assert.equal(m.calls.length,0);
});
test('bad auth shape and oversized declared body are rejected, missing binding fails closed',async()=>{
 const m=mock();for(const authorization of [null,'Bearer fake','Basic !!!','Basic '+'a'.repeat(4096)])assert.equal((await gateway.fetch(request({authorization}),m.env)).status,403);
 assert.equal((await gateway.fetch(request({length:'16385'}),m.env)).status,413);
 assert.equal((await gateway.fetch(request({length:'x'}),m.env)).status,413);
 assert.equal(m.calls.length,0);
 assert.equal((await gateway.fetch(request(),{N99_PAYME_GATEWAY_FORWARD:'enabled'})).status,503);
});
test('even enabled gateway cannot activate disabled private backend or reach database',async()=>{
 let network=0;
 const worker=createProductionWorker({fetcher:async()=>{network++;throw Error('unexpected');}});
 const env={N99_PAYME_GATEWAY_FORWARD:'enabled',PRODUCTION:{fetch:r=>worker.fetch(r,{N99_PRODUCTION_PAYME:'disabled'})}};
 assert.equal((await gateway.fetch(request(),env)).status,404);assert.equal(network,0);
});

test('canonical Cloudflare hostname is accepted and the previous typo never forwards',async()=>{
 const m=mock();
 assert.equal((await gateway.fetch(request({address:'https://optovik-n99-payme-gateway.anvarjonaxatamov.workers.dev/v1/payme/merchant'}),m.env)).status,404);
 assert.equal(m.calls.length,0);
 assert.equal((await gateway.fetch(request({address:'https://optovik-n99-payme-gateway.anvarjonaxtamov.workers.dev/v1/payme/merchant'}),m.env)).status,200);
 assert.equal(m.calls.length,1);
});
