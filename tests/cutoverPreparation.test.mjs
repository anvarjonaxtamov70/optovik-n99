import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {sealBackup} from '../scripts/backup-crypto.mjs';
import {reviewCutoverSnapshots} from '../scripts/cutover-snapshot-review.mjs';
const read=p=>JSON.parse(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
test('freeze rules preserve all original read and validation rules while disabling every client write',()=>{
 const original=read('database.rules.json'),frozen=read('database.freeze.rules.json');
 let writes=0;
 function walk(o,f){assert.deepEqual(Object.keys(o),Object.keys(f));for(const k of Object.keys(o)){if(k==='.write'){writes++;assert.equal(f[k],false);}else if(o[k]&&typeof o[k]==='object')walk(o[k],f[k]);else assert.deepEqual(f[k],o[k]);}}
 walk(original,frozen);assert.ok(writes>1);assert.equal(frozen.rules['.write'],false);
 assert.deepEqual(read('firebase.freeze.json'),{database:{rules:'database.freeze.rules.json'}});
 assert.equal(read('firebase.json').database.rules,'database.rules.json');
});
function fixture(){
 const names=['Cobalt','Gentra','Lacetti','Nexia 2','Damas'];
 const products=Object.fromEntries(names.map((n,i)=>['p'+i,{nomi:'Old fara '+n+' (chap)',artikul:'N99-F10'+(i+1),narxi:100,qoldiq:1}]));
 const root={tovarlar:{optika:products},settings:{shop:{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0},private:{secret:'private-value'}}};
 const key=randomBytes(32),bytes=Buffer.from(JSON.stringify(root)),old=sealBackup(bytes,key);
 const draft={status:'DRAFT_NOT_APPROVED',sourceSha256:createHash('sha256').update(bytes).digest('hex'),classificationSource:'https://tasnif.soliq.uz/attribute/08512001010000000',approvalRef:null,vatStatus:'REQUIRES_CONFIRMATION',packageMappingStatus:'REQUIRES_PROVIDER_VALIDATION',template:{id:'n99-headlights-v1',label:'Automobile headlights',fiscalCandidate:{mxik:'08512001010000000',packageCode:'1350743',vatPercent:0}},assignments:Object.entries(products).map(([id,p])=>({cat:'optika',id,expectedName:p.nomi,expectedRevision:0,templateId:'n99-headlights-v1'})),productionAuthorized:false};
 const run=(fresh=root,d=draft)=>reviewCutoverSnapshots(old,key,sealBackup(Buffer.from(JSON.stringify(fresh,null,2)),key),key,d);
 return {root,draft,run};
}
test('formatting-only differences preserve draft simulation but cannot grant production approval',()=>{
 const f=fixture(),r=f.run();assert.equal(r.byteIdentical,false);assert.equal(r.semanticIdentical,true);assert.equal(r.draftStillMatches,true);assert.equal(r.simulation.fiscalValid,5);assert.equal(r.productionWrites,0);assert.equal(r.productionReady,false);assert.equal(r.approvalRecorded,false);assert.ok(!JSON.stringify(r).includes('private-value'));
});
test('changed stock, new product or revision drift invalidates earlier draft',()=>{
 const f=fixture();f.root.tovarlar.optika.p0.qoldiq=2;let r=f.run();assert.equal(r.products.changed,1);assert.equal(r.draftStillMatches,false);assert.equal(r.simulation,null);
 f.root.tovarlar.optika.p5={nomi:'New synthetic product',narxi:100,qoldiq:1};r=f.run();assert.equal(r.products.added,1);assert.equal(r.draftStillMatches,false);
});
test('draft hash mismatch or fabricated approval cannot pass comparison',()=>{
 const f=fixture();for(const d of [{...f.draft,sourceSha256:'wrong'},{...f.draft,approvalRef:'fake'},{...f.draft,productionAuthorized:true}])assert.throws(()=>f.run(f.root,d));
});
