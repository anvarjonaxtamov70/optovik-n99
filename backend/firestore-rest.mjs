// Firestore REST transaction runner for the isolated staging project only.
// No service key, client token or credentials are stored here. Never import from the app.
import {validateProductFiscal} from './payme-fiscal.mjs';
import {validOrderId} from './payme-protocol.mjs';
const STAGING_DATABASE='projects/optovik-n99-staging/databases/(default)';
const PRODUCTION_DATABASE='projects/optovikn99/databases/(default)';
const fail=(message,status=503)=>{throw Object.assign(new Error(message),{status});};
const documentPath=path=>{
  if(typeof path!=='string'||!/^n99[A-Za-z]+\/[A-Za-z0-9_%.!~*'()-]+(?:\/products\/[A-Za-z0-9_%.!~*'()-]+)?$/.test(path))fail('invalid-document-path',400);
  return path.split('/').map(encodeURIComponent).join('/');
};
export function firestoreRunner({token,deadline,fetcher=fetch,clock=Date.now,onTiming}){
  return makeRunner({token,deadline,fetcher,clock,onTiming,database:STAGING_DATABASE,origin:'https://firestore.googleapis.com'});
}
// Separate fixed production target. This adapter is read-only even if a caller
// requests write mode; no production mutation path is introduced.
export function productionFirestoreReadOnlyRunner({token,deadline,fetcher=fetch,clock=Date.now,onTiming}){
  const run=makeRunner({token,deadline,fetcher,clock,onTiming,database:PRODUCTION_DATABASE,origin:'https://firestore.googleapis.com',rejectRedirects:true});
  return task=>run(task,{readOnly:true});
}
// The fiscal import and its rollback apply only to a cash-only dataset.
// Use an unfiltered existence check so a missing payment index field cannot hide a record.
export async function assertNoPaymeHistory(tx){
  const rows=await tx.query({
    from:[{collectionId:'n99PaymeTransactions'}],
    select:{fields:[{fieldPath:'__name__'}]},
    limit:1,
  },{namesOnly:true});
  if(rows.length!==0)fail('production-fiscal-payme-history',403);
}
// Internal production transaction capability. No entrypoint or writer credentials
// are provided here. Every operation rechecks the cutover marker in its transaction.
export function productionFirestoreBusinessRunner({env,token,deadline,fetcher=fetch,clock=Date.now,onTiming}){
  const release=env?.N99_PRODUCTION_CUTOVER_ID,source=env?.N99_PRODUCTION_SOURCE_SHA256;
  if(env?.FIREBASE_PROJECT_ID!=='optovikn99'||env?.N99_DATASET!=='production'||env?.N99_FIRESTORE_CANDIDATE!=='disabled'||env?.N99_PRODUCTION_AUTH!=='enabled'||env?.N99_PRODUCTION_WRITES!=='enabled'||(env?.N99_PAYME_MODE!=='disabled'&&!productionPaymeEnabled(env))||typeof release!=='string'||!/^[a-f0-9]{32}$/.test(release)||typeof source!=='string'||!/^[a-f0-9]{64}$/.test(source))fail('production-writes-disabled');
  const run=makeRunner({token,deadline,fetcher,clock,onTiming,database:PRODUCTION_DATABASE,origin:'https://firestore.googleapis.com',rejectRedirects:true});
  const markerPath='n99Settings/dataset';
  return (task,initialPaths=[],options={})=>{
    if(!Array.isArray(initialPaths)||initialPaths.includes(markerPath)||options.paymeStatement)fail('invalid-production-operation');
    return run(async tx=>{
      const [marker,...initial]=await tx.getAll([markerPath,...initialPaths]);
      if(marker?.kind!=='production'||marker.version!==1||marker.state!=='active'||marker.authority!=='firestore'||marker.legacyWritesFrozen!==true||marker.cutoverId!==release||marker.sourceSha256!==source||!Number.isSafeInteger(marker.documents)||marker.documents<1)fail('production-cutover-required');
      const paymentApproved=productionPaymeEnabled(env)&&productionPaymeMarkerMatches(marker,env);
      const paymentRequest=options.paymentRequired===true||options.newPayment===true;
      if(paymentRequest&&!paymentApproved)fail('production-payme-cutover-required');
      const pilot=paymentApproved?marker.payme.pilot:undefined;
      if(options.newPayment===true&&!acceptsPayment(marker.payme,clock()))fail('payment-disabled',409);
      if(pilot&&paymentRequest){
        if(options.paymentCustomer!==pilot.uid||options.paymentOrderId!==pilot.orderId)fail('payment-disabled',409);
        if(options.readOnly===true&&initial[0]&&!pilotOrderMatches(initial[0],pilot))fail('order-missing',404);
      }
      const guarded={...tx,set(path,value){
        // Explicit business allowlist. Never modify activation, admins or payment ledger.
        const mediaPath=path==='n99MediaQuota/global'||/^n99MediaQuota\/admin_[^/]+$/.test(path);
        if(options.mediaUpload===true){if(env.N99_PRODUCTION_MEDIA!=='enabled'||!mediaPath)fail('production-write-forbidden',403);return tx.set(path,value);}
        const allowed=/^n99(?:Orders|Customers|Abandoned)\/[^/]+$/.test(path)||/^n99Categories\/[^/]+\/products\/[^/]+$/.test(path)||path==='n99Settings/shop'||path==='n99Settings/banners';
        if(!allowed)fail('production-write-forbidden',403);
        if(path.startsWith('n99Orders/')&&value?.order?.tolov!=='naqd'&&!(value?.order?.tolov==='payme'&&paymentApproved))fail('production-payment-disabled',409);
        if(pilot&&path.startsWith('n99Orders/')&&value?.order?.tolov==='payme'&&
           (path!=='n99Orders/'+pilot.orderId||!pilotOrderMatches(value,pilot)))fail('payment-disabled',409);
        return tx.set(path,value);
      }};
      const result=await task(guarded,initialPaths.length?initial:undefined);
      if(pilot&&options.newPayment===true&&!acceptsPayment(marker.payme,clock()))fail('payment-disabled',409);
      return result;
    },{readOnly:options.readOnly===true});
  };
}
// Dormant operator-only capability. Never called from a Worker or client route.
// A separate trusted operator must verify authorization, backup and maintenance.
export function productionFirestoreFiscalRunner({env,token,deadline,fetcher=fetch,clock=Date.now,operation,batchId,productPaths,governance}){
  const release=env?.N99_PRODUCTION_CUTOVER_ID,source=env?.N99_PRODUCTION_SOURCE_SHA256;
  if(env?.FIREBASE_PROJECT_ID!=='optovikn99'||env?.N99_DATASET!=='production'||env?.N99_FIRESTORE_CANDIDATE!=='disabled'||env?.N99_PRODUCTION_FISCAL_IMPORT!=='enabled'||env?.N99_PAYME_MODE!=='disabled'||env?.N99_PRODUCTION_PAYME!=='disabled'||env?.N99_PAYME_FISCAL!=='disabled'||env?.N99_PAYME_RECEIPTS!=='disabled'||env?.N99_PRODUCTION_PAYME_EXPIRY!=='disabled'||env?.N99_PRODUCTION_PAYME_AUTH_PROBE!=='disabled'||!/^[a-f0-9]{32}$/.test(release??'')||!/^[a-f0-9]{64}$/.test(source??''))fail('production-fiscal-disabled',403);
  const scope=fiscalTransactionScope({operation,batchId,productPaths,governance});
  const run=makeRunner({token,deadline,fetcher,clock,database:PRODUCTION_DATABASE,origin:'https://firestore.googleapis.com',rejectRedirects:true});
  return task=>run(async tx=>{
    const marker=await tx.get('n99Settings/dataset');
    if(marker?.kind!=='production'||marker.version!==1||marker.state!=='active'||marker.authority!=='firestore'||marker.legacyWritesFrozen!==true||marker.cutoverId!==release||marker.sourceSha256!==source||marker.payme!==undefined)fail('production-fiscal-marker',403);
    await assertNoPaymeHistory(tx);
    return scope(task,tx,marker);
  });
}
const fiscalQuery={from:[{collectionId:'products',allDescendants:true}],where:{fieldFilter:{field:{fieldPath:'archived'},op:'EQUAL',value:{booleanValue:false}}},orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:21};
function sameJson(a,b){
  if(a===b)return true;
  if(a===null||b===null||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&sameJson(a[k],b[k]));
}
// Capability-level enforcement independent of the transaction core. A task cannot
// write stock, price, identities, dataset markers, orders or payment ledgers.
export function fiscalTransactionScope({operation,batchId,productPaths,governance}){
  const single=governance==='single-owner-v2';
  if(governance!==undefined&&governance!=='independent'&&!single)fail('invalid-fiscal-governance',403);
  if(!['apply','rollback'].includes(operation)||typeof batchId!=='string'||!/^[a-f0-9]{32}$/.test(batchId)||!Array.isArray(productPaths)||productPaths.length<1||productPaths.length>20||new Set(productPaths).size!==productPaths.length||productPaths.some(p=>typeof p!=='string'||!/^n99Categories\/[^/]+\/products\/[^/]+$/.test(p)))fail('invalid-fiscal-scope',403);
  productPaths.forEach(documentPath);
  const products=new Set(productPaths),markerPath='n99Settings/dataset',audit='n99FiscalImports/'+batchId,rollback='n99FiscalRollbacks/'+batchId,allowed=new Set([...products,markerPath,audit,rollback]),record=operation==='apply'?audit:rollback;
  return async(task,tx,marker)=>{
    const before=new Map([[markerPath,marker]]),staged=new Set();
    const get=async p=>{if(!allowed.has(p))fail('fiscal-path-forbidden',403);if(staged.size)fail('read-after-write');if(!before.has(p))before.set(p,await tx.get(p));return structuredClone(before.get(p));};
    const result=await task({
      get,
      async query(q){
        if(staged.size||!sameJson(q,fiscalQuery))fail('fiscal-query-forbidden',403);
        const rows=await tx.query(fiscalQuery);
        if(rows.length!==products.size||new Set(rows.map(r=>r.path)).size!==products.size||rows.some(r=>!products.has(r.path)))fail('fiscal-catalog-scope',409);
        for(const r of rows)before.set(r.path,r.value);
        return structuredClone(rows);
      },
      set(p,v){
        if(staged.has(p)||!before.has(p))fail('fiscal-write-without-read',403);
        const old=before.get(p);
        if(p===record){
          if(old!==null||v?.batchId!==batchId||!(single?v?.version===2&&v.governance==='single-owner-v2'&&v.reviewer===null:v?.version===1&&!Object.hasOwn(v,'governance')))fail('fiscal-audit-write-forbidden',403);
        }else if(products.has(p)){
          if(!old||(old.archived!==false&&Object.hasOwn(old,'archived'))||!Number.isSafeInteger(old.revision)||v?.revision!==old.revision+1||!Number.isSafeInteger(v.updatedAt)||v.updatedAt<1||v.updatedAt<(old.updatedAt??0))fail('fiscal-product-write-forbidden',403);
          const strip=o=>Object.fromEntries(Object.entries(o).filter(([k])=>!['fiscal','revision','updatedAt'].includes(k)));
          if(!sameJson(strip(old),strip(v)))fail('fiscal-business-fields-forbidden',403);
          if(operation==='apply'&&(!(old.fiscal===null||old.fiscal===undefined)||!v.fiscal||typeof v.fiscal!=='object'||Array.isArray(v.fiscal)))fail('fiscal-product-write-forbidden',403);
          if(operation==='apply')validateProductFiscal(v.fiscal);
          if(operation==='rollback'&&(!old.fiscal||!(v.fiscal===null||v.fiscal===undefined)))fail('fiscal-product-write-forbidden',403);
        }else fail('fiscal-path-forbidden',403);
        staged.add(p);tx.set(p,v);
      }
    });
    if(staged.size&&!staged.has(record))fail('fiscal-audit-required',403);
    return result;
  };
}

// Merchant-only capability; the trusted production entrypoint supplies authentication.
// Separate approval from the cash cutover; no client may select this runner.
export function productionPaymeEnabled(env){
  return env?.FIREBASE_PROJECT_ID==='optovikn99'&&env?.N99_DATASET==='production'&&env?.N99_FIRESTORE_CANDIDATE==='disabled'&&env?.N99_PRODUCTION_WRITES==='enabled'&&env?.N99_PAYME_MODE==='production'&&['enabled','pilot'].includes(env?.N99_PRODUCTION_PAYME)&&typeof env?.N99_PRODUCTION_CUTOVER_ID==='string'&&/^[a-f0-9]{32}$/.test(env.N99_PRODUCTION_CUTOVER_ID)&&typeof env?.N99_PRODUCTION_SOURCE_SHA256==='string'&&/^[a-f0-9]{64}$/.test(env.N99_PRODUCTION_SOURCE_SHA256)&&typeof env?.N99_PRODUCTION_PAYME_APPROVAL_ID==='string'&&/^[a-f0-9]{32}$/.test(env.N99_PRODUCTION_PAYME_APPROVAL_ID)&&typeof env?.N99_PAYME_MERCHANT_ID==='string'&&/^[a-fA-F0-9]{24}$/.test(env.N99_PAYME_MERCHANT_ID)&&['enabled','disabled'].includes(env?.N99_PAYME_FISCAL)&&['enabled','disabled'].includes(env?.N99_PAYME_RECEIPTS);
}
function validPilot(pilot){
  return pilot&&typeof pilot.uid==='string'&&pilot.uid.length>0&&pilot.uid.length<=100&&
    validOrderId(pilot.orderId)&&Number.isSafeInteger(pilot.amountTiyin)&&pilot.amountTiyin>0&&pilot.amountTiyin%100===0&&
    Number.isSafeInteger(pilot.opensAt)&&pilot.opensAt>0&&Number.isSafeInteger(pilot.expiresAt)&&
    pilot.expiresAt>pilot.opensAt&&pilot.expiresAt-pilot.opensAt<=1800000;
}
function acceptsPayment(payme,now){
  return payme.state==='active'||payme.state==='pilot'&&payme.pilot.opensAt<=now&&now<payme.pilot.expiresAt;
}
function pilotOrderMatches(entry,pilot){
  return entry?.index?.uid===pilot.uid&&entry?.order?.tolov==='payme'&&
    Number.isSafeInteger(entry.order.jami)&&entry.order.jami*100===pilot.amountTiyin;
}
function pilotTransactionMatches(transaction,pilot){
  return transaction?.order_id===pilot.orderId&&transaction.amount===pilot.amountTiyin;
}
function productionPaymeMarkerMatches(marker,env){
  const p=marker?.payme;
  if(!p||p.approvalId!==env.N99_PRODUCTION_PAYME_APPROVAL_ID||p.merchantId!==env.N99_PAYME_MERCHANT_ID||
     p.fiscal!==env.N99_PAYME_FISCAL||p.receipts!==env.N99_PAYME_RECEIPTS)return false;
  return env.N99_PRODUCTION_PAYME==='pilot'?['pilot','draining'].includes(p.state)&&validPilot(p.pilot):
    ['active','draining'].includes(p.state)&&!Object.hasOwn(p,'pilot');
}
export function productionFirestorePaymeRunner({env,token,deadline,fetcher=fetch,clock=Date.now,onTiming}){
  if(!productionPaymeEnabled(env))fail('production-payme-disabled');
  const release=env.N99_PRODUCTION_CUTOVER_ID,source=env.N99_PRODUCTION_SOURCE_SHA256;
  const run=makeRunner({token,deadline,fetcher,clock,onTiming,database:PRODUCTION_DATABASE,origin:'https://firestore.googleapis.com',rejectRedirects:true});
  const markerPath='n99Settings/dataset';
  return (task,initialPaths=[],options={})=>{
    if(!Array.isArray(initialPaths)||initialPaths.length!==0||options.paymeStatement===true&&options.readOnly!==true)fail('invalid-production-payme-operation');
    return run(async tx=>{
      const marker=await tx.get(markerPath);
      if(marker?.kind!=='production'||marker.version!==1||marker.state!=='active'||marker.authority!=='firestore'||marker.legacyWritesFrozen!==true||marker.cutoverId!==release||marker.sourceSha256!==source||!Number.isSafeInteger(marker.documents)||marker.documents<1||!productionPaymeMarkerMatches(marker,env))fail('production-payme-cutover-required');
      const pilot=marker.payme.pilot;
      const allowed=path=>typeof path==='string'&&(/^n99Orders\/[-_A-Za-z0-9]{20}$/.test(path)||/^n99PaymeTransactions\/[-_A-Za-z0-9]{1,128}$/.test(path)||/^n99Categories\/[^/]+\/products\/[^/]+$/.test(path));
      const validate=path=>{if(!allowed(path))fail('production-payme-path-forbidden',403);};
      const guarded={
        get acceptNewPayments(){return acceptsPayment(marker.payme,clock());},
        async get(path){
          validate(path);
          if(pilot&&path.startsWith('n99Orders/')&&path!=='n99Orders/'+pilot.orderId)return null;
          const value=await tx.get(path);
          if(pilot&&path.startsWith('n99Orders/')&&!pilotOrderMatches(value,pilot))return null;
          if(pilot&&path.startsWith('n99PaymeTransactions/')&&!pilotTransactionMatches(value,pilot))return null;
          return value;
        },
        getAll(paths){
          if(!Array.isArray(paths))fail('invalid-read-batch');
          paths.forEach(validate);
          if(pilot&&paths.some(p=>!p.startsWith('n99Categories/')))fail('production-payme-path-forbidden',403);
          return tx.getAll(paths);
        },
        async query(q){
          if(options.readOnly!==true||!Array.isArray(q?.from)||q.from.length!==1||q.from[0]?.collectionId!=='n99PaymeTransactions'||q.from[0].allDescendants===true)fail('production-payme-query-forbidden',403);
          const rows=await tx.query(q);
          return pilot?rows.filter(row=>pilotTransactionMatches(row.value,pilot)):rows;
        },
        set(path,value){
          validate(path);
          if(path.startsWith('n99Orders/')&&value?.order?.tolov!=='payme')fail('production-payme-order-required',409);
          if(path.startsWith('n99PaymeTransactions/')&&value?.id!==path.split('/')[1])fail('production-payme-ledger-mismatch',409);
          if(pilot&&path.startsWith('n99Orders/')&&(path!=='n99Orders/'+pilot.orderId||!pilotOrderMatches(value,pilot)))fail('production-payme-order-required',409);
          if(pilot&&path.startsWith('n99PaymeTransactions/')&&
             (!pilotTransactionMatches(value,pilot)||value.state===1&&!acceptsPayment(marker.payme,clock())))fail('production-payme-ledger-mismatch',409);
          return tx.set(path,value);
        }
      };
      return task(guarded);
    },{readOnly:options.readOnly===true,paymeStatement:options.paymeStatement===true});
  };
}
// Explicit disposable emulator only; cannot select a remote endpoint or project.
export function isLocalFirestoreHost(host){return host==='127.0.0.1:8080'||host==='localhost:8080';}
export function localFirestoreRunner({host,deadline}){
  if(!isLocalFirestoreHost(host))fail('local-emulator-required');
  return makeRunner({token:'owner',deadline,fetcher:fetch,clock:Date.now,database:'projects/demo-n99-firestore/databases/(default)',origin:'http://'+host,localEmulator:true});
}
function makeRunner({token,deadline,fetcher,clock,database,origin,onTiming,localEmulator=false,rejectRedirects=false}){
  const BASE=origin+'/v1/'+database+'/documents';
  const name=path=>database+'/documents/'+path;
  if(typeof token!=='string'||!token||!Number.isSafeInteger(deadline))fail('invalid-runner');
  // The local emulator can hold contended locks for up to 30 seconds. Only the
  // explicitly loopback demo runner gets extra time; remote request limits stay unchanged.
  async function request(url,body,method='POST',cap=localEmulator?35000:8000){
    const ms=Math.min(cap,deadline-clock());
    if(ms<=0)fail('request-deadline');
    const phase={beginTransaction:'fs_begin',batchGet:'fs_read',runQuery:'fs_query',commit:'fs_commit',rollback:'fs_rollback'}[url.slice(BASE.length+1)];
    const started=performance.now();
    try{return await fetcher(url,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Cache-Control':'no-store'},...(rejectRedirects?{redirect:'error'}:{}),...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(ms)});}
    catch(error){if(error?.name==='TimeoutError'||error?.name==='AbortError')throw Object.assign(new Error('firestore-request-timeout'),{status:503,phase});throw Object.assign(new Error('firestore-network'),{status:503,phase});}
    finally{if(phase&&onTiming){try{onTiming(phase,Math.max(0,performance.now()-started));}catch{/* diagnostics must not alter transaction outcome */}}}
  }
  // Only an explicit upstream ABORTED is safe to replay after a commit attempt.
  const check=async(res,phase,message)=>{
    if(res.ok)return;
    const detail=res.status===409?await res.json().catch(()=>null):null;
    if(detail?.error?.status==='ABORTED')throw Object.assign(new Error('transaction-conflict'),{status:409,phase});
    throw Object.assign(new Error(message),{status:503,phase});
  };
  return async (task,{readOnly=false,paymeStatement=false}={})=>{
    if(paymeStatement&&!readOnly)fail('read-only-transaction');
    const readBudget=paymeStatement?1002:56;
    for(let attempt=0;attempt<4;attempt++){
      let transaction,committing=false;
      try{
        const begin=await request(BASE+':beginTransaction',{options:readOnly?{readOnly:{}}:{readWrite:{}}});
        await check(begin,'fs_begin','transaction-start');
        transaction=(await begin.json()).transaction;
        if(typeof transaction!=='string'||!transaction)fail('transaction-start');
        const writes=new Map();
        let reads=0;
        // The emulator has a known hang with a bytes transaction query parameter
        // (firebase-tools #3293). Use the documented BatchGet body in both environments.
        const getAll=async paths=>{
          if(writes.size)fail('read-after-write');
          if(!Array.isArray(paths)||!paths.length||paths.length>56||new Set(paths).size!==paths.length)fail('invalid-read-batch');
          reads+=paths.length;
          if(reads>readBudget)fail('read-limit');
          const names=paths.map(path=>{documentPath(path);return name(path);});
          const requested=new Set(names),results=new Map();
          const res=await request(BASE+':batchGet',{documents:names,transaction});
          await check(res,'fs_read','document-read');
          const data=await res.json();
          if(!Array.isArray(data))fail('invalid-batch-response');
          for(const row of data){
            const found=row?.found,missing=row?.missing;
            const docName=found?.name??missing;
            if(!requested.has(docName)||results.has(docName)||Boolean(found)===Boolean(missing))fail('invalid-batch-response');
            if(found){
              if(typeof found.fields?.payload?.stringValue!=='string')fail('invalid-document');
              results.set(docName,JSON.parse(found.fields.payload.stringValue));
            }else results.set(docName,null);
          }
          if(results.size!==names.length)fail('incomplete-batch-response');
          return names.map(n=>results.get(n));
        };
        const value=await task({
          get:async path=>(await getAll([path]))[0],
          getAll,
          // Internal structured query only. Never forward arbitrary client queries.
          query:async (structuredQuery,{namesOnly=false}={})=>{
            if(writes.size)fail('read-after-write');
            const limit=structuredQuery?.limit;
            if(!Number.isSafeInteger(limit)||limit<1||reads+limit>readBudget)fail('read-limit');
            reads+=limit;
            const res=await request(BASE+':runQuery',{structuredQuery,transaction});
            await check(res,'fs_query','query-read');
            const rows=await res.json();
            if(!Array.isArray(rows)||rows.length>limit+1)fail('invalid-query-response');
            const seen=new Set(),out=[];
            for(const row of rows){
              if(!row?.document){
                if(row?.readTime&&!row?.document)continue;
                fail('invalid-query-response');
              }
              const doc=row.document;
              if(typeof doc.name!=='string'||!doc.name.startsWith(database+'/documents/')||seen.has(doc.name))fail('invalid-query-response');
              const path=doc.name.slice((database+'/documents/').length);
              documentPath(path);seen.add(doc.name);
              if(namesOnly){out.push({path});continue;}
              if(typeof doc.fields?.payload?.stringValue!=='string')fail('invalid-query-response');
              out.push({path,value:JSON.parse(doc.fields.payload.stringValue)});
            }
            if(out.length>limit)fail('invalid-query-response');
            return out;
          },
          reference:path=>{documentPath(path);return name(path);},
          set:(path,value)=>{
            if(readOnly)fail('read-only-transaction');
            documentPath(path);
            const payload=JSON.stringify(value);
            if(typeof payload!=='string'||new TextEncoder().encode(payload).length>900000)fail('document-size');
            writes.set(path,{update:{name:name(path),fields:documentFields(path,value,payload)}});
            if(writes.size>52)fail('write-limit');
          },
        });
        if(!writes.size){
          // A read-only snapshot is already complete and holds no write locks.
          // A cleanup failure must not turn a successful snapshot into a 503.
          if(readOnly){try{await request(BASE+':rollback',{transaction},'POST',1200);}catch{/* read already completed */}}
          else await request(BASE+':rollback',{transaction});
          return value;
        }
        committing=true;
        const res=await request(BASE+':commit',{transaction,writes:[...writes.values()]});
        if(res.status===409){
          const detail=await res.json().catch(()=>null);
          if(detail?.error?.status==='ABORTED'){committing=false;throw Object.assign(new Error('transaction-conflict'),{status:409,phase:'fs_commit'});}
        }
        if(!res.ok)throw Object.assign(new Error('transaction-commit'),{status:503,phase:'fs_commit'});
        return value;
      }catch(error){
        if(transaction&&!committing){try{await request(BASE+':rollback',{transaction},'POST',1200);}catch{/* preserve original failure */}}
        if(!committing&&error?.status===409&&error.message==='transaction-conflict'){
          const delay=localEmulator?250*(2**attempt)+Math.floor(Math.random()*750):50*(2**attempt)+Math.floor(Math.random()*50);
          if(attempt<3&&deadline-clock()>1500+delay){await new Promise(resolve=>setTimeout(resolve,delay));continue;}
          throw Object.assign(new Error('transaction-conflict'),{status:503,phase:error.phase});
        }
        throw error;
      }
    }
    fail('transaction-conflict');
  };
}

/** Query metadata is derived from the authoritative payload in the same document write. */
export function documentFields(path,value,payload=JSON.stringify(value)){
  const fields={payload:{stringValue:payload}};
  const str=(k,v)=>{if(typeof v!=='string')fail('invalid-query-field');fields[k]={stringValue:v};};
  const int=(k,v)=>{if(!Number.isSafeInteger(v))fail('invalid-query-field');fields[k]={integerValue:String(v)};};
  if(path.startsWith('n99Orders/')&&value?.index){
    str('uid',value.index.uid);str('status',value.index.holat);int('createdAt',value.index.createdAt);int('raqam',value.index.raqam);
  }
  if(path.startsWith('n99PaymeTransactions/')){
    int('providerTime',value.time);
    // Sparse index: only pending transactions are eligible for expiration.
    if(value.state===1)int('pendingExpiry',value.time+43200000);
  }
  if(path.startsWith('n99Categories/')){
    str('name',value.nomi);int('price',value.narxi);int('stock',value.qoldiq);
    fields.archived={booleanValue:value.archived===true};
  }
  return fields;
}
