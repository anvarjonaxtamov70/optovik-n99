import test from 'node:test';
import assert from 'node:assert/strict';
import {buildProductionImport} from '../scripts/production-firestore-import.mjs';
import {verifyProductionInventory} from '../scripts/production-target-inventory.mjs';
const root='projects/optovikn99/databases/(default)/documents';
const bytes=Buffer.from(JSON.stringify({tovarlar:{test:{item:{nomi:'Synthetic private product',narxi:100,qoldiq:1}}},settings:{shop:{pickupEnabled:true,courierEnabled:true,courierFee:0,freeDeliveryFrom:0}}}));
const plan=buildProductionImport(bytes);
function fixture(){
 const docs=new Map([...plan.expected].map(([name,fields])=>[name,{name,fields:structuredClone(fields),createTime:'2026-12-05T00:00:00Z'}]));
 const calls=[];let failPagination=false;
 function listing(parent){
  const prefix=parent+'/';return [...docs.keys()].filter(n=>n.startsWith(prefix)).map(n=>n.slice(prefix.length).split('/'));
 }
 const fetcher=async(uri,options)=>{
  const u=new URL(uri),name=decodeURIComponent(u.pathname.slice(4));assert.equal(u.host,'firestore.googleapis.com');assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,'Bearer synthetic');
  const post=options.method==='POST';assert.ok(post||options.method==='GET');
  const params=post?JSON.parse(options.body):Object.fromEntries(u.searchParams);
  assert.equal(params.readTime,'2026-12-05T00:00:09.000Z');calls.push({name,method:options.method});
  const page=rows=>{const i=Number(params.pageToken??0);return {rows:rows.slice(i,i+1),...(i+1<rows.length?{nextPageToken:String(failPagination?i||1:i+1)}:{})};};
  if(post){
   assert.ok(name.endsWith(':listCollectionIds'));
   const parent=name.slice(0,-':listCollectionIds'.length),ids=[...new Set(listing(parent).map(p=>p[0]))].sort();
   const p=page(ids);return Response.json({collectionIds:p.rows,...(p.nextPageToken?{nextPageToken:p.nextPageToken}:{})});
  }
  assert.equal(params.showMissing,'true');const prefix=name+'/';
  const names=[...new Set([...docs.keys()].filter(n=>n.startsWith(prefix)).map(n=>prefix+n.slice(prefix.length).split('/')[0]))].sort();
  const p=page(names);return Response.json({documents:p.rows.map(n=>docs.get(n)??{name:n}),...(p.nextPageToken?{nextPageToken:p.nextPageToken}:{})});
 };
 const run=(options={})=>verifyProductionInventory(bytes,{approvedSha256:plan.sha256,token:'synthetic',emulatorHost:'',clock:()=>Date.parse('2026-12-05T00:00:10Z'),fetcher,...options});
 return {docs,calls,run,breakPagination:()=>{failPagination=true;}};
}
test('exact inventory handles pagination and missing category parent, never activates or leaks payloads',async()=>{
 const f=fixture(),out=await f.run();assert.equal(out.verifiedDocuments,3);assert.equal(out.structuralParents,1);assert.equal(out.productionWrites,0);assert.equal(out.productionReady,false);assert.ok(!JSON.stringify(out).includes('private product'));
});
test('unexpected root, extra sibling, hidden nested document and materialized parent are refused',async()=>{
 for(const [name,code] of [['other/extra','inventory-unexpected-collection'],['n99Settings/extra','inventory-unexpected-document'],['n99Settings/shop/hidden/extra','inventory-unexpected-collection'],['n99Categories/test','inventory-unexpected-document']]){
  const f=fixture(),full=root+'/'+name;f.docs.set(full,{name:full,fields:{payload:{stringValue:'extra'}}});await assert.rejects(f.run(),new RegExp(code));
 }
});
test('missing or altered document including inactive marker never verifies',async()=>{
 const f=fixture();f.docs.delete(root+'/n99Settings/dataset');await assert.rejects(f.run(),/inventory-missing-document/);
 const g=fixture();g.docs.get(root+'/n99Settings/dataset').fields.payload.stringValue='wrong';await assert.rejects(g.run(),/inventory-field-mismatch/);
});
test('wrong source hash, emulator or missing token prevents any network',async()=>{
 const f=fixture();for(const o of [{approvedSha256:'wrong'},{emulatorHost:'localhost'},{token:''}])await assert.rejects(f.run(o));assert.equal(f.calls.length,0);
});
test('repeated page token refuses an incomplete inventory',async()=>{
 const f=fixture();const name=root+'/n99Extra/item';
 // A malformed pagination response is rejected; never treat partial listings as success.
 await assert.rejects(f.run({fetcher:async()=>Response.json({collectionIds:[],nextPageToken:'same'})}),/inventory-limit/);
 assert.equal(f.docs.has(name),false);
});
