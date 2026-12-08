// Separate candidate HTTP API; not used by the current Expo app.
// Authentication must be supplied by the trusted server entrypoint.
import {boundedJson,remainingBudget} from './staging-worker.mjs';
import {executeFirestoreOrder,paths} from './firestore-orders.mjs';
import {mutateFirestoreProduct,saveFirestoreOrderNote,updateFirestoreDelivery,readFirestoreOrder} from './firestore-admin.mjs';
import {listFirestoreProducts,listFirestoreOrders} from './firestore-readers.mjs';
const rec=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
import {readShop,saveShop,readRole,readProfile,saveProfile,readQuote} from './firestore-aux.mjs';
import {listBanners,mutateBanner} from './firestore-isolation.mjs';
import {readPaymeCheckout} from './payme-checkout.mjs';
import {readFiscalTemplate,mutateFiscalTemplate,listFiscalTemplates,readFiscalTemplateHistory,assignFiscalTemplate,readFiscalRole} from './firestore-fiscal-templates.mjs';
import {readFiscalManager,readFiscalRoleTarget,changeFiscalRole} from './firestore-fiscal-roles.mjs';
const fiscalRoutes=new Set(['/v1/admin/fiscal/list','/v1/admin/fiscal/get','/v1/admin/fiscal/history','/v1/admin/fiscal/mutate','/v1/admin/fiscal/preview','/v1/admin/fiscal/apply','/v1/admin/fiscal/role','/v1/admin/fiscal/manager','/v1/admin/fiscal/role-target','/v1/admin/fiscal/role-change']);
const fiscalReadRoutes=new Set([...fiscalRoutes].filter(p=>p!=='/v1/admin/fiscal/mutate'&&p!=='/v1/admin/fiscal/apply'&&p!=='/v1/admin/fiscal/role-change'));
const fiscalAvailable=env=>env?.FIREBASE_PROJECT_ID==='optovik-n99-staging'&&env?.N99_DATASET==='synthetic-only'&&env?.N99_FIRESTORE_CANDIDATE==='enabled'&&env?.N99_FISCAL_TEMPLATES==='enabled';
const shape=(b,required,optional=[])=>rec(b)&&required.every(k=>Object.hasOwn(b,k))&&Object.keys(b).every(k=>required.includes(k)||optional.includes(k));
const routes=new Set(['/v1/orders','/v1/transition','/v1/abandon','/v1/catalog/list','/v1/orders/list','/v1/admin/orders/list','/v1/orders/get','/v1/admin/product','/v1/admin/note','/v1/admin/delivery','/v1/shop/get','/v1/admin/shop','/v1/account/role','/v1/profile/get','/v1/profile/save','/v1/quote','/v1/banners/list','/v1/admin/banners/list','/v1/admin/banner','/v1/payme/checkout','/v1/payme/status']);
// Fixed routes, never let the client select transaction semantics.
const readRoutes=new Set(['/v1/catalog/list','/v1/orders/list','/v1/admin/orders/list','/v1/orders/get','/v1/shop/get','/v1/account/role','/v1/profile/get','/v1/quote','/v1/banners/list','/v1/admin/banners/list','/v1/payme/checkout','/v1/payme/status']);
const diagnosticPhases=new Set(['auth','runner','firestore','fs_begin','fs_read','fs_query','fs_commit','fs_rollback']);
const allowedErrors=new Set(['forbidden','unauthenticated','invalid-request','invalid-limit','invalid-cursor','invalid-key','invalid-product-path','product-conflict','product-archived','order-missing','order-changed','quote-changed','stock-unavailable','rate-limit','abandon-limit','order-abandoned','id-conflict','delivery-disabled','invalid-product','invalid-product-field','invalid-images','invalid-old-price','invalid-settings','invalid-note','invalid-transition','invalid-reservation','invalid-order','invalid-stock','invalid-cart','invalid-customer','invalid-delivery','invalid-address','invalid-coordinates','invalid-json','invalid-body','size-limit','invalid-banner','banner-limit','payment-disabled','payment-transition-blocked','fiscal-data-invalid','invalid-fiscal-lifecycle','invalid-fiscal-id','invalid-fiscal-revision','invalid-fiscal-request','fiscal-template-conflict','fiscal-clock-conflict','fiscal-history-conflict','fiscal-batch-conflict','fiscal-assignment-conflict','invalid-fiscal-product','invalid-fiscal-role-request','fiscal-role-conflict','fiscal-direct-edit-disabled']);
const headers={'Cache-Control':'no-store','Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff','X-N99-Backend':'firestore-candidate','Access-Control-Expose-Headers':'X-N99-Backend, Server-Timing'};
export function createFirestoreApi({authenticate,runner,enabled,paymeEnabled=()=>false,fiscalRequired=()=>false,clock=Date.now,production=false}){
  const responseHeaders=production===true?{...headers,'X-N99-Backend':'firestore-production'}:headers;
  const json=(value,status=200,timing)=>Response.json(value,{status,headers:timing?{...responseHeaders,'Server-Timing':timing}:responseHeaders});
  return {async fetch(request,env){
    const path=new URL(request.url).pathname;
    if(request.method==='GET'&&path==='/')return json({app:'OPTOVIK N99',environment:production===true?'production':'staging',backend:production===true?'firestore-production':'firestore-candidate',enabled:enabled(env)===true});
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...responseHeaders,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'600'}});
    if(fiscalRoutes.has(path)&&(production===true||!fiscalAvailable(env)))return json({error:'not-found'},404);
    if(request.method!=='POST'||(!routes.has(path)&&!fiscalRoutes.has(path)))return json({error:'not-found'},404);
    if(enabled(env)!==true)return json({error:'unavailable'},503);
    const deadline=clock()+24000;
    const started=performance.now();
    const timings=[];let failurePhase;
    const measure=async(name,task)=>{const start=performance.now();try{return await task();}catch(error){failurePhase=diagnosticPhases.has(error?.phase)?error.phase:name;throw error;}finally{timings.push(name+';dur='+Math.max(0,performance.now()-start).toFixed(1));}};
    const timing=()=>[...timings,'total;dur='+Math.max(0,performance.now()-started).toFixed(1)].join(', ');
    try{
      const uid=await measure('auth',()=>authenticate(request,env,deadline));
      if(typeof uid!=='string'||!uid)fail('unauthenticated',401);
      paths.admin(uid);
      if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))fail('invalid-request',415);
      if(path==='/v1/payme/checkout'&&paymeEnabled(env)!==true)fail('payment-disabled',409);
      const b=await boundedJson(request,32768);
      if(!rec(b))fail('invalid-request');
      remainingBudget(deadline,24000,clock());
      const onTiming=(name,ms)=>{if(['fs_begin','fs_read','fs_query','fs_commit','fs_rollback'].includes(name)&&Number.isFinite(ms)&&ms>=0&&timings.length<40)timings.push(name+';dur='+ms.toFixed(1));};
      const rawRun=await measure('runner',()=>runner(env,deadline,onTiming));
      const run=(task,initialPaths)=>measure('firestore',()=>rawRun(task,initialPaths,{readOnly:readRoutes.has(path)||fiscalReadRoutes.has(path),...(production===true?{paymentRequired:path==='/v1/payme/status',newPayment:path==='/v1/payme/checkout'||(path==='/v1/orders'&&b.order?.tolov==='payme'),paymentCustomer:uid,paymentOrderId:b.id}: {})}));
      const now=clock();
      let value;
      // Storage uses (task, options), unlike the general API runner's
      // (task, initialPaths). HTTP route fixes read/write mode, never the body.
      const fiscalRun=(task)=>run(task,[]);
      switch(path){
        case '/v1/admin/fiscal/manager':
          if(!shape(b,[]))fail('invalid-request');
          value=await readFiscalManager(fiscalRun,uid);break;
        case '/v1/admin/fiscal/role-target':
          value=await readFiscalRoleTarget(fiscalRun,uid,b);break;
        case '/v1/admin/fiscal/role-change':
          value=await changeFiscalRole(fiscalRun,uid,b,now);break;
        case '/v1/admin/fiscal/role':
          if(!shape(b,[]))fail('invalid-request');
          value=await readFiscalRole(fiscalRun,uid);break;
        case '/v1/admin/fiscal/list':
          if(!shape(b,[],['limit','cursor']))fail('invalid-request');
          value=await listFiscalTemplates(fiscalRun,uid,b);break;
        case '/v1/admin/fiscal/get':
          if(!shape(b,['id']))fail('invalid-request');
          value={template:await readFiscalTemplate(fiscalRun,uid,b.id)};break;
        case '/v1/admin/fiscal/history':
          if(!shape(b,['id','revision']))fail('invalid-request');
          value={history:await readFiscalTemplateHistory(fiscalRun,uid,b.id,b.revision)};break;
        case '/v1/admin/fiscal/preview':
          value=await assignFiscalTemplate(fiscalRun,uid,b,now);break;
        case '/v1/admin/fiscal/apply':
          value=await assignFiscalTemplate(fiscalRun,uid,b,now,{apply:true});break;
        case '/v1/admin/fiscal/mutate':
          value=await mutateFiscalTemplate(fiscalRun,uid,b,now);break;
        case '/v1/payme/checkout':value=await readPaymeCheckout(run,uid,b,{link:true,merchantId:env?.N99_PAYME_MERCHANT_ID,fiscalRequired:fiscalRequired(env)===true,production});break;
        case '/v1/payme/status':value=await readPaymeCheckout(run,uid,b,{fiscalRequired:fiscalRequired(env)===true});break;
        case '/v1/orders':value=await executeFirestoreOrder(run,'create',uid,b,now,{paymeEnabled:paymeEnabled(env)===true,fiscalRequired:fiscalRequired(env)===true});break;
        case '/v1/transition':value=await executeFirestoreOrder(run,'change',uid,b,now);break;
        case '/v1/abandon':value=await executeFirestoreOrder(run,'abandon',uid,b,now);break;
        case '/v1/catalog/list':value=await listFirestoreProducts(run,{limit:b.limit,cursor:b.cursor,includeContent:b.includeContent===true});break;
        case '/v1/orders/list':value=await listFirestoreOrders(run,uid,{limit:b.limit,cursor:b.cursor,admin:false});break;
        case '/v1/admin/orders/list':value=await listFirestoreOrders(run,uid,{limit:b.limit,cursor:b.cursor,admin:true});break;
        case '/v1/orders/get':value={order:await readFirestoreOrder(run,uid,b.id,b.uid)};break;
        case '/v1/admin/product':
          // No direct fiscal metadata overwrite/removal while reviewed templates are enabled.
          if((production===true||fiscalAvailable(env))&&rec(b.patch)&&Object.hasOwn(b.patch,'fiscal'))fail('fiscal-direct-edit-disabled',403);
          value=await mutateFirestoreProduct(run,uid,b,now);break;
        case '/v1/admin/note':value=await saveFirestoreOrderNote(run,uid,b);break;
        case '/v1/admin/delivery':value=await updateFirestoreDelivery(run,uid,b);break;
        case '/v1/shop/get':value={settings:await readShop(run)};break;
        case '/v1/admin/shop':value=await saveShop(run,uid,b);break;
        case '/v1/account/role':value=await readRole(run,uid);break;
        case '/v1/profile/get':value=await readProfile(run,uid);break;
        case '/v1/profile/save':value=await saveProfile(run,uid,b,now);break;
        case '/v1/quote':value=await readQuote(run,b.ids);break;
        case '/v1/banners/list':value=await listBanners(run,uid);break;
        case '/v1/admin/banners/list':value=await listBanners(run,uid,true);break;
        case '/v1/admin/banner':value=await mutateBanner(run,uid,b);break;
      }
      return json(value,200,timing());
    }catch(error){
      const status=fiscalRoutes.has(path)&&error?.message==='invalid-fiscal-lifecycle'?400:Number.isInteger(error?.status)&&error.status>=400&&error.status<600?error.status:503;
      // No error messages, identifiers or upstream bodies in diagnostics.
      if(status>=500&&failurePhase)timings.push('failure_'+failurePhase+';dur=0');
      return json({error:status>=500?'unavailable':allowedErrors.has(error?.message)?error.message:'invalid-request'},status,timing());
    }
  }};
}
