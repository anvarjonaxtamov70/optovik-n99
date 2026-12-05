// Fiscal detail is a server-side immutable snapshot of actual charged prices.
// Codes must be verified by the merchant; syntactic validation is NOT tax approval.
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const ok=v=>{if(!v)throw Object.assign(new Error('fiscal-data-invalid'),{status:409});};
const exactKeys=(v,keys)=>rec(v)&&Object.keys(v).every(k=>keys.includes(k));
export function validateProductFiscal(v){
 ok(exactKeys(v,['mxik','packageCode','vatPercent','units'])&&typeof v.mxik==='string'&&/^[0-9]{17}$/.test(v.mxik)&&typeof v.packageCode==='string'&&/^[0-9]{1,10}$/.test(v.packageCode)&&int(v.vatPercent,0,30));
 ok(v.units===undefined||int(v.units,1,Number.MAX_SAFE_INTEGER));
 return {code:v.mxik,package_code:v.packageCode,vat_percent:v.vatPercent,...(v.units===undefined?{}:{units:v.units})};
}
function orderLines(order){
 ok(rec(order)&&rec(order.items)&&int(order.yetkazishNarxi,0,10000000)&&int(order.jami,1,1000010000000));
 const out=[];
 for(const cat of Object.keys(order.items).sort()){
  const group=order.items[cat];ok(rec(group));
  for(const pid of Object.keys(group).sort()){
   const line=group[pid];
   ok(rec(line)&&typeof line.nomi==='string'&&line.nomi.trim().length>0&&line.nomi.length<=160&&int(line.narxi,0,1000000000)&&int(line.soni,1,999)&&out.length<50);
   out.push({cat,pid,title:line.nomi,price:line.narxi*100,count:line.soni});
  }
 }
 ok(out.length>0&&out.reduce((s,l)=>s+l.price*l.count,0)===order.summa*100&&out.reduce((s,l)=>s+l.count,0)===order.soni&&order.summa+order.yetkazishNarxi===order.jami);
 return out;
}
export function buildFiscalDetail(order,products){
 const items=orderLines(order).map(({cat,pid,title,price,count})=>({title,price,count,...validateProductFiscal(products?.[cat]?.[pid]?.fiscal)}));
 const detail={receipt_type:0,items,...(order.yetkazishNarxi?{shipping:{title:'Yetkazib berish',price:order.yetkazishNarxi*100}}:{})};
 return validateFiscalDetail(order,detail);
}
export function validateFiscalDetail(order,detail){
 const lines=orderLines(order);
 ok(exactKeys(detail,['receipt_type','items','shipping'])&&detail.receipt_type===0&&Array.isArray(detail.items)&&detail.items.length===lines.length);
 for(let i=0;i<lines.length;i++){
  const l=lines[i],v=detail.items[i];
  ok(exactKeys(v,['title','price','count','code','package_code','vat_percent','units'])&&v.title===l.title&&v.price===l.price&&v.count===l.count);
  validateProductFiscal({mxik:v.code,packageCode:v.package_code,vatPercent:v.vat_percent,units:v.units});
 }
 if(order.yetkazishNarxi){
  ok(exactKeys(detail.shipping,['title','price'])&&detail.shipping.title==='Yetkazib berish'&&detail.shipping.price===order.yetkazishNarxi*100);
 }else ok(detail.shipping===undefined);
 const amount=detail.items.reduce((s,l)=>s+l.price*l.count,0)+(detail.shipping?.price??0);
 ok(Number.isSafeInteger(amount)&&amount===order.jami*100);
 return detail;
}
