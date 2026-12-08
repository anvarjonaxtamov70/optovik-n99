// Independent recovery uses the fixed production read-only Firestore adapter.
import {createHash} from 'node:crypto';
import {productionFirestoreReadOnlyRunner} from './firestore-rest.mjs';
import {reconcileFiscalOutcome} from './production-fiscal-backup.mjs';

export async function reconcileReaderAttempt({claimBytes,expectedClaimSha256,envelope,key,token,deadline,clock=Date.now,fetcher=fetch}){
 const start=clock();
 if(!Buffer.isBuffer(claimBytes)||claimBytes.length>2*1024*1024||
    createHash('sha256').update(claimBytes).digest('hex')!==expectedClaimSha256||
    typeof token!=='string'||!token.length||token.length>16384||/\s/.test(token)||
    !Number.isSafeInteger(deadline)||deadline<=start||deadline-start>45000)throw Error('fiscal-reader-reconciliation-input');

 const {intentSha256,batchId,operation,request}=JSON.parse(claimBytes.toString('utf8'));
 const authorization=request?.authorization;
 if(typeof intentSha256!=='string'||!/^[a-f0-9]{64}$/.test(intentSha256)||
    typeof batchId!=='string'||!/^[a-f0-9]{32}$/.test(batchId)||batchId!==request?.batchId||batchId!==authorization?.batchId||
    !['apply','rollback'].includes(operation)||operation!==authorization?.operation||
    authorization.approvalId!==intentSha256.slice(0,32))throw Error('fiscal-reader-reconciliation-claim');

 const readOnlyRun=productionFirestoreReadOnlyRunner({token,deadline,clock,fetcher});
 const result=await reconcileFiscalOutcome({readOnlyRun,operation,request,envelope,key});
 return {batchId,intentSha256,...result};
}
