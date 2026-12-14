// Role-separated signed authorization; this verifier alone never mutates storage.
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[0-9a-f]+$/.test(x);
const requireValue=x=>{if(!x)throw Error('invalid-drain-evidence');};
const bytes=x=>Uint8Array.from(x.match(/../g),v=>parseInt(v,16));
const fields=['format','project','reviewedCommit','epoch','batchId','windowId','operationId','attempt','commitSha256','checkedAt','expiresAt','status','evidenceSha256','action'];
export function drainEvidenceMessage(record){
 requireValue(record&&typeof record==='object'&&Object.keys(record).length===fields.length&&fields.every(k=>Object.hasOwn(record,k)));
 requireValue(record.format==='n99-drain-reconciliation-v1'&&record.project==='optovikn99'&&hex(record.reviewedCommit,40)&&hex(record.epoch,64)&&hex(record.batchId,32)&&hex(record.windowId,32)&&hex(record.operationId,32)&&hex(record.commitSha256,64)&&hex(record.evidenceSha256,64));
 requireValue(Number.isSafeInteger(record.attempt)&&record.attempt>=1&&record.attempt<=4&&Number.isSafeInteger(record.checkedAt)&&Number.isSafeInteger(record.expiresAt)&&record.checkedAt>0&&record.expiresAt>record.checkedAt&&record.expiresAt-record.checkedAt<=300000);
 requireValue(record.status==='COMMIT_RECEIPT_VERIFIED'&&record.action==='SETTLE_CONFIRMED_OPERATION');
 return new TextEncoder().encode(JSON.stringify(fields.map(k=>record[k])));
}
export async function verifyDrainEvidence({record,readerSignature,ownerSignature,readerPublicKey,ownerPublicKey,expected,now=Date.now()}){
 const message=drainEvidenceMessage(record);
 requireValue(Number.isSafeInteger(now)&&record.checkedAt<=now&&now<record.expiresAt);
 requireValue(expected?.mode==='held'&&expected?.operation?.phase==='uncertain'&&record.reviewedCommit===expected.reviewedCommit&&record.epoch===expected.epoch&&record.batchId===expected.batchId&&record.windowId===expected.windowId&&record.operationId===expected.operation.operationId&&record.attempt===expected.operation.attempt&&record.commitSha256===expected.operation.commitSha256);
 requireValue(hex(readerPublicKey,64)&&hex(ownerPublicKey,64)&&readerPublicKey!==ownerPublicKey&&hex(readerSignature,128)&&hex(ownerSignature,128));
 const verify=async(key,sig,role)=>{
  const publicKey=await crypto.subtle.importKey('raw',bytes(key),{name:'Ed25519'},false,['verify']);
  const domain=new TextEncoder().encode('N99-DRAIN-EVIDENCE-V1:'+role+':');
  const signed=new Uint8Array(domain.length+message.length);signed.set(domain);signed.set(message,domain.length);
  return crypto.subtle.verify('Ed25519',publicKey,bytes(sig),signed);
 };
 requireValue(await verify(readerPublicKey,readerSignature,'reader')&&await verify(ownerPublicKey,ownerSignature,'owner'));
 return {status:'SIGNATURES_VERIFIED',operationId:record.operationId,commitSha256:record.commitSha256,evidenceSha256:record.evidenceSha256,settlementPermitted:false,automaticRetryAllowed:false};
}

const abortFields=['format','project','reviewedCommit','epoch','batchId','windowId','sealedAt','checkedAt','expiresAt','evidenceSha256','action'];
export function drainAbortMessage(record){
 requireValue(record&&typeof record==='object'&&Object.keys(record).length===abortFields.length&&abortFields.every(k=>Object.hasOwn(record,k)));
 requireValue(record.format==='n99-drain-abort-v1'&&record.project==='optovikn99'&&record.action==='RELEASE_NEVER_STAGED_WINDOW'&&hex(record.reviewedCommit,40)&&hex(record.epoch,64)&&hex(record.batchId,32)&&hex(record.windowId,32)&&hex(record.evidenceSha256,64));
 requireValue([record.sealedAt,record.checkedAt,record.expiresAt].every(Number.isSafeInteger)&&record.sealedAt>0&&record.checkedAt>=record.sealedAt&&record.expiresAt>record.checkedAt&&record.expiresAt-record.checkedAt<=300000);
 return new TextEncoder().encode(JSON.stringify(abortFields.map(k=>record[k])));
}
export async function verifyDrainAbort({record,readerSignature,ownerSignature,readerPublicKey,ownerPublicKey,expected,seal,now=Date.now()}){
 const message=drainAbortMessage(record);
 requireValue(Number.isSafeInteger(now)&&record.checkedAt<=now&&now<record.expiresAt);
 requireValue(expected?.mode==='held'&&expected.controlledDrain===true&&record.reviewedCommit===expected.reviewedCommit&&record.epoch===expected.epoch&&record.batchId===expected.batchId&&record.windowId===expected.windowId);
 requireValue(seal?.format==='n99-abort-seal-v1'&&seal.project===record.project&&seal.batchId===record.batchId&&seal.windowId===record.windowId&&seal.commit===record.reviewedCommit&&seal.sealedAt===record.sealedAt&&seal.state==='SEALED_NEVER_STAGED'&&seal.executionDisabled===true&&seal.releasePermitted===false&&seal.noOpenFinalWindow===true&&seal.noActivePacket===true&&Number.isSafeInteger(seal.observedAt)&&seal.observedAt>=record.checkedAt&&seal.observedAt<=now&&now-seal.observedAt<=10000);
 requireValue(hex(readerPublicKey,64)&&hex(ownerPublicKey,64)&&readerPublicKey!==ownerPublicKey&&hex(readerSignature,128)&&hex(ownerSignature,128));
 const verify=async(key,sig,role)=>{
  const publicKey=await crypto.subtle.importKey('raw',bytes(key),{name:'Ed25519'},false,['verify']);
  const domain=new TextEncoder().encode('N99-DRAIN-ABORT-V1:'+role+':');
  const signed=new Uint8Array(domain.length+message.length);signed.set(domain);signed.set(message,domain.length);
  return crypto.subtle.verify('Ed25519',publicKey,bytes(sig),signed);
 };
 requireValue(await verify(readerPublicKey,readerSignature,'reader')&&await verify(ownerPublicKey,ownerSignature,'owner'));
 return {status:'ABORT_SIGNATURES_VERIFIED',automaticRetryAllowed:false};
}
