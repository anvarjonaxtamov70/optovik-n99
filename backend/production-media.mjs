// Server-only product photo upload. Provider credentials never reach the client.
import {paths} from './firestore-orders.mjs';
export const MEDIA_PATH='/v1/admin/media/upload';
export const MEDIA_MAX_BYTES=2*1024*1024;
export const MEDIA_JSON_LIMIT=Math.ceil(MEDIA_MAX_BYTES/3)*4+128;
const fail=(status)=>{throw Object.assign(Error('media-unavailable'),{status});};
const ok=(v,status=400)=>{if(!v)fail(status);};
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-N99-Backend':'firestore-production','Content-Type':'application/json; charset=utf-8'};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
const globalPath='n99MediaQuota/global';
const windowMs=86400000,globalLimit=60,adminLimit=30;
function history(value,now,max){
 if(value===null)return [];
 ok(value&&Array.isArray(value.attempts)&&value.attempts.length<=max&&Object.keys(value).length===1,503);
 ok(value.attempts.every((n,i)=>Number.isSafeInteger(n)&&n>=0&&n<=now&&(i===0||n>=value.attempts[i-1])),503);
 return value.attempts.filter(n=>now-n<windowMs);
}
export async function reserveMediaAttempt(run,uid,now){
 ok(Number.isSafeInteger(now)&&now>=0,503);
 const admin=paths.admin(uid),personal='n99MediaQuota/admin_'+admin.slice('n99Admins/'.length),requested=[admin,globalPath,personal];
 return run(async(tx,initial)=>{
  const [role,g,a]=initial??await tx.getAll(requested);
  ok(role===true,403);
  const all=history(g,now,globalLimit),own=history(a,now,adminLimit);
  ok(all.length<globalLimit&&own.length<adminLimit&&(!all.length||now-all.at(-1)>=2000),429);
  tx.set(globalPath,{attempts:[...all,now]});tx.set(personal,{attempts:[...own,now]});
 },requested,{mediaUpload:true});
}
export function validateMediaInput(value){
 ok(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&typeof value.image==='string');
 const data=value.image;
 ok(data.length>0&&data.length<=Math.ceil(MEDIA_MAX_BYTES/3)*4,413);
 ok(data.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(data),415);
 let raw;try{raw=atob(data);}catch{fail(415);}
 ok(raw.length>=16&&raw.length<=MEDIA_MAX_BYTES,413);
 ok(btoa(raw)===data,415);
 const jpeg=raw.startsWith('\xff\xd8\xff')&&raw.endsWith('\xff\xd9');
 const png=raw.startsWith('\x89PNG\r\n\x1a\n')&&raw.slice(12,16)==='IHDR'&&raw.endsWith('\x00\x00\x00\x00IEND\xaeB\x60\x82');
 ok(jpeg||png,415);
 return data; // signature screening only; provider must decode the actual image.
}
export function validMediaUrl(value){
 if(typeof value!=='string'||value.length>2000)return false;
 try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='i.ibb.co'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.pathname.length>1;}catch{return false;}
}
async function readJson(message,limit,timeout){
 const reader=message.body?.getReader();ok(reader,400);let size=0,text='',timer;
 const decoder=new TextDecoder('utf-8',{fatal:true});
 try{
  const expired=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('media-timeout'),{status:408})),timeout);});
  for(;;){const {done,value}=await Promise.race([reader.read(),expired]);if(done)break;size+=value.byteLength;ok(size<=limit,413);text+=decoder.decode(value,{stream:true});}
  try{return JSON.parse(text+decoder.decode());}catch{fail(400);}
 }finally{clearTimeout(timer);void reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createProductionMedia({enabled,authenticate,runner,fetcher=fetch,clock=Date.now}){
 return async(request,env)=>{
  const url=new URL(request.url);
  if(url.origin!=='https://internal.test'||url.pathname!==MEDIA_PATH||url.search||request.method!=='POST'||enabled(env)!==true||env?.N99_PRODUCTION_MEDIA!=='enabled'||typeof env.N99_PRODUCTION_IMGBB_KEY!=='string'||! /^[A-Za-z0-9]{16,128}$/.test(env.N99_PRODUCTION_IMGBB_KEY))return json({error:'media-disabled'},503);
  try{
   const deadline=clock()+45000,uid=await authenticate(request,env,deadline);
   ok(typeof uid==='string'&&uid.length>0,401);
   const run=await runner(env,deadline);
   const rolePath=paths.admin(uid);
   await run(async(tx,initial)=>{ok((initial?initial[0]:await tx.get(rolePath))===true,403);},[rolePath],{readOnly:true});
   ok(/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''),415);
   ok(!request.headers.has('Content-Encoding')||request.headers.get('Content-Encoding')==='identity',415);
   const length=request.headers.get('Content-Length');ok(length===null||/^\d{1,8}$/.test(length)&&Number(length)<=MEDIA_JSON_LIMIT,413);
   const image=validateMediaInput(await readJson(request,MEDIA_JSON_LIMIT,Math.min(15000,Math.max(1,deadline-clock()))));
   await reserveMediaAttempt(run,uid,clock());
   const timeout=Math.min(20000,deadline-clock());ok(timeout>0,503);
   const body=new FormData();body.append('key',env.N99_PRODUCTION_IMGBB_KEY);body.append('image',image);
   const response=await fetcher('https://api.imgbb.com/1/upload',{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(timeout)});
   ok(response.ok,response.status===429?429:503);
   const result=await readJson(response,32768,timeout);
   ok(result?.success===true&&validMediaUrl(result.data?.url),503);
   return json({url:result.data.url});
  }catch(e){const status=[400,401,403,408,413,415,429].includes(e?.status)?e.status:503;return json({error:'media-upload-failed'},status);}
 };
}
