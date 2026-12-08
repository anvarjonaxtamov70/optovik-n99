import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {inventoryFiscalInputs} from '../backend/production-fiscal-input-inventory.mjs';
import {fiscalEvidenceNames} from '../backend/production-fiscal-packet.mjs';
import {sealFiscalSnapshot} from '../backend/production-fiscal-backup.mjs';
const readable=async()=>Buffer.from('synthetic evidence, not an approval');
const fixture={format:'n99-fiscal-snapshot-v1',batchId:'a'.repeat(32),marker:{kind:'production',version:1,state:'active',authority:'firestore',legacyWritesFrozen:true,cutoverId:'b'.repeat(32),sourceSha256:'c'.repeat(64)},audit:null,rollback:null,products:[{path:'n99Categories/test/products/item',value:{revision:0,archived:false}}]};
test('inventory distinguishes missing and unreadable and never authorizes',async()=>{
 const report=await inventoryFiscalInputs({readEvidence:async name=>{
  if(name===fiscalEvidenceNames[0])throw Object.assign(Error('/private/path'),{code:'ENOENT'});
  if(name===fiscalEvidenceNames[1])throw Error('private detail');
  return readable();
 }});
 assert.equal(report.readable,8);assert.equal(report.evidence[fiscalEvidenceNames[0]],'MISSING');
 assert.equal(report.evidence[fiscalEvidenceNames[1]],'UNREADABLE');
 assert.equal(report.snapshot,'NOT_SUPPLIED');assert.equal(report.productionAuthorized,false);
 assert.equal(report.inputsReadable,false);assert.equal(report.productionWrites,0);
 assert.doesNotMatch(JSON.stringify(report),/private detail|private\/path|synthetic evidence/);
});
test('non-scoped backup does not read a key',async()=>{
 const r=await inventoryFiscalInputs({readEvidence:readable,readEnvelope:async()=>Buffer.from('N99RAW test'),readKey:async()=>{assert.fail('must not read key');}});
 assert.equal(r.snapshot,'NOT_SCOPED_ENVELOPE');assert.equal(r.inputsReadable,false);
});
test('authenticated scoped format readable but never approval',async()=>{
 const key=randomBytes(32),{envelope}=sealFiscalSnapshot(fixture,key);
 const supplied=Buffer.from(key);
 const r=await inventoryFiscalInputs({readEvidence:readable,readEnvelope:async()=>Buffer.from(envelope),readKey:async()=>supplied});
 assert.equal(r.snapshot,'SCOPED_FORMAT_VALID');assert.equal(r.readable,10);assert.equal(r.inputsReadable,true);
 assert.equal(r.externalVerificationRequired,true);assert.equal(r.productionAuthorized,false);assert.equal(r.productionWrites,0);
 assert.ok(supplied.every(b=>b===0));
});
test('tampered envelope and partial input fail closed',async()=>{
 const key=randomBytes(32),{envelope}=sealFiscalSnapshot(fixture,key);envelope[envelope.length-1]^=1;
 const r=await inventoryFiscalInputs({readEvidence:readable,readEnvelope:async()=>envelope,readKey:async()=>Buffer.from(key)});
 assert.equal(r.snapshot,'INVALID');assert.equal(r.inputsReadable,false);
 const partial=await inventoryFiscalInputs({readEvidence:async()=>Buffer.alloc(0),readKey:async()=>Buffer.from(key)});
 assert.equal(partial.readable,0);assert.equal(partial.snapshot,'INVALID');assert.equal(partial.productionAuthorized,false);
});
