// Independent read-only evidence collector. Never settles or releases the drain journal.
import {productionFirestoreReadOnlyRunner} from './firestore-rest.mjs';
import {drainReceiptPath,drainReceipt} from './production-drain.mjs';
export async function readDrainCommitReceipt({token,deadline,epoch,operation,fetcher=fetch,clock=Date.now}){
 const {operationId,attempt,commitSha256,phase}=operation??{};
 if(!['pending','committing','uncertain'].includes(phase)||!Number.isSafeInteger(deadline)||deadline<=clock())throw Error('drain-readback-input');
 const path=drainReceiptPath(epoch,operationId,attempt);
 const expected=drainReceipt(epoch,operationId,attempt,commitSha256);
 const read=productionFirestoreReadOnlyRunner({token,deadline,fetcher,clock});
 const actual=await read(tx=>tx.get(path));
 const evidence={epoch,operationId,attempt,commitSha256,checkedAt:clock(),automaticRetryAllowed:false,settlementPermitted:false};
 if(actual===null)return {...evidence,status:'NO_RECEIPT_OBSERVED'};
 if(!actual||typeof actual!=='object'||Object.keys(actual).length!==Object.keys(expected).length||Object.entries(expected).some(([k,v])=>actual[k]!==v))return {...evidence,status:'RECEIPT_CONFLICT'};
 return {...evidence,status:'COMMIT_RECEIPT_VERIFIED'};
}
