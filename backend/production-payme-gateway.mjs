// Dedicated external ingress. Production Worker remains private.
// Only deploy publicly after review; forwarding is disabled by default.
// CF-Connecting-IP is used at Cloudflare ingress, not X-Forwarded-For.
// Same-account Workers and service bindings are trusted infrastructure.
import {PAYME_PATH} from './payme-protocol.mjs';
const allowedIPs=new Set(Array.from({length:15},(_,i)=>'185.234.113.'+(i+1)));
const publicHost='optovik-n99-payme-gateway.anvarjonaxatamov.workers.dev';
const reject=(status=404)=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export function createPaymeGateway(){
 return {async fetch(request,env){
  const url=new URL(request.url);
  if(url.protocol!=='https:'||url.host!==publicHost||url.pathname!==PAYME_PATH||url.search||request.method!=='POST')return reject();
  if(env?.N99_PAYME_GATEWAY_FORWARD!=='enabled')return reject();
  if(!allowedIPs.has(request.headers.get('CF-Connecting-IP')))return reject(403);
  const auth=request.headers.get('Authorization');
  if(typeof auth!=='string'||auth.length>4096||!/^Basic [A-Za-z0-9+/]+={0,2}$/i.test(auth))return reject(403);
  if(!request.body)return reject(400);
  const length=request.headers.get('Content-Length');
  if(length!==null&&(!/^\d{1,8}$/.test(length)||Number(length)>16384))return reject(413);
  if(typeof env.PRODUCTION?.fetch!=='function')return reject(503);
  // Forward only the required headers. The private backend checks credentials,
  // bounds and validates the body, and enforces cutover and payment markers.
  try{
   const inner=new Request('https://internal.test'+PAYME_PATH,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:request.body,duplex:'half',redirect:'error'});
   return await env.PRODUCTION.fetch(inner);
  }catch{return reject(503);}
 }};
}
export default createPaymeGateway();
