// Offline reconciliation of independently normalized fiscal-required transactions.
// Never query Payme, infer identifiers, or modify either ledger.
import {normalizeFiscalReceipt} from './payme-receipts.mjs';
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const id=v=>typeof v==='string'&&/^[-_A-Za-z0-9]{1,128}$/.test(v)&&!/^__.*__$/.test(v)&&!['constructor','prototype'].includes(v);
const int=v=>Number.isSafeInteger(v)&&v>=0;
const fail=()=>{throw Error('invalid-or-incomplete-fiscal-statement');};
const fields=['receipt_id','status_code','message','terminal_id','fiscal_sign','qr_code_url','date'];
const slots=['PERFORM','CANCEL'];
function normalize(s,source){
 if(!record(s)||s.source!==source||!['staging','production'].includes(s.environment)||s.complete!==true||typeof s.merchantId!=='string'||!/^[a-fA-F0-9]{24}$/.test(s.merchantId)||!int(s.from)||!int(s.to)||s.from>s.to||!int(s.capturedAt)||s.capturedAt<s.to||!Array.isArray(s.transactions)||s.transactions.length>1000||s.count!==s.transactions.length)fail();
 const rows=new Map(),keys=new Set();let duplicateSuccessfulReceipts=0;
 for(const t of s.transactions){
  if(!record(t)||!id(t.id)||rows.has(t.id)||!int(t.time)||t.time<s.from||t.time>s.to||![2,-2].includes(t.state)||!record(t.receipts)||Object.keys(t.receipts).some(k=>!slots.includes(k))||t.state===2&&Object.hasOwn(t.receipts,'CANCEL'))fail();
  const receipts={};
  for(const k of slots){
   if(!Object.hasOwn(t.receipts,k))continue;
   const v=normalizeFiscalReceipt(t.receipts[k]);receipts[k]=v;
   if(v.status_code===0){
    const key=JSON.stringify([v.terminal_id,v.receipt_id]);
    if(keys.has(key))duplicateSuccessfulReceipts++;
    keys.add(key);
   }
  }
  rows.set(t.id,{time:t.time,state:t.state,receipts});
 }
 return {rows,duplicateSuccessfulReceipts};
}
export function reconcileFiscalReceipts({merchant,provider}){
 const a=normalize(merchant,'merchant'),b=normalize(provider,'provider');
 if(merchant.environment!==provider.environment||merchant.merchantId!==provider.merchantId||merchant.from!==provider.from||merchant.to!==provider.to)fail();
 const out={merchantCount:a.rows.size,providerCount:b.rows.size,missingInProvider:0,missingInMerchant:0,stateOrTimeMismatch:0,missingMerchantReceipts:0,missingProviderReceipts:0,failedMerchantReceipts:0,failedProviderReceipts:0,receiptFieldMismatch:0,matchedSuccessfulReceipts:0,duplicateMerchantReceipts:a.duplicateSuccessfulReceipts,duplicateProviderReceipts:b.duplicateSuccessfulReceipts,captureGapMs:Math.abs(merchant.capturedAt-provider.capturedAt)};
 for(const [id,t] of a.rows){
  if(!b.rows.has(id))out.missingInProvider++;
  else {const u=b.rows.get(id);if(t.state!==u.state||t.time!==u.time)out.stateOrTimeMismatch++;
   for(const k of slots){const x=t.receipts[k],y=u.receipts[k];if(x&&y){if(fields.some(f=>x[f]!==y[f]))out.receiptFieldMismatch++;else if(x.status_code===0)out.matchedSuccessfulReceipts++;}}
  }
 }
 for(const id of b.rows.keys())if(!a.rows.has(id))out.missingInMerchant++;
 for(const [rows,missing,failed] of [[a.rows,'missingMerchantReceipts','failedMerchantReceipts'],[b.rows,'missingProviderReceipts','failedProviderReceipts']]){
  for(const t of rows.values())for(const k of t.state===2?['PERFORM']:slots){const v=t.receipts[k];if(!v)out[missing]++;else if(v.status_code!==0)out[failed]++;}
 }
 const problems=['missingInProvider','missingInMerchant','stateOrTimeMismatch','missingMerchantReceipts','missingProviderReceipts','failedMerchantReceipts','failedProviderReceipts','receiptFieldMismatch','duplicateMerchantReceipts','duplicateProviderReceipts'];
 return {...out,readyForReview:a.rows.size>0&&problems.every(k=>out[k]===0)};
}
