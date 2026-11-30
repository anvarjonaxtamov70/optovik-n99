// Separate staging-only entrypoint, disabled by default. Do not deploy over the active RTDB Worker.
import {identity,accessToken} from './staging-worker.mjs';
import {firestoreRunner} from './firestore-rest.mjs';
import {syntheticDatasetRunner} from './firestore-isolation.mjs';
import {createFirestoreApi} from './firestore-api.mjs';
import {withPaymeRoute,paymeTestEnabled} from './payme-route.mjs';
// Operator selected Eskiz SMS. Telegram modules remain offline reference code.
const runner=async(env,deadline,onTiming)=>syntheticDatasetRunner(firestoreRunner({token:await accessToken(env,deadline,'firestore'),deadline,onTiming}));
const api=createFirestoreApi({
 enabled:env=>env?.FIREBASE_PROJECT_ID==='optovik-n99-staging'&&env?.N99_FIRESTORE_CANDIDATE==='enabled'&&env?.N99_DATASET==='synthetic-only',
 authenticate:identity,runner,paymeEnabled:paymeTestEnabled,
});
export default withPaymeRoute(api,{runner});
