import test from 'node:test';
import assert from 'node:assert/strict';
import {exportCandidate} from '../scripts/firestore-backup-export.mjs';
import {syntheticSeed} from '../backend/firestore-seed.mjs';
import {documentFields} from '../backend/firestore-rest.mjs';
import {verifyCandidateBackup} from '../scripts/firestore-backup-format.mjs';
const base='projects/optovik-n99-staging/databases/(default)/documents',now=1800000000000;
function fixture({unknown=false,wrongFields=false,paginate=false}={}){
 const docs=syntheticSeed('testadmin'),calls=[];
 if(paginate)for(let i=0;i<101;i++)docs.set('n99Customers/test-'+String(i).padStart(3,'0'),{name:'Synthetic'});
 const fetcher=async(url,opt)=>{
  const b=JSON.parse(opt.body);calls.push({url,b});
  assert.equal(opt.method,'POST');assert.equal(opt.redirect,'error');
  assert.equal(b.readTime,new Date(now-5000).toISOString());
  assert.equal(opt.headers['X-Goog-User-Project'],'optovik-n99-staging');
  assert.ok(url.startsWith('https://firestore.googleapis.com/v1/'+base+':'));
  if(url.endsWith(':listCollectionIds'))return Response.json({collectionIds:unknown?['unexpected']:['n99Settings','n99Categories','n99Admins',...(docs.has('n99StudioQuota/global')?['n99StudioQuota']:[])]});
  assert.ok(url.endsWith(':runQuery'));
  const q=b.structuredQuery,c=q.from[0].collectionId,after=q.startAt?.values[0].referenceValue;
  const rows=[...docs].filter(([p])=>c==='products'?p.includes('/products/'):p.startsWith(c+'/')&&p.split('/').length===2).sort(([a],[b])=>a.localeCompare(b)).filter(([p])=>!after||base+'/'+p>after).slice(0,q.limit).map(([p,v])=>({document:{name:base+'/'+p,fields:{...documentFields(p,v),...(wrongFields?{extra:{stringValue:'x'}}:{})}}}));
  return Response.json(rows.length?rows:[{readTime:b.readTime}]);
 };
 return {docs,calls,fetcher};
}
test('read-only export uses a single snapshot time, pages and preserves archived products',async()=>{
 const f=fixture({paginate:true});
 const out=await exportCandidate({token:'synthetic',fetcher:f.fetcher,clock:()=>now});
 assert.equal(verifyCandidateBackup(out).documents,f.docs.size);
 assert.equal(f.calls.filter(c=>c.b.structuredQuery?.from[0].collectionId==='n99Customers').length,2);
 assert.deepEqual(new Map(out.documents.map(d=>[d.path,d.value])),f.docs);
});
test('unknown root or unexpected fields fail closed',async()=>{
 for(const opts of [{unknown:true},{wrongFields:true}]){
  const f=fixture(opts);
  await assert.rejects(exportCandidate({token:'synthetic',fetcher:f.fetcher,clock:()=>now}));
 }
});


test('Payme ledger is exported and linked to the order; missing or inconsistent payment fails backup',async()=>{
 const f=fixture();
 const id='-PAYMEBACKUPAAAAAAAA',tid='backup-payment-1',uid='synthetic-payme';
 const productPath='n99Categories/payme-test/products/part';
 f.docs.set(productPath,{nomi:'Synthetic',narxi:1200,qoldiq:1,revision:2});
 const order={raqam:123456,createdAt:now-60000,updatedAt:now-10000,holat:'yangi',tarix:{yangi:now-60000},tolov:'payme',paymentStatus:'reserved',zaxira:true,items:{'payme-test':{part:{nomi:'Synthetic',narxi:1200,soni:1}}},summa:1200,soni:1,yetkazishNarxi:0,jami:1200};
 const index={uid,holat:'yangi',raqam:order.raqam,createdAt:order.createdAt,jami:1200,soni:1};
 const orderPath='n99Orders/'+id,ledgerPath='n99PaymeTransactions/'+tid;
 const ledger={id:tid,transaction:tid,order_id:id,amount:120000,time:now-10001,create_time:now-10000,perform_time:0,cancel_time:0,state:1,reason:null};
 f.docs.set(orderPath,{order,index,paymeTransaction:tid});
 f.docs.set(ledgerPath,ledger);
 const out=await exportCandidate({token:'synthetic',fetcher:f.fetcher,clock:()=>now});
 assert.equal(verifyCandidateBackup(out).paymeTransactions,1);
 assert.equal(verifyCandidateBackup(out).paymeOrders,1);
 assert.deepEqual(out.documents.find(d=>d.path===ledgerPath).value,ledger);
 assert.equal(f.calls.some(c=>c.b.structuredQuery?.from[0].collectionId==='n99PaymeTransactions'),true);
 for(const mutate of [
  s=>{s.documents=s.documents.filter(d=>d.path!==ledgerPath);},
  s=>{s.documents=s.documents.filter(d=>d.path!==orderPath);},
  s=>{s.documents.find(d=>d.path===ledgerPath).value.amount++;},
  s=>{s.documents.find(d=>d.path===orderPath).value.order.paymentStatus='paid';},
  s=>{s.documents.find(d=>d.path===orderPath).value.order.zaxira=false;},
  s=>{s.documents.find(d=>d.path===ledgerPath).value.reason=4;}
 ]){const bad=structuredClone(out);mutate(bad);assert.throws(()=>verifyCandidateBackup(bad));}
});

test('combined staging backup preserves Studio quota and rejects malformed attempt histories',async()=>{
 const f=fixture();
 f.docs.set('n99StudioQuota/global',{attempts:[now-70000,now-10000]});
 f.docs.set('n99StudioQuota/admin_testadmin',{attempts:[now-10000]});
 const out=await exportCandidate({token:'synthetic',fetcher:f.fetcher,clock:()=>now});
 assert.equal(verifyCandidateBackup(out).studioQuota,2);
 assert.deepEqual(new Map(out.documents.map(d=>[d.path,d.value])),f.docs);
 for(const attempts of [[now],[now-10000,now-20000],Array(21).fill(now-10000)]){
  const bad=structuredClone(out);
  bad.documents.find(d=>d.path==='n99StudioQuota/global').value.attempts=attempts;
  assert.throws(()=>verifyCandidateBackup(bad));
 }
});
