// Review candidate: existing production entrypoint remains unchanged.
import {createProductionWorker} from './production-worker.mjs';
import {drainClient,drainControl,drainPrefix} from './production-drain.mjs';
export {N99DrainJournal,N99DrainAnchor} from './production-drain.mjs';
const worker=createProductionWorker({drainGate:drainClient});
export default {
 fetch(request,env){
  if(new URL(request.url).pathname.startsWith(drainPrefix))return drainControl(request,env);
  return worker.fetch(request,env);
 },
 scheduled(event,env){return worker.scheduled(event,env);}
};
