import test from 'node:test';
import assert from 'node:assert/strict';
import {createProductionMedia,MEDIA_PATH,validateMediaInput,reserveMediaAttempt,MEDIA_MAX_BYTES} from '../backend/production-media.mjs';
import {createBusinessGateway,BUSINESS_HOST} from '../backend/production-business-gateway.mjs';
const image=btoa('\xff\xd8\xff'+ 'synthetic-photo'+'\xff\xd9');
const request=()=>new Request('https://internal.test'+MEDIA_PATH,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image})});
const key='syntheticOnlyKey123456';
function fixture({admin=true,enabled=true,providerStatus=200,url='https://i.ibb.co/a/photo.jpg'}={}){
 const values=new Map([['n99Admins/user',admin]]),calls=[];let now=100000;
 const run=async(task,paths,options)=>{const pending=new Map(),tx={getAll:async ps=>ps.map(p=>values.get(p)??null),set:(p,v)=>{assert.equal(options.mediaUpload,true);pending.set(p,v);}};
 const result=await task(tx,await tx.getAll(paths));for(const [p,v] of pending)values.set(p,v);return result;};
 const handler=createProductionMedia({enabled:()=>enabled,authenticate:async()=> 'user',runner:async()=>run,clock:()=>now,fetcher:async(u,o)=>{calls.push(u);assert.equal(u,'https://api.imgbb.com/1/upload');assert.equal(o.redirect,'error');assert.equal(o.body.get('key'),key);assert.equal(o.body.get('image'),image);return Response.json({success:true,data:{url,delete_url:'private-delete-url'}},{status:providerStatus});}});
 const env={N99_PRODUCTION_MEDIA:'enabled',N99_PRODUCTION_IMGBB_KEY:key};
 return {run:()=>handler(request(),env),handler,env,calls,values,advance:()=>{now+=2000;}};
}
test('server upload reserves quota and returns only direct image URL, never provider key or deletion link',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,200);assert.deepEqual(await r.json(),{url:'https://i.ibb.co/a/photo.jpg'});assert.equal(f.calls.length,1);assert.equal(f.values.get('n99MediaQuota/global').attempts.length,1);
 assert.equal((await f.run()).status,429);assert.equal(f.calls.length,1);
});
test('disabled route, non-admin and wrong internal origin never contact provider',async()=>{
 for(const f of [fixture({admin:false}),fixture({enabled:false})]){assert.notEqual((await f.run()).status,200);assert.equal(f.calls.length,0);}
 const f=fixture();f.env.N99_PRODUCTION_MEDIA='disabled';assert.equal((await f.run()).status,503);assert.equal(f.calls.length,0);
});
test('image validation rejects URLs, arbitrary input, invalid base64, unsupported format and oversized input',()=>{
 for(const v of [{image:'https://example.invalid/pic.jpg'},{image:'aaaa',key:'x'},{image:btoa('not a jpeg or png')},{image:'A'.repeat(Math.ceil(MEDIA_MAX_BYTES/3)*4+4)}])assert.throws(()=>validateMediaInput(v));
 assert.equal(validateMediaInput({image}),image);
});
test('failed provider and unexpected URL cannot leak details or replay provider automatically',async()=>{
 for(const f of [fixture({providerStatus:503}),fixture({url:'https://example.invalid/photo.jpg'})]){const r=await f.run();assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'media-upload-failed'});assert.equal(f.calls.length,1);assert.equal(f.values.get('n99MediaQuota/global').attempts.length,1);}
});
test('gateway requires separate media flag and retains ordinary route limits',async()=>{
 const gateway=createBusinessGateway();let called=0;
 const env={N99_BUSINESS_GATEWAY_FORWARD:'enabled',PRODUCTION:{fetch:async r=>{called++;assert.equal(new URL(r.url).pathname,MEDIA_PATH);return Response.json({url:'https://i.ibb.co/a/photo.jpg'},{headers:{'X-N99-Backend':'firestore-production'}});}}};
 const req=(path=MEDIA_PATH,body={image})=>new Request('https://'+BUSINESS_HOST+path,{method:'POST',headers:{Authorization:'Bearer synthetic.jwt.signature','Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await gateway.fetch(req(),env)).status,404);assert.equal(called,0);
 env.N99_BUSINESS_MEDIA_FORWARD='enabled';assert.equal((await gateway.fetch(req(),env)).status,200);assert.equal(called,1);
 assert.equal((await gateway.fetch(req('/v1/quote',{x:'x'.repeat(33000)}),env)).status,400);assert.equal(called,1);
});
