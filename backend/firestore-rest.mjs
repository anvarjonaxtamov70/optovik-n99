// Firestore REST transaction runner for the isolated staging project only.
// No service key, client token or credentials are stored here. Never import from the app.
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
      const paymentApproved=productionPaymeEnabled(env)&&productionPaymeApprovalMatches(marker,env);
      if(options.requirePayme===true&&!paymentApproved)fail('production-payme-cutover-required');
      // Capture the original order before domain code can mutate the object.
      const previous=new Map();
      const remember=(path,value)=>{if(path.startsWith('n99Orders/'))previous.set(path,value===null?null:JSON.stringify(value));return value;};
      initialPaths.forEach((path,i)=>remember(path,initial[i]));
      const guarded={...tx,
        async get(path){return remember(path,await tx.get(path));},
        async getAll(paths){const values=await tx.getAll(paths);return values.map((v,i)=>remember(paths[i],v));},
        set(path,value){
        // Explicit business allowlist. Never modify activation, admins or payment ledger.
        const allowed=/^n99(?:Orders|Customers|Abandoned)\/[^/]+$/.test(path)||/^n99Categories\/[^/]+\/products\/[^/]+$/.test(path)||path==='n99Settings/shop'||path==='n99Settings/banners';
        if(!allowed)fail('production-write-forbidden',403);
        if(path.startsWith('n99Orders/')){
          const old=previous.has(path)&&previous.get(path)!==null?JSON.parse(previous.get(path)):null;
          if(value?.order?.tolov==='payme'){
            if(!paymentApproved||!previous.has(path))fail('production-payment-disabled',409);
            if(old===null){
              if(env.N99_PRODUCTION_PAYME_ADMISSION!=='enabled'||value.order.paymentStatus!=='pending'||value.order.zaxira===true||value.paymeTransaction!==undefined||value.order.holat!=='yangi')fail('production-payment-disabled',409);
            }else{
              // Only fulfillment and internal notes may change outside Merchant API.
              const protectedFields=v=>{
                const {holat,updatedAt,tarix,adminIzoh,...order}=v.order;
                const {holat:status,...index}=v.index;
                return JSON.stringify({...v,order,index});
              };
              if(old.order?.tolov!=='payme'||protectedFields(old)!==protectedFields(value)||(old.order.holat!==value.order.holat&&(old.order.paymentStatus!=='paid'||!['tayyor','yolda','yetkazildi'].includes(value.order.holat))))fail('production-payment-transition-forbidden',409);
            }
          }else if(value?.order?.tolov!=='naqd'||old?.order?.tolov==='payme')fail('production-payment-disabled',409);
        }
        return tx.set(path,value);
      }};
      return task(guarded,initialPaths.length?initial:undefined);
    },{readOnly:options.readOnly===true});
  };
}
// Merchant-only capability. Not connected to any HTTP route or deployed Worker.
// Separate approval from the cash cutover; no client may select this runner.
export function productionPaymeEnabled(env){
  return env?.FIREBASE_PROJECT_ID==='optovikn99'&&env?.N99_DATASET==='production'&&env?.N99_FIRESTORE_CANDIDATE==='disabled'&&env?.N99_PRODUCTION_WRITES==='enabled'&&env?.N99_PAYME_MODE==='production'&&env?.N99_PRODUCTION_PAYME==='enabled'&&typeof env?.N99_PRODUCTION_CUTOVER_ID==='string'&&/^[a-f0-9]{32}$/.test(env.N99_PRODUCTION_CUTOVER_ID)&&typeof env?.N99_PRODUCTION_SOURCE_SHA256==='string'&&/^[a-f0-9]{64}$/.test(env.N99_PRODUCTION_SOURCE_SHA256)&&typeof env?.N99_PRODUCTION_PAYME_APPROVAL_ID==='string'&&/^[a-f0-9]{32}$/.test(env.N99_PRODUCTION_PAYME_APPROVAL_ID)&&typeof env?.N99_PAYME_MERCHANT_ID==='string'&&/^[a-fA-F0-9]{24}$/.test(env.N99_PAYME_MERCHANT_ID)&&['enabled','disabled'].includes(env?.N99_PAYME_FISCAL)&&['enabled','disabled'].includes(env?.N99_PAYME_RECEIPTS);
}
export function productionPaymeApprovalMatches(marker,env){
  const p=marker?.payme;
  return p?.state==='active'&&p.approvalId===env.N99_PRODUCTION_PAYME_APPROVAL_ID&&p.merchantId===env.N99_PAYME_MERCHANT_ID&&p.fiscal===env.N99_PAYME_FISCAL&&p.receipts===env.N99_PAYME_RECEIPTS;
}
export function productionFirestorePaymeRunner({env,token,deadline,fetcher=fetch,clock=Date.now,onTiming}){
  if(!productionPaymeEnabled(env))fail('production-payme-disabled');
  const release=env.N99_PRODUCTION_CUTOVER_ID,source=env.N99_PRODUCTION_SOURCE_SHA256,approval=env.N99_PRODUCTION_PAYME_APPROVAL_ID,merchant=env.N99_PAYME_MERCHANT_ID,fiscal=env.N99_PAYME_FISCAL,receipts=env.N99_PAYME_RECEIPTS;
  const run=makeRunner({token,deadline,fetcher,clock,onTiming,database:PRODUCTION_DATABASE,origin:'https://firestore.googleapis.com',rejectRedirects:true});
  const markerPath='n99Settings/dataset';
  return (task,initialPaths=[],options={})=>{
    if(!Array.isArray(initialPaths)||initialPaths.length!==0||options.paymeStatement===true&&options.readOnly!==true)fail('invalid-production-payme-operation');
    return run(async tx=>{
      const marker=await tx.get(markerPath),p=marker?.payme;
      if(marker?.kind!=='production'||marker.version!==1||marker.state!=='active'||marker.authority!=='firestore'||marker.legacyWritesFrozen!==true||marker.cutoverId!==release||marker.sourceSha256!==source||!Number.isSafeInteger(marker.documents)||marker.documents<1||p?.state!=='active'||p.approvalId!==approval||p.merchantId!==merchant||p.fiscal!==fiscal||p.receipts!==receipts)fail('production-payme-cutover-required');
      const allowed=path=>typeof path==='string'&&(/^n99Orders\/[-_A-Za-z0-9]{20}$/.test(path)||/^n99PaymeTransactions\/[-_A-Za-z0-9]{1,128}$/.test(path)||/^n99Categories\/[^/]+\/products\/[^/]+$/.test(path));
      const validate=path=>{if(!allowed(path))fail('production-payme-path-forbidden',403);};
      const guarded={
        get(path){validate(path);return tx.get(path);},
        getAll(paths){if(!Array.isArray(paths))fail('invalid-read-batch');paths.forEach(validate);return tx.getAll(paths);},
        query(q){
          if(options.readOnly!==true||!Array.isArray(q?.from)||q.from.length!==1||q.from[0]?.collectionId!=='n99PaymeTransactions'||q.from[0].allDescendants===true)fail('production-payme-query-forbidden',403);
          return tx.query(q);
        },
        set(path,value){
          validate(path);
          if(path.startsWith('n99Orders/')&&value?.order?.tolov!=='payme')fail('production-payme-order-required',409);
          if(path.startsWith('n99PaymeTransactions/')&&value?.id!==path.split('/')[1])fail('production-payme-ledger-mismatch',409);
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
          query:async (structuredQuery)=>{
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
              if(typeof doc.name!=='string'||!doc.name.startsWith(database+'/documents/')||seen.has(doc.name)||typeof doc.fields?.payload?.stringValue!=='string')fail('invalid-query-response');
              const path=doc.name.slice((database+'/documents/').length);
              documentPath(path);seen.add(doc.name);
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
