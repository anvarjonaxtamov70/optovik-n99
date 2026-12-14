import test from 'node:test';
import assert from 'node:assert/strict';
import publicWorker from '../backend/production-drain-candidate.mjs';
import privateWorker from '../backend/production-drain-private-control.mjs';
import {drainEvidenceMessage,verifyDrainEvidence} from '../backend/production-drain-evidence.mjs';
const h=(c,n)=>c.repeat(n);
const record={format:'n99-drain-reconciliation-v1',project:'optovikn99',reviewedCommit:h('a',40),epoch:h('b',64),batchId:h('c',32),windowId:h('d',32),operationId:h('e',32),attempt:1,commitSha256:h('f',64),checkedAt:1000,expiresAt:2000,status:'COMMIT_RECEIPT_VERIFIED',evidenceSha256:h('1',64)};
const expected={mode:'held',reviewedCommit:record.reviewedCommit,epoch:record.epoch,batchId:record.batchId,windowId:record.windowId,operation:{phase:'uncertain',operationId:record.operationId,attempt:record.attempt,commitSha256:record.commitSha256}};
const rawHex=arr=>Buffer.from(arr).toString('hex');
async function signer(role,value){
 const pair=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
 const domain=new TextEncoder().encode('N99-DRAIN-EVIDENCE-V1:'+role+':'),message=drainEvidenceMessage(value);
 const signed=new Uint8Array(domain.length+message.length);signed.set(domain);signed.set(message,domain.length);
 return {key:rawHex(await crypto.subtle.exportKey('raw',pair.publicKey)),sig:rawHex(await crypto.subtle.sign('Ed25519',pair.privateKey,signed))};
}
test('public candidate never serves private control, even with forged internal origin',async()=>{
 const request=new Request('https://internal.test/internal/n99-drain/status',{headers:{Authorization:'Bearer '+h('a',64)}});
 assert.equal((await publicWorker.fetch(request,{})).status,404);
 assert.equal((await privateWorker.fetch(request,{})).status,404);
 assert.equal((await privateWorker.fetch(request,{N99_DRAIN_PRIVATE_CONTROL:'enabled'})).status,403);
});
test('exact owner and reader signatures verify without authorizing settlement',async()=>{
 const r=await signer('reader',record),o=await signer('owner',record);
 const args={record,expected,now:1500,readerPublicKey:r.key,readerSignature:r.sig,ownerPublicKey:o.key,ownerSignature:o.sig};
 assert.equal((await verifyDrainEvidence(args)).settlementPermitted,false);
 await assert.rejects(verifyDrainEvidence({...args,now:2000}));
 await assert.rejects(verifyDrainEvidence({...args,record:{...record,evidenceSha256:h('2',64)}}));
 await assert.rejects(verifyDrainEvidence({...args,expected:{...expected,windowId:h('0',32)}}));
 await assert.rejects(verifyDrainEvidence({...args,expected:{...expected,operation:{...expected.operation,phase:'committing'}}}));
 await assert.rejects(verifyDrainEvidence({...args,readerPublicKey:o.key}));
 await assert.rejects(verifyDrainEvidence({...args,readerPublicKey:o.key,readerSignature:o.sig,ownerPublicKey:r.key,ownerSignature:r.sig}));
 await assert.rejects(verifyDrainEvidence({...args,record:{...record,status:'NO_RECEIPT_OBSERVED'}}));
});
