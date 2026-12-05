// Payme Merchant API transport only. No database or production side effects.
// The service must provide atomic, durable operations; never supply a mock in a deployed Worker.
import {normalizeFiscalReceipt} from './payme-receipts.mjs';
export const PAYME_PATH='/v1/payme/merchant';
export const PAYME_METHODS=Object.freeze(['CheckPerformTransaction','CreateTransaction','PerformTransaction','CancelTransaction','CheckTransaction','GetStatement']);
const messages={
 '-32001':['Chek topilmadi','Чек с таким id не найден','Receipt not found'],
 '-32602':['Fiskal parametrlar noto‘g‘ri','Неверные фискальные параметры','Invalid fiscal parameters'],
 '-32300':['POST talab qilinadi','Требуется POST','POST required'],
 '-32700':['JSON xatosi','Ошибка JSON','Invalid JSON'],
 '-32600':['So‘rov noto‘g‘ri','Неверный запрос','Invalid request'],
 '-32601':['Metod topilmadi','Метод не найден','Method not found'],
 '-32504':['Ruxsat yo‘q','Недостаточно прав','Unauthorized'],
 '-32400':['Tizim xatosi','Системная ошибка','System error'],
 '-31001':['Summa noto‘g‘ri','Неверная сумма','Incorrect amount'],
 '-31003':['Tranzaksiya topilmadi','Транзакция не найдена','Transaction not found'],
 '-31007':['Buyurtma bajarilgan','Заказ выполнен','Order fulfilled'],
 '-31008':['Amal bajarilmaydi','Операция невозможна','Operation unavailable'],
 '-31050':['Buyurtma topilmadi yoki to‘lovga yaroqsiz','Заказ не найден или недоступен для оплаты','Order not found or unavailable for payment']
};
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const int=v=>Number.isSafeInteger(v)&&v>=0;
const tid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v)&&!['constructor','prototype'].includes(v);
export const validOrderId=v=>typeof v==='string'&&/^[-_A-Za-z0-9]{20}$/.test(v)&&!/^__.*__$/.test(v);
export class PaymeError extends Error {
 constructor(code,data=null){super('payme-error');this.code=code;this.data=data;}
}
const fail=(code,data)=>{throw new PaymeError(code,data);};
function validate(method,p){
 if(!rec(p))fail(-32600);
 if(['CheckPerformTransaction','CreateTransaction'].includes(method)){
  if(!rec(p.account)||!validOrderId(p.account.order_id))fail(-31050,'order_id');
  if(!int(p.amount)||p.amount===0)fail(-31001);
 }
 if(['CreateTransaction','PerformTransaction','CancelTransaction','CheckTransaction'].includes(method)&&!tid(p.id))fail(-32600);
 if(method==='CreateTransaction'&&!int(p.time))fail(-32600);
 if(method==='CancelTransaction'&&(!int(p.reason)||p.reason>Number.MAX_SAFE_INTEGER))fail(-32600);
 if(method==='GetStatement'&&(!int(p.from)||!int(p.to)||p.from>p.to))fail(-32600);
}
function reply(id,result,error){
 return new Response(JSON.stringify(error?{error,id}:{result,id}),{status:200,headers:{'Content-Type':'text/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
function errorReply(id,code,data=null){
 const [uz,ru,en]=messages[code]??messages[-32400];
 return reply(id,null,{code,message:{uz,ru,en},data});
}
// Hash both fixed-size digests and compare all bytes. Never log credentials or raw bodies.
async function authorized(header,username,key){
 if(typeof username!=='string'||!username||username.includes(':')||typeof key!=='string'||!key||typeof header!=='string'||header.length>4096)return false;
 const match=/^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header);
 if(!match)return false;
 let bytes;try{bytes=Uint8Array.from(atob(match[1]),c=>c.charCodeAt(0));}catch{return false;}
 const [a,b]=await Promise.all([crypto.subtle.digest('SHA-256',bytes),crypto.subtle.digest('SHA-256',new TextEncoder().encode(username+':'+key))]);
 const x=new Uint8Array(a),y=new Uint8Array(b);let diff=0;
 for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
 return diff===0;
}
async function readBody(request){
 const reader=request.body?.getReader();if(!reader)fail(-32700);
 let size=0,timer;const decoder=new TextDecoder('utf-8',{fatal:true});let out='';
 try{
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new PaymeError(-32400)),5000);});
  for(;;){
   const {done,value}=await Promise.race([reader.read(),timeout]);
   if(done)break;
   size+=value.byteLength;if(size>16384)fail(-32600);
   out+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(out+decoder.decode());
 }catch(e){void reader.cancel().catch(()=>{});if(e instanceof PaymeError)throw e;fail(-32700);}
 finally{clearTimeout(timer);reader.releaseLock();}
}
export function createPaymeHandler({service,username,key,enabled=false,receiptsEnabled=false}={}){
 return async request=>{
  let id=null,fiscalCall=false;
  try{
   if(request.method!=='POST')fail(-32300);
   const body=await readBody(request);
   if(rec(body)&&Number.isSafeInteger(body.id))id=body.id;
   if(!await authorized(request.headers.get('Authorization'),username,key))fail(-32504);
   if(enabled!==true||!service)fail(-32400);
   if(rec(body)&&body.method==='SetFiscalData'){
    fiscalCall=true;
    // The documented callback may omit the outer RPC id. Keep the disabled
    // method rejection consistent without invoking the service or storage.
    if(receiptsEnabled!==true)fail(-32601);
    const p=body.params;
    if(!rec(p)||!tid(p.id)||!['PERFORM','CANCEL'].includes(p.type)||Object.keys(p).some(k=>!['id','type','fiscal_data'].includes(k))||(body.id!==undefined&&id===null)||(body.jsonrpc!==undefined&&body.jsonrpc!=='2.0'))fail(-32602);
    let data;try{data=normalizeFiscalReceipt(p.fiscal_data);}catch{fail(-32602);}
    const result=await service('SetFiscalData',{id:p.id,type:p.type,fiscal_data:data});
    if(result?.success!==true)fail(-32400);
    if(body.id===undefined)return new Response(JSON.stringify({result:{success:true}}),{status:200,headers:{'Content-Type':'text/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    return reply(id,{success:true});
   }
   if(!rec(body)||id===null||typeof body.method!=='string'||!rec(body.params)||(body.jsonrpc!==undefined&&body.jsonrpc!=='2.0'))fail(-32600);
   if(!PAYME_METHODS.includes(body.method))fail(-32601,body.method.slice(0,100));
   validate(body.method,body.params);
   // No arbitrary fields or credentials forwarded to the service.
   const p=body.params;
   const params=body.method==='GetStatement'?{from:p.from,to:p.to}:body.method==='CheckPerformTransaction'?{amount:p.amount,account:{order_id:p.account.order_id}}:body.method==='CreateTransaction'?{id:p.id,time:p.time,amount:p.amount,account:{order_id:p.account.order_id}}:body.method==='CancelTransaction'?{id:p.id,reason:p.reason}:{id:p.id};
   const result=await service(body.method,params);
   if(!rec(result))fail(-32400);
   return reply(id,result);
  }catch(e){
   const code=e instanceof PaymeError&&Object.hasOwn(messages,e.code)?e.code:-32400;
   if(fiscalCall){
    const message=(messages[code]??messages[-32400])[1];
    const result={error:{code,message},...(id===null?{}:{id})};
    return new Response(JSON.stringify(result),{status:200,headers:{'Content-Type':'text/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
   }
   const data=code===-31050?'order_id':code===-32601&&typeof e.data==='string'?e.data:null;
   return errorReply(id,code,data);
  }
 };
}
