// Staging-only Merchant API route. Merchant credentials are NEVER client credentials.
import {createPaymeHandler,PAYME_PATH} from './payme-protocol.mjs';
import {createPaymeService} from './payme-service.mjs';
import {firestorePaymeAtomic} from './payme-firestore.mjs';
export function paymeTestEnabled(env){
 return env?.FIREBASE_PROJECT_ID==='optovik-n99-staging'&&env?.N99_FIRESTORE_CANDIDATE==='enabled'&&env?.N99_DATASET==='synthetic-only'&&env?.N99_PAYME_MODE==='sandbox'&&typeof env?.N99_PAYME_LOGIN==='string'&&env.N99_PAYME_LOGIN.length>0&&!env.N99_PAYME_LOGIN.includes(':')&&typeof env?.N99_PAYME_TEST_KEY==='string'&&env.N99_PAYME_TEST_KEY.length>0;
}
export function withPaymeRoute(api,{runner,clock=Date.now}){
 return {async fetch(request,env,ctx){
  const url=new URL(request.url);
  if(url.pathname!==PAYME_PATH)return api.fetch(request,env,ctx);
  // Never allow a route in a production project, even with a test credential.
  if(!paymeTestEnabled(env)||url.protocol!=='https:')return new Response('Not found',{status:404,headers:{'Cache-Control':'no-store'}});
  const deadline=clock()+24000;
  const handler=createPaymeHandler({
   username:env.N99_PAYME_LOGIN,key:env.N99_PAYME_TEST_KEY,enabled:true,receiptsEnabled:env.N99_PAYME_RECEIPTS==='enabled',
   service:async(method,params)=>{
    // Auth/validation completed before accessToken or Firestore is touched.
    const run=await runner(env,deadline);
    const service=createPaymeService({atomic:firestorePaymeAtomic(run,{statement:method==='GetStatement',fiscalRequired:env.N99_PAYME_FISCAL==='enabled'}),clock});
    return service(method,params);
   }
  });
  return handler(request);
 }};
}
