// Review-only logical backup of the PR87 application's KV schema.
// No deploy configuration, storage writes, restore operation or release authorization.
import {transition,N99DrainJournal,N99DrainAnchor} from './production-drain.mjs';
const JKEY='n99-drain-v1', AKEY='n99-drain-anchor-v1';
const JURL='https://n99-drain.internal/backup-v1';
const AURL='https://n99-anchor.internal/backup-v1';
export const BACKUP_PATH='/internal/n99-drain/backup-v1';
const CTRL='https://internal.test'+BACKUP_PATH;
const MAX_ROWS=1024, MAX_BYTES=4*1024*1024, PAGE=4;
const encoder=new TextEncoder();
const need=v=>{if(!v)throw Error('logical-backup-unavailable');};
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const exact=(v,keys)=>obj(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const bytes=v=>encoder.encode(v).byteLength;
function canonical(value){
 // Bound traversal and serialization before building a large output string.
 const limit=9*1024*1024,chunks=[];let size=0,nodes=0;
 const add=s=>{size+=s.length;need(size<=limit);chunks.push(s);};
 const visit=(v,depth)=>{
  need(depth<=24&&++nodes<=200000);
  if(typeof v==='string'){need(v.length<=MAX_BYTES);add(JSON.stringify(v));return;}
  if(v===null||typeof v==='boolean'){add(JSON.stringify(v));return;}
  if(typeof v==='number'){need(Number.isSafeInteger(v)&&!Object.is(v,-0));add(JSON.stringify(v));return;}
  if(Array.isArray(v)){
   need(v.length<=MAX_ROWS*8&&Object.keys(v).length===v.length&&Object.getOwnPropertySymbols(v).length===0);
   add('[');
   for(let i=0;i<v.length;i++){need(Object.hasOwn(v,i));if(i)add(',');visit(v[i],depth+1);}
   add(']');return;
  }
  need(obj(v)&&Object.getOwnPropertySymbols(v).length===0);
  const keys=Object.keys(v).sort();need(keys.length<=MAX_ROWS*8&&Object.getOwnPropertyNames(v).length===keys.length);
  add('{');for(let i=0;i<keys.length;i++){
   const k=keys[i];need(k.length<=MAX_BYTES);if(i)add(',');add(JSON.stringify(k));add(':');visit(v[k],depth+1);
  }add('}');
 };
 visit(value,0);return chunks.join('');
}
async function sha(s){
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
}
function specOK(p){
 return exact(p,['epoch','windowId','batchId','reviewedCommit'])&&hex(p.epoch,64)&&hex(p.windowId,32)&&hex(p.batchId,32)&&hex(p.reviewedCommit,40);
}
function same(a,b){return hex(a,64)&&hex(b,64)&&Array.from(a).reduce((x,c,i)=>x|(c.charCodeAt(0)^b.charCodeAt(i)),0)===0;}
function enabled(e){
 return e.N99_DRAIN_BACKUP_READ_ENABLED==='enabled'&&e.N99_DRAIN_BOOTSTRAP==='disabled'&&
  hex(e.N99_DRAIN_BACKUP_READ_TOKEN,64)&&hex(e.N99_DRAIN_INTERNAL_ADMIN_TOKEN,64)&&
  !same(e.N99_DRAIN_BACKUP_READ_TOKEN,e.N99_DRAIN_INTERNAL_ADMIN_TOKEN)&&
  !same(e.N99_DRAIN_BACKUP_READ_TOKEN,e.N99_DRAIN_ADMIN_TOKEN);
}
function pinned(e,p){need(enabled(e)&&specOK(p)&&p.epoch===e.N99_DRAIN_EPOCH&&p.reviewedCommit===e.N99_DRAIN_REVIEWED_COMMIT);}
function internal(req,e,url){
 need(req.method==='POST'&&req.url===url&&enabled(e));
 need(same(req.headers.get('N99-Drain-Internal-Admin'),e.N99_DRAIN_INTERNAL_ADMIN_TOKEN));
 need(same(req.headers.get('N99-Backup-Read-Token'),e.N99_DRAIN_BACKUP_READ_TOKEN));
}
async function readSpec(req){
 need(req.body);const reader=req.body.getReader(),parts=[];let n=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;need(n<=1024);parts.push(value);}
 }finally{await reader.cancel().catch(()=>{});}
 const all=new Uint8Array(n);let off=0;for(const a of parts){all.set(a,off);off+=a.byteLength;}
 const p=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));need(specOK(p));return p;
}
function auditOK(key,value,epoch){
 const rec=value?.record;
 const base=obj(value)&&obj(rec)&&rec.epoch===epoch&&hex(value.readerSignature,128)&&hex(value.ownerSignature,128)&&
  hex(value.readerPublicKey,64)&&hex(value.ownerPublicKey,64)&&value.readerPublicKey!==value.ownerPublicKey;
 if(key.startsWith('n99-reconciliation-v1:'))return base&&rec.format==='n99-drain-reconciliation-v1'&&hex(rec.operationId,32)&&
  key==='n99-reconciliation-v1:'+rec.operationId&&Number.isSafeInteger(value.settledAt)&&value.settledAt>0;
 if(key.startsWith('n99-abort-release-v1:'))return base&&rec.format==='n99-drain-abort-v1'&&hex(rec.windowId,32)&&
  key==='n99-abort-release-v1:'+rec.windowId&&obj(value.seal)&&Number.isSafeInteger(value.releasedAt)&&value.releasedAt>0;
 return false;
}
function validateRows(kind,rows,p){
 need(specOK(p)&&Array.isArray(rows)&&rows.length>0&&rows.length<=MAX_ROWS&&bytes(canonical(rows))<=MAX_BYTES);
 let last='',state;
 for(const row of rows){
  need(Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&row[0]>last);
  const [key,value]=row;last=key;
  if(kind==='anchor'){need(key===AKEY&&value===p.epoch);continue;}
  need(kind==='journal');
  if(key===JKEY){state=value;continue;}
  need(auditOK(key,value,p.epoch));
 }
 if(kind==='anchor'){need(rows.length===1);return;}
 need(state?.epoch===p.epoch&&state.windowId===p.windowId&&state.batchId===p.batchId);
 const status=transition(state,{type:'status'}).status;
 need(status.controlledDrain&&status.trackedInFlight===0&&status.uncertain===0&&status.committing===0&&state.usedWindows.includes(p.windowId));
}
// Read every KV entry within one transaction, no writes. Unknown entries, active
// alarms, non-JSON values or capacity overflow abort rather than omit data.
export async function readLogicalRows(storage,kind,p){
 need(specOK(p)&&['journal','anchor'].includes(kind)&&await storage.getAlarm()===null);
 const rows=await storage.transaction(async tx=>{
  const all=[];let last='',size=2;
  while(true){
   const page=await tx.list({limit:PAGE,...(last?{startAfter:last}:{})});
   need(page instanceof Map&&page.size<=PAGE);
   for(const [key,value] of page){
    need(typeof key==='string'&&key>last&&all.length<MAX_ROWS);
    const raw=canonical([key,value]);size+=bytes(raw)+1;need(size<=MAX_BYTES);
    all.push(JSON.parse(raw));last=key;
   }
   if(page.size<PAGE)break;
  }
  validateRows(kind,all,p);return all;
 });
 need(await storage.getAlarm()===null);return rows;
}
export async function buildLogicalBackup(p,journal,anchor,observedAt=Date.now()){
 validateRows('journal',journal,p);validateRows('anchor',anchor,p);
 need(Number.isSafeInteger(observedAt)&&observedAt>0);
 const payload={format:'n99-logical-backup-v1',scope:p,observedAt,journal,anchor,
  limitations:{nativeSQLiteExport:false,atomicAcrossObjects:false,historicalCustodyVerified:false,liveRestore:false,releaseAuthorized:false}};
 return {payload,sha256:await sha(canonical(payload))};
}
export async function verifyLogicalBackup(bundle,expected){
 need(exact(bundle,['payload','sha256'])&&hex(bundle.sha256,64)&&specOK(expected));
 const p=bundle.payload;
 need(exact(p,['format','scope','observedAt','journal','anchor','limitations'])&&p.format==='n99-logical-backup-v1'&&canonical(p.scope)===canonical(expected));
 const rebuilt=await buildLogicalBackup(expected,p.journal,p.anchor,p.observedAt);
 need(canonical(p)===canonical(rebuilt.payload)&&bundle.sha256===rebuilt.sha256);
 return {status:'LOGICAL_BACKUP_VERIFIED',journalEntries:p.journal.length,anchorEntries:p.anchor.length,
  releaseAuthorized:false,nativeSQLiteExport:false,historicalCustodyVerified:false};
}
const response=(v,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const requestOptions=(e,p)=>({method:'POST',headers:{'Content-Type':'application/json',
 'N99-Drain-Internal-Admin':e.N99_DRAIN_INTERNAL_ADMIN_TOKEN,'N99-Backup-Read-Token':e.N99_DRAIN_BACKUP_READ_TOKEN},body:JSON.stringify(p)});
export function createBackupAnchor(Base){
 if(typeof Base!=='function')throw Error('missing original class');
 return class BackupReviewAnchor extends Base{
 #backupEnv; #backupStorage;
 constructor(state,env){super(state,env);this.#backupEnv=env;this.#backupStorage=state.storage;}
 async fetch(req){
  if(this.#backupEnv.N99_DRAIN_BACKUP_READ_ENABLED!=='enabled'||new URL(req.url).pathname!=='/backup-v1')return super.fetch(req);
  try{internal(req,this.#backupEnv,AURL);const p=await readSpec(req);pinned(this.#backupEnv,p);
   return response({rows:await readLogicalRows(this.#backupStorage,'anchor',p)});
  }catch{return response({error:'logical-backup-unavailable'},409);}
 }
};
}
export function createBackupJournal(Base){
 if(typeof Base!=='function')throw Error('missing original class');
 return class BackupReviewJournal extends Base{
 #backupEnv; #backupStorage;
 constructor(state,env){super(state,env);this.#backupEnv=env;this.#backupStorage=state.storage;}
 async fetch(req){
  if(this.#backupEnv.N99_DRAIN_BACKUP_READ_ENABLED!=='enabled'||new URL(req.url).pathname!=='/backup-v1')return super.fetch(req);
  try{
   internal(req,this.#backupEnv,JURL);const p=await readSpec(req);pinned(this.#backupEnv,p);
   const ns=this.#backupEnv.N99_DRAIN_ANCHOR,anchor=ns.get(ns.idFromName('optovikn99-drain-anchor-v1'));
   const readAnchor=async()=>{
    const r=await anchor.fetch(AURL,requestOptions(this.#backupEnv,p));need(r.status===200);
    const v=await r.json();need(exact(v,['rows']));validateRows('anchor',v.rows,p);return v.rows;
   };
   const a1=await readAnchor(),j1=await readLogicalRows(this.#backupStorage,'journal',p);
   const a2=await readAnchor(),j2=await readLogicalRows(this.#backupStorage,'journal',p);
   need(canonical(a1)===canonical(a2)&&canonical(j1)===canonical(j2));
   return response(await buildLogicalBackup(p,j2,a2));
  }catch{return response({error:'logical-backup-unavailable'},409);}
 }
};
}
// Private control service binding only; never add this to a public/business Worker.
export async function privateBackupControl(req,e){
 try{
  need(req.method==='POST'&&req.url===CTRL&&e.N99_DRAIN_PRIVATE_CONTROL==='enabled'&&enabled(e)&&hex(e.N99_DRAIN_ADMIN_TOKEN,64));
  need(same(req.headers.get('Authorization')?.slice(7),e.N99_DRAIN_ADMIN_TOKEN)&&req.headers.get('Authorization')?.startsWith('Bearer '));
  need(same(req.headers.get('N99-Backup-Read-Token'),e.N99_DRAIN_BACKUP_READ_TOKEN));
  const p=await readSpec(req);pinned(e,p);
  const ns=e.N99_DRAIN_JOURNAL,stub=ns.get(ns.idFromName('optovikn99-business-drain-v1'));
  const r=await stub.fetch(JURL,requestOptions(e,p));need(r.status===200);
  const bundle=await r.json();await verifyLogicalBackup(bundle,p);return response(bundle);
 }catch{return response({error:'logical-backup-unavailable'},403);}
}
// Existing control surface remains identical unless the new flag is deliberately enabled.
// Fail closed on unexpected default export or handler shape.
export function preserveControl(original){
 need(original!==null&&Object.getPrototypeOf(original)===Object.prototype&&
      Reflect.ownKeys(original).length===1&&Object.hasOwn(original,'fetch')&&typeof original.fetch==='function');
 return {fetch(req,env,ctx){
  if(env?.N99_DRAIN_BACKUP_READ_ENABLED==='enabled'&&new URL(req.url).pathname===BACKUP_PATH)
   return privateBackupControl(req,env);
  return original.fetch.call(original,req,env,ctx);
 }};
}

// Retained PR88 review exports; callers may instead supply original live classes.
export const BackupReviewAnchor=createBackupAnchor(N99DrainAnchor);
export const BackupReviewJournal=createBackupJournal(N99DrainJournal);
