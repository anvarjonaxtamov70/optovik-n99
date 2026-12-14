// Review candidate: existing production entrypoint remains unchanged.
import {createProductionWorker} from './production-worker.mjs';
import {drainClient,drainPrefix} from './production-drain.mjs';
export {N99DrainJournal,N99DrainAnchor} from './production-drain.mjs';
const worker=createProductionWorker({drainGate:drainClient});
export default {
 fetch(request,env){
  if(new URL(request.url).pathname.startsWith(drainPrefix))return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  return worker.fetch(request,env);
 },
 scheduled(event,env){return worker.scheduled(event,env);}
};
