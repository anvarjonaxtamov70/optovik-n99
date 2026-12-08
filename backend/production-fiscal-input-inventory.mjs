// Aggregate-only offline input inventory; never an authorization gate.
import {createHash} from 'node:crypto';
import {fiscalEvidenceNames} from './production-fiscal-packet.mjs';
import {openFiscalSnapshot} from './production-fiscal-backup.mjs';
const MAX=2*1024*1024;
const MAGIC=Buffer.from('N99FISCAL1');
export async function inventoryFiscalInputs({readEvidence,readEnvelope,readKey}){
 const evidence={};
 for(const name of fiscalEvidenceNames){
  let bytes;
  try{
   bytes=await readEvidence(name,MAX);
   evidence[name]=Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=MAX?'READABLE':'UNREADABLE';
  }catch(e){evidence[name]=e?.code==='ENOENT'?'MISSING':'UNREADABLE';}
  finally{if(Buffer.isBuffer(bytes))bytes.fill(0);}
 }
 let snapshot='NOT_SUPPLIED',envelope,key;
 if(readEnvelope||readKey){
  snapshot='INVALID';
  try{
   if(typeof readEnvelope!=='function'||typeof readKey!=='function')throw Error('pair');
   envelope=await readEnvelope(8*1024*1024+64);
   if(!Buffer.isBuffer(envelope)||envelope.length>8*1024*1024+64)throw Error('size');
   if(!envelope.subarray(0,MAGIC.length).equals(MAGIC))snapshot='NOT_SCOPED_ENVELOPE';
   else{
    key=await readKey(32);
    openFiscalSnapshot(envelope,key,createHash('sha256').update(envelope).digest('hex'));
    snapshot='SCOPED_FORMAT_VALID';
   }
  }catch{/* invalid input; do not disclose paths or errors */}
  finally{if(Buffer.isBuffer(key))key.fill(0);if(Buffer.isBuffer(envelope))envelope.fill(0);}
 }
 const readable=Object.values(evidence).filter(s=>s==='READABLE').length;
 return {evidence,readable,required:fiscalEvidenceNames.length,snapshot,inputsReadable:readable===fiscalEvidenceNames.length&&snapshot==='SCOPED_FORMAT_VALID',externalVerificationRequired:true,productionAuthorized:false,productionWrites:0};
}
