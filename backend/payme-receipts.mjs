// SetFiscalData payloads are provider metadata, never payment authorization.
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const keys=['receipt_id','status_code','message','terminal_id','fiscal_sign','qr_code_url','date'];
const bad=()=>{throw new Error('Invalid fiscal receipt');};
export function normalizeFiscalReceipt(v){
 if(!rec(v)||Object.keys(v).some(k=>!keys.includes(k))||!Number.isSafeInteger(v.status_code)||v.status_code<0)bad();
 const receiptId=typeof v.receipt_id==='number'&&Number.isSafeInteger(v.receipt_id)&&v.receipt_id>=0?String(v.receipt_id):v.receipt_id;
 if(typeof receiptId!=='string'||!/^[0-9]{1,40}$/.test(receiptId))bad();
 const out={receipt_id:receiptId,status_code:v.status_code};
 for(const [k,max] of [['message',500],['terminal_id',80],['fiscal_sign',80],['qr_code_url',2048],['date',14]]){
  const x=v[k]??'';
  if(typeof x!=='string'||x.length>max||/[\x00-\x1f\x7f]/.test(x))bad();
  out[k]=x;
 }
 if(out.date&&!/^[0-9]{14}$/.test(out.date))bad();
 if(out.qr_code_url){
  let url;try{url=new URL(out.qr_code_url);}catch{bad();}
  if(url.protocol!=='https:'||url.username||url.password||url.port)bad();
 }
 if(out.status_code===0&&(!out.terminal_id||!out.fiscal_sign||!out.qr_code_url||!out.date))bad();
 return out;
}
// A fiscal module's successful receipt number cannot identify both sale and refund.
const distinct=(f)=>{const a=f?.perform_data,b=f?.cancel_data;if(a?.status_code===0&&b?.status_code===0&&a.terminal_id===b.terminal_id&&a.receipt_id===b.receipt_id)bad();};
export function validateStoredReceipts(t){
 if(t.fiscal===undefined)return;
 if(!rec(t.fiscal)||Object.keys(t.fiscal).some(k=>!['perform_data','cancel_data'].includes(k)))bad();
 for(const [k,v] of Object.entries(t.fiscal)){
  if(k==='perform_data'&&![2,-2].includes(t.state)||k==='cancel_data'&&t.state!==-2)bad();
  const n=normalizeFiscalReceipt(v);
  if(Object.keys(v).length!==keys.length||keys.some(k=>v[k]!==n[k]))bad();
 }
 distinct(t.fiscal);
}
export function mergeFiscalReceipt(t,type,data){
 if(type!=='PERFORM'&&type!=='CANCEL')bad();
 validateStoredReceipts(t);
 const slot=type==='PERFORM'?'perform_data':'cancel_data';
 if(type==='PERFORM'&&![2,-2].includes(t.state)||type==='CANCEL'&&t.state!==-2)bad();
 const next=normalizeFiscalReceipt(data),previous=t.fiscal?.[slot];
 if(previous){
  if(keys.every(k=>previous[k]===next[k]))return t;
  // A successful receipt cannot be overwritten. A failed receipt may be replaced
  // by success only; ambiguous failure-to-failure changes require reconciliation.
  if(previous.status_code===0||next.status_code!==0)bad();
 }
 const fiscal={...t.fiscal,[slot]:next};distinct(fiscal);
 return {...t,fiscal};
}
export function fiscalReceiptStatus(t){
 validateStoredReceipts(t);
 const status=v=>v===undefined?'pending':v.status_code===0?'registered':'failed';
 return {perform:status(t.fiscal?.perform_data),...(t.state===-2?{cancel:status(t.fiscal?.cancel_data)}:{})};
}
