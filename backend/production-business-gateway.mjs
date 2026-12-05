// Planned public business ingress, cash by default; online payments independently gated. Disabled by default; no deployment in this PR.
import {MEDIA_PATH,MEDIA_JSON_LIMIT} from './production-media.mjs';
export const BUSINESS_HOST='optovik-n99-business-gateway.anvarjonaxtamov.workers.dev';
export const BUSINESS_ROUTES=Object.freeze(['/v1/orders','/v1/transition','/v1/abandon','/v1/catalog/list','/v1/orders/list','/v1/admin/orders/list','/v1/orders/get','/v1/admin/product','/v1/admin/note','/v1/admin/delivery','/v1/shop/get','/v1/admin/shop','/v1/account/role','/v1/profile/get','/v1/profile/save','/v1/quote','/v1/banners/list','/v1/admin/banners/list','/v1/admin/banner']);
const routes=new Set(BUSINESS_ROUTES);
const origins=new Set(['https://optovikn99.web.app','https://optovikn99.firebaseapp.com']);
const headers=origin=>({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-N99-Backend':'firestore-production','Access-Control-Expose-Headers':'X-N99-Backend, Server-Timing','Vary':'Origin',...(origins.has(origin)?{'Access-Control-Allow-Origin':origin}:{})});
const reject=(origin,status=404)=>new Response(null,{status,headers:headers(origin)});
async function body(request,limit=32768,timeoutMs=5000){
 const reader=request.body?.getReader();if(!reader)throw Error('body');
 let count=0,timer;const decoder=new TextDecoder('utf-8',{fatal:true});let out='';
 try{
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),timeoutMs);});
  for(;;){const {value,done}=await Promise.race([reader.read(),timeout]);if(done)break;count+=value.byteLength;if(count>limit)throw Error('size');out+=decoder.decode(value,{stream:true});}
  return JSON.parse(out+decoder.decode());
 }catch(e){void reader.cancel().catch(()=>{});throw e;}finally{clearTimeout(timer);reader.releaseLock();}
}
export function createBusinessGateway(){return {async fetch(request,env){
 const url=new URL(request.url),origin=request.headers.get('Origin');
 const media=url.pathname===MEDIA_PATH,limit=media?MEDIA_JSON_LIMIT:32768;
 const payment=env?.N99_BUSINESS_PAYME_FORWARD;
 const paymeRoute=(url.pathname==='/v1/payme/checkout'&&payment==='enabled')||(url.pathname==='/v1/payme/status'&&['enabled','draining'].includes(payment));
 if(url.protocol!=='https:'||url.host!==BUSINESS_HOST||url.search||!(routes.has(url.pathname)||paymeRoute||media&&env?.N99_BUSINESS_MEDIA_FORWARD==='enabled')||!['POST','OPTIONS'].includes(request.method)||env?.N99_BUSINESS_GATEWAY_FORWARD!=='enabled')return reject(origin);
 if(origin!==null&&!origins.has(origin))return reject(origin,403);
 if(request.method==='OPTIONS'){
  if(!origins.has(origin)||request.headers.get('Access-Control-Request-Method')!=='POST')return reject(origin,403);
  return new Response(null,{status:204,headers:{...headers(origin),'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'300'}});
 }
 const auth=request.headers.get('Authorization');
 if(!auth||auth.length>8192||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(auth))return reject(origin,401);
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))return reject(origin,415);
 const length=request.headers.get('Content-Length');
 if(length!==null&&(!/^\d{1,8}$/.test(length)||Number(length)>limit))return reject(origin,413);
 if(typeof env.PRODUCTION?.fetch!=='function')return reject(origin,503);
 let value;try{value=await body(request,limit,media?20000:5000);}catch{return reject(origin,400);}
 if(!value||typeof value!=='object'||Array.isArray(value))return reject(origin,400);
 if(url.pathname==='/v1/orders'&&value.order?.tolov!=='naqd'&&!(value.order?.tolov==='payme'&&payment==='enabled'))return reject(origin,400);
 if(url.pathname==='/v1/admin/product'&&value.patch&&Object.hasOwn(value.patch,'fiscal'))return reject(origin,403);
 try{
  const upstream=await env.PRODUCTION.fetch(new Request('https://internal.test'+url.pathname,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify(value),redirect:'error'}));
  if(upstream.status>=300&&upstream.status<400||upstream.headers.get('X-N99-Backend')!=='firestore-production'){void upstream.body?.cancel().catch(()=>{});return reject(origin,503);}
  const timing=upstream.headers.get('Server-Timing');
  return new Response(upstream.body,{status:upstream.status,headers:{...headers(origin),'Content-Type':'application/json; charset=utf-8',...(timing?{'Server-Timing':timing}:{})}});
 }catch{return reject(origin,503);}
}};}
export default createBusinessGateway();
