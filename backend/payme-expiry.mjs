// Bounded internal expiry sweep. No public HTTP access and no customer data in logs.
import {expirePaymeTransaction,PAYME_TIMEOUT_MS} from './payme-service.mjs';
import {firestorePaymeAtomic} from './payme-firestore.mjs';
export const EXPIRY_BATCH=8;
export async function sweepPaymeReservations({runner,clock=Date.now,batch=EXPIRY_BATCH}){
 if(!Number.isSafeInteger(batch)||batch<1||batch>EXPIRY_BATCH)throw new Error('Invalid sweep batch');
 const now=clock();
 if(!Number.isSafeInteger(now)||now<PAYME_TIMEOUT_MS)throw new Error('Invalid sweep clock');
 // Query only the sparse pending index. Each candidate is re-read inside its own
 // write transaction: a concurrent payment or cancellation always wins safely.
 const read=await runner(now+24000);
 const candidates=await read(async tx=>tx.query({
  from:[{collectionId:'n99PaymeTransactions'}],
  where:{fieldFilter:{field:{fieldPath:'pendingExpiry'},op:'LESS_THAN_OR_EQUAL',value:{integerValue:String(now)}}},
  orderBy:[{field:{fieldPath:'pendingExpiry'},direction:'ASCENDING'}],
  limit:batch
 }),[],{readOnly:true});
 if(!Array.isArray(candidates)||candidates.length>batch)throw new Error('Invalid sweep results');
 const summary={scanned:candidates.length,expired:0,unchanged:0,failed:0};
 const seen=new Set();
 for(const row of candidates){
  try{
   const t=row?.value;
   if(typeof t?.id!=='string'||!/^[-_A-Za-z0-9]{1,128}$/.test(t.id)||/^__.*__$/.test(t.id)||row.path!=='n99PaymeTransactions/'+t.id||seen.has(t.id)||t.state!==1||!Number.isSafeInteger(t.time)||t.time>now-PAYME_TIMEOUT_MS)throw new Error('Invalid candidate');
   seen.add(t.id);
   const run=await runner(clock()+24000);
   const expired=await expirePaymeTransaction(firestorePaymeAtomic(run),t.id,now);
   summary[expired?'expired':'unchanged']++;
  }catch{summary.failed++;}
 }
 return summary;
}
