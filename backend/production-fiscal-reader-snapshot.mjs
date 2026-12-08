// Read-only preparation, never a live import entrypoint.
import {productionFirestoreReadOnlyRunner} from './firestore-rest.mjs';
import {captureFiscalSnapshot,sealFiscalSnapshot,openFiscalSnapshot} from './production-fiscal-backup.mjs';
const ok=(v)=>{if(!v)throw Error('fiscal-reader-snapshot-invalid');};
export async function prepareReaderSnapshot({token,key,batchId,operation,expectedProducts,deadline,clock=Date.now,fetcher=fetch}){
 ok(typeof token==='string'&&token.length>0&&token.length<=16384&&!/\s/.test(token));
 ok(Buffer.isBuffer(key)&&key.length===32&&typeof batchId==='string'&&/^[a-f0-9]{32}$/.test(batchId));
 ok(['apply','rollback'].includes(operation)&&Number.isSafeInteger(expectedProducts)&&expectedProducts>=1&&expectedProducts<=20);
 const start=clock();
 ok(Number.isSafeInteger(deadline)&&deadline>start&&deadline-start<=45000);
 const run=productionFirestoreReadOnlyRunner({token,deadline,clock,fetcher});
 const snapshot=await captureFiscalSnapshot(run,batchId);
 ok(snapshot.products.length===expectedProducts&&snapshot.rollback===null);
 ok(operation==='apply'?snapshot.audit===null:snapshot.audit?.batchId===batchId);
 ok(clock()<deadline);
 const sealed=sealFiscalSnapshot(snapshot,key);
 openFiscalSnapshot(sealed.envelope,key,sealed.sha256);
 return {envelope:sealed.envelope,report:{operation,batchId,products:snapshot.products.length,sha256:sealed.sha256,scopedSnapshotVerified:true,externalVerificationRequired:true,productionAuthorized:false,productionWrites:0}};
}
