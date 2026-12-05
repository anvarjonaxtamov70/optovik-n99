// Offline only: distinguish formatting drift from actual data changes. Never approve a draft.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {openBackup} from './backup-crypto.mjs';
import {buildProductionImport} from './production-firestore-import.mjs';
import {planFiscalAssignments} from '../backend/fiscal-template-planner.mjs';
import {auditFiscalCatalog} from '../backend/payme-fiscal-audit.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const check=v=>{if(!v)throw Error('cutover-review-refused');};
const own=(v,k)=>rec(v)&&Object.hasOwn(v,k)?v[k]:undefined;
const productMap=root=>new Map(Object.entries(root.tovarlar).flatMap(([cat,group])=>Object.entries(group).map(([id,p])=>[JSON.stringify([cat,id]),p])));
const orderMap=root=>new Map(Object.entries(root.orders??{}).flatMap(([uid,group])=>Object.entries(group).map(([id,o])=>[JSON.stringify([uid,id]),o])));
function diff(a,b){
 let added=0,removed=0,changed=0;
 for(const [k,v] of a){if(!b.has(k))removed++;else if(!isDeepStrictEqual(v,b.get(k)))changed++;}
 for(const k of b.keys())if(!a.has(k))added++;
 return {added,removed,changed};
}
export function reviewCutoverSnapshots(previous,previousKey,current,currentKey,draft){
 let a,b,simBytes;
 try{
  a=openBackup(previous,previousKey).bytes;b=openBackup(current,currentKey).bytes;
  const old=JSON.parse(a.toString('utf8')),fresh=JSON.parse(b.toString('utf8'));
  const oldHash=hash(a),newHash=hash(b);
  check(exact(draft,['status','sourceSha256','classificationSource','approvalRef','vatStatus','packageMappingStatus','template','assignments','productionAuthorized'])&&draft.status==='DRAFT_NOT_APPROVED'&&draft.sourceSha256===oldHash&&draft.approvalRef===null&&draft.productionAuthorized===false&&draft.vatStatus==='REQUIRES_CONFIRMATION'&&draft.packageMappingStatus==='REQUIRES_PROVIDER_VALIDATION');
  check(draft.classificationSource==='https://tasnif.soliq.uz/attribute/08512001010000000'&&exact(draft.template,['id','label','fiscalCandidate'])&&draft.template.id==='n99-headlights-v1'&&isDeepStrictEqual(draft.template.fiscalCandidate,{mxik:'08512001010000000',packageCode:'1350743',vatPercent:0}));
  const manifest={version:1,templates:[{id:draft.template.id,label:draft.template.label,approvalRef:'SIMULATION-ONLY-NOT-APPROVED',fiscal:draft.template.fiscalCandidate}],assignments:draft.assignments};
  const expected=new Map([['N99-F101','Old fara Cobalt (chap)'],['N99-F102','Old fara Gentra (chap)'],['N99-F103','Old fara Lacetti (chap)'],['N99-F104','Old fara Nexia 2 (chap)'],['N99-F105','Old fara Damas (chap)']]);
  check(Array.isArray(manifest.assignments)&&manifest.assignments.length===5);
  for(const assignment of manifest.assignments){
   const p=own(own(old.tovarlar,assignment.cat),assignment.id);
   const article=p?.artikul??p?.article;
   check(assignment.cat==='optika'&&expected.has(article)&&expected.get(article)===p?.nomi&&p.archived!==true);
   expected.delete(article);
  }
  check(expected.size===0&&planFiscalAssignments(old,manifest).safe);
  const products=diff(productMap(old),productMap(fresh)),orders=diff(orderMap(old),orderMap(fresh));
  const roots=diff(new Map(Object.entries(old)),new Map(Object.entries(fresh)));
  const currentPlan=planFiscalAssignments(fresh,manifest);
  const sameProducts=products.added===0&&products.removed===0&&products.changed===0;
  const catalog=auditFiscalCatalog(fresh);
  const draftStillMatches=sameProducts&&currentPlan.safe&&catalog.active===5;
  const rawPlan=buildProductionImport(b);
  let simulation=null;
  if(draftStillMatches){
   const simulated=structuredClone(fresh);
   for(const patch of currentPlan.patches)simulated.tovarlar[patch.cat][patch.id].fiscal=patch.patch.fiscal;
   const audit=auditFiscalCatalog(simulated);
   check(audit.formatReady&&audit.valid===5&&audit.distinctMxik===1);
   simBytes=Buffer.from(JSON.stringify(simulated));
   const sim=buildProductionImport(simBytes);
   simulation={fiscalValid:audit.valid,distinctMxik:audit.distinctMxik,totalWrites:sim.report.totalWrites,simulationOnly:true};
  }
  return {previousSha256:oldHash,currentSha256:newHash,byteIdentical:oldHash===newHash,semanticIdentical:isDeepStrictEqual(old,fresh),products,orders,roots,draftStillMatches,simulation,rawMigration:{documents:rawPlan.report.documents,totalWrites:rawPlan.report.totalWrites},approvalRecorded:false,productionReady:false,productionWrites:0};
 }finally{a?.fill(0);b?.fill(0);simBytes?.fill(0);}
}
