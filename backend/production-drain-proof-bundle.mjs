// Offline preparation of exact proof bytes; no credentials, network, signatures or live mutation.
import {createHash} from 'node:crypto';
import {drainAbortMessage,drainEvidenceMessage} from './production-drain-evidence.mjs';
const need=v=>{if(!v)throw Error('drain-proof-invalid');};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const names=Object.freeze({
 abort:Object.freeze(['maintenanceReadback','fiscalSeal','effectiveIam','credentialIssuance','executionDisabled','oldVersionFencing','anchorCustody','ownerRecoveryScope']),
 reconciliation:Object.freeze(['journalInspection','receiptReadback','readerIdentity','receiptCustody','writerFencing','maintenanceReadback'])
});
export function drainProofNames(kind){need(Object.hasOwn(names,kind));return [...names[kind]];}
export async function prepareDrainProofBundle({kind,record,readArtifact}){
 need(record&&typeof record==='object'&&!Array.isArray(record)&&!Object.hasOwn(record,'evidenceSha256')&&typeof readArtifact==='function');
 const required=drainProofNames(kind),artifacts=[],parsed={};
 for(const name of required){
  const raw=await readArtifact(name);
  need(raw instanceof Uint8Array&&raw.byteLength>0&&raw.byteLength<=16*1024*1024);
  const bytes=Buffer.from(raw);
  artifacts.push({name,bytes:bytes.length,sha256:sha(bytes)});
  if(['maintenanceReadback','fiscalSeal','journalInspection','receiptReadback'].includes(name))parsed[name]=JSON.parse(bytes.toString('utf8'));
 }
 const manifest={format:'n99-drain-proof-manifest-v1',kind,artifacts};
 const signed={...record,evidenceSha256:sha(JSON.stringify(manifest))};
 const message=(kind==='abort'?drainAbortMessage:drainEvidenceMessage)(signed);
 const sameWindow=v=>v&&v.mode==='held'&&v.epoch===record.epoch&&v.batchId===record.batchId&&v.windowId===record.windowId;
 const maintenance=parsed.maintenanceReadback;
 need(sameWindow(maintenance));
 if(kind==='abort'){
  need(maintenance.controlledDrain===true&&maintenance.trackedInFlight===0&&maintenance.uncertain===0&&maintenance.committing===0);
  const seal=parsed.fiscalSeal;
  need(seal?.format==='n99-abort-seal-v1'&&seal.project===record.project&&seal.commit===record.reviewedCommit&&seal.batchId===record.batchId&&seal.windowId===record.windowId&&seal.sealedAt===record.sealedAt&&seal.state==='SEALED_NEVER_STAGED'&&seal.executionDisabled===true&&seal.releasePermitted===false);
 }else{
  const inspection=parsed.journalInspection,receipt=parsed.receiptReadback;
  need(sameWindow(inspection)&&Array.isArray(inspection.unresolved));
  const rows=inspection.unresolved.filter(x=>x?.operationId===record.operationId);
  need(rows.length===1&&rows[0].phase==='uncertain'&&rows[0].attempt===record.attempt&&rows[0].commitSha256===record.commitSha256);
  need(receipt?.status==='COMMIT_RECEIPT_VERIFIED'&&receipt.epoch===record.epoch&&receipt.operationId===record.operationId&&receipt.attempt===record.attempt&&receipt.commitSha256===record.commitSha256&&receipt.checkedAt===record.checkedAt&&receipt.settlementPermitted===false&&receipt.automaticRetryAllowed===false);
 }
 const domain=kind==='abort'?'N99-DRAIN-ABORT-V1:':'N99-DRAIN-EVIDENCE-V1:';
 const roleMessage=role=>Buffer.concat([Buffer.from(domain+role+':'),Buffer.from(message)]).toString('hex');
 return {format:'n99-drain-proof-bundle-v1',record:signed,manifest,signingMessages:{reader:roleMessage('reader'),owner:roleMessage('owner')},liveAuthorization:false,reviewRequired:true,automaticRetryAllowed:false};
}
