// Independent read-only inventory of a small, inactive production import.
// No commit, activation, deletion, or credentials in output.
import {isDeepStrictEqual} from 'node:util';
import {buildProductionImport} from './production-firestore-import.mjs';
const root='projects/optovikn99/databases/(default)/documents';
const origin='https://firestore.googleapis.com/v1/';
const ok=(v,code='inventory-refused')=>{if(!v)throw Error(code);};
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const maxBytes=8*1024*1024;
const node=()=>({fields:null,collections:new Map()});
function expectedTree(expected){
 const top=node();
 for(const [name,fields] of expected){
  ok(name.startsWith(root+'/'));
  const parts=name.slice(root.length+1).split('/');ok(parts.length%2===0);
  let current=top;
  for(let i=0;i<parts.length;i+=2){
   const [collection,id]=parts.slice(i,i+2);
   if(!current.collections.has(collection))current.collections.set(collection,new Map());
   const children=current.collections.get(collection);
   if(!children.has(id))children.set(id,node());
   current=children.get(id);
  }
  ok(current.fields===null);current.fields=fields;
 }
 return top;
}
const urlPath=name=>origin+name.split('/').map(encodeURIComponent).join('/').replace('%28default%29','(default)');
async function boundedJson(response,remaining){
 ok(response.ok,'inventory-http-failed');
 const limit=Math.min(maxBytes,remaining);
 const reader=response.body?.getReader();ok(reader&&limit>0);
 const chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;ok(size<=limit,'inventory-limit');chunks.push(Buffer.from(value));}
 return {data:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))),size};
 }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
}
export async function verifyProductionInventory(bytes,{approvedSha256,token,fetcher=fetch,clock=Date.now,emulatorHost=process.env.FIRESTORE_EMULATOR_HOST}={}){
 const plan=buildProductionImport(bytes);
 ok(!emulatorHost&&approvedSha256===plan.sha256,'inventory-source-mismatch');
 ok(typeof token==='string'&&token.length>0&&token.length<=16384&&!/\s/.test(token),'inventory-token-required');
 const start=clock();ok(Number.isSafeInteger(start)&&start>1000);
 // One fixed read timestamp for all paginated reads. Retry later if commit is newer.
 const readTime=new Date(start-1000).toISOString(),deadline=start+180000;
 let requests=0,total=0,matched=0,missingParents=0;
 const headers={Authorization:'Bearer '+token,'X-Goog-User-Project':'optovikn99','Content-Type':'application/json'};
 async function request(url,method,body){
  const left=deadline-clock();ok(++requests<=1600&&left>0,'inventory-limit');
  const response=await fetcher(url,{method,headers,redirect:'error',signal:AbortSignal.timeout(Math.min(left,15000)),...(body?{body:JSON.stringify(body)}:{})});
  const parsed=await boundedJson(response,16*1024*1024-total);total+=parsed.size;
  ok(rec(parsed.data));return parsed.data;
 }
 async function pages(get,consume){
  let pageToken;const tokens=new Set();
  do{
   const page=await get(pageToken);consume(page);
   const next=page.nextPageToken;
   ok(next===undefined||typeof next==='string'&&next.length<=8192);
   if(next){ok(!tokens.has(next),'inventory-limit');tokens.add(next);}
   pageToken=next;
  }while(pageToken);
 }
 async function walk(parent,wanted){
  const remaining=new Set(wanted.collections.keys());
  await pages(pageToken=>request(urlPath(parent)+':listCollectionIds','POST',{pageSize:100,readTime,...(pageToken?{pageToken}:{})}),page=>{
   const ids=page.collectionIds??[];ok(Array.isArray(ids)&&ids.length<=100);
   for(const id of ids){ok(remaining.delete(id),'inventory-unexpected-collection');}
  });
  ok(remaining.size===0,'inventory-missing-collection');
  for(const [collection,children] of wanted.collections){
   const pending=new Set(children.keys());
   await pages(pageToken=>{
    const query=new URLSearchParams({pageSize:'100',showMissing:'true',readTime,...(pageToken?{pageToken}:{})});
    return request(urlPath(parent+'/'+collection)+'?'+query,'GET');
   },page=>{
    const docs=page.documents??[];ok(Array.isArray(docs)&&docs.length<=100);
    const prefix=parent+'/'+collection+'/';
    for(const doc of docs){
     ok(rec(doc)&&typeof doc.name==='string'&&doc.name.startsWith(prefix));
     const id=doc.name.slice(prefix.length);
     ok(pending.delete(id),'inventory-unexpected-document');
     const expected=children.get(id);
     if(expected.fields===null){
      // A missing ancestor may have subcollections but cannot have its own data.
      ok(!Object.hasOwn(doc,'fields')&&!doc.createTime&&!doc.updateTime,'inventory-unexpected-document');
      missingParents++;
     }else{
      ok(rec(doc.fields)&&isDeepStrictEqual(doc.fields,expected.fields),'inventory-field-mismatch');matched++;
     }
    }
   });
   ok(pending.size===0,'inventory-missing-document');
   for(const [id,child] of children)await walk(parent+'/'+collection+'/'+id,child);
  }
 }
 await walk(root,expectedTree(plan.expected));
 ok(matched===plan.expected.size);
 return {project:'optovikn99',readTime,sourceSha256:plan.sha256,expectedDocuments:plan.expected.size,verifiedDocuments:matched,structuralParents:missingParents,requests,exactInventoryAtReadTime:true,activation:false,productionReady:false,productionWrites:0};
}
