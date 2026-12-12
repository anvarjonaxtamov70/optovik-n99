// Offline comparison of two independently collected, normalized statements.
// No network, credentials, database writes or automatic financial correction.
const MAX=1000;
const fields=['time','amount','order_id','transaction','create_time','perform_time','cancel_time','state','reason'];
const int=v=>Number.isSafeInteger(v)&&v>=0;
const id=v=>typeof v==='string'&&/^[-_A-Za-z0-9]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const fail=()=>{throw Error('invalid-or-incomplete-statement');};
function normalize(s,source){
 if(!s||s.source!==source||s.environment!=='production'||s.complete!==true||typeof s.merchantId!=='string'||!/^[a-fA-F0-9]{24}$/.test(s.merchantId)||!int(s.from)||!int(s.to)||s.from>s.to||!int(s.capturedAt)||s.capturedAt<s.to||!Array.isArray(s.transactions)||s.transactions.length>MAX||s.count!==s.transactions.length)fail();
 const rows=new Map();
 for(const t of s.transactions){
  if(!t||!id(t.id)||rows.has(t.id)||!id(t.account?.order_id)||t.account.order_id.length!==20||!id(t.transaction)||!int(t.time)||t.time<s.from||t.time>s.to||!int(t.amount)||!t.amount||!int(t.create_time)||!t.create_time||!int(t.perform_time)||!int(t.cancel_time)||![1,2,-1,-2].includes(t.state))fail();
  if(t.state===1&&(t.perform_time!==0||t.cancel_time!==0||t.reason!==null)||t.state===2&&(!t.perform_time||t.perform_time<t.create_time||t.cancel_time!==0||t.reason!==null)||t.state===-1&&(t.perform_time!==0||!t.cancel_time||t.cancel_time<t.create_time||!int(t.reason))||t.state===-2&&(!t.perform_time||t.perform_time<t.create_time||!t.cancel_time||t.cancel_time<t.perform_time||!int(t.reason)))fail();
  if(t.create_time>s.capturedAt||t.perform_time>s.capturedAt||t.cancel_time>s.capturedAt)fail();
  rows.set(t.id,{...t,order_id:t.account.order_id});
 }
 return rows;
}
function totals(rows){
 const result={pending:0n,paid:0n,canceled:0n,refunded:0n,net:0n};
 const keys={1:'pending',2:'paid','-1':'canceled','-2':'refunded'};
 for(const t of rows.values())result[keys[t.state]]+=BigInt(t.amount);
 // State 2 remains paid; state -2 is already fully reversed, not a second net debit.
 result.net=result.paid;
 return Object.fromEntries(Object.entries(result).map(([k,v])=>[k,v.toString()]));
}
export function reconcilePaymeStatements({merchant,provider}){
 const a=normalize(merchant,'merchant'),b=normalize(provider,'provider');
 if(merchant.merchantId!==provider.merchantId||merchant.from!==provider.from||merchant.to!==provider.to)fail();
 const differences=Object.fromEntries(fields.map(k=>[k,0]));
 let missingInProvider=0,missingInMerchant=0,matched=0,mismatched=0;
 for(const [k,t] of a){
  if(!b.has(k)){missingInProvider++;continue;}
  const other=b.get(k);let differs=false;
  for(const f of fields)if(t[f]!==other[f]){differences[f]++;differs=true;}
  if(differs)mismatched++;else matched++;
 }
 for(const k of b.keys())if(!a.has(k))missingInMerchant++;
 const equal=missingInProvider===0&&missingInMerchant===0&&mismatched===0;
 return {equal,merchantCount:a.size,providerCount:b.size,matched,mismatched,missingInProvider,missingInMerchant,differences,amountsTiyin:{merchant:totals(a),provider:totals(b)},captureGapMs:Math.abs(merchant.capturedAt-provider.capturedAt)};
}
