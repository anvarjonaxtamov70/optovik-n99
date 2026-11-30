// Separate staging-only entrypoint, disabled by default. Do not deploy over the active RTDB Worker.
import {identity,accessToken} from './staging-worker.mjs';
import {firestoreRunner} from './firestore-rest.mjs';
import {syntheticDatasetRunner} from './firestore-isolation.mjs';
import {createFirestoreApi} from './firestore-api.mjs';
import {withPaymeRoute,paymeTestEnabled} from './payme-route.mjs';
import {sweepPaymeReservations} from './payme-expiry.mjs';
import {withStudioRoute} from './product-studio-http.mjs';
// Operator selected Eskiz SMS. Telegram modules remain offline reference code.
const runner=async(env,deadline,onTiming)=>syntheticDatasetRunner(firestoreRunner({token:await accessToken(env,deadline,'firestore'),deadline,onTiming}));
// Boolean-only diagnostics; never log credentials, account IDs, or request bodies.
export function paymeCheckoutReadiness(env){
 const login=env?.N99_PAYME_LOGIN, key=env?.N99_PAYME_TEST_KEY, merchant=env?.N99_PAYME_MERCHANT_ID;
 return {
  staging:env?.FIREBASE_PROJECT_ID==='optovik-n99-staging',
  candidate:env?.N99_FIRESTORE_CANDIDATE==='enabled',
  synthetic:env?.N99_DATASET==='synthetic-only',
  sandbox:env?.N99_PAYME_MODE==='sandbox',
  loginValid:typeof login==='string'&&login.length>0&&!login.includes(':'),
  testKeyPresent:typeof key==='string'&&key.length>0,
  merchantPresent:typeof merchant==='string'&&merchant.length>0,
  merchantFormatValid:typeof merchant==='string'&&/^[a-fA-F0-9]{24}$/.test(merchant),
 };
}
export function paymeCheckoutEnabled(env){
 const report=paymeCheckoutReadiness(env);
 const enabled=paymeTestEnabled(env)&&report.merchantFormatValid;
 if(!enabled&&report.staging&&report.synthetic&&env?.N99_PAYME_DIAGNOSTICS==='enabled')console.warn('n99-payme-config',JSON.stringify(report));
 return enabled;
}
const dependencies={
 enabled:env=>env?.FIREBASE_PROJECT_ID==='optovik-n99-staging'&&env?.N99_FIRESTORE_CANDIDATE==='enabled'&&env?.N99_DATASET==='synthetic-only',
 authenticate:identity,runner,fiscalRequired:env=>env.N99_PAYME_FISCAL==='enabled',paymeEnabled:paymeCheckoutEnabled,
};
const api=createFirestoreApi(dependencies);
const studio=withStudioRoute({...dependencies,fallback:api});
const http=withPaymeRoute(studio,{runner});
export default {
 fetch:http.fetch,
 async scheduled(_event,env){
  if(!paymeTestEnabled(env)||env.N99_PAYME_EXPIRY!=='enabled')return;
  const result=await sweepPaymeReservations({runner:deadline=>runner(env,deadline)});
  console.info('payme-expiry',JSON.stringify(result));
  if(result.failed)throw new Error('Payme expiry sweep incomplete');
 }
};
