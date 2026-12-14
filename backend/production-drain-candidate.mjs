// Review candidate: existing production entrypoint remains unchanged.
import {createProductionWorker} from './production-worker.mjs';
import {drainClient,drainPrefix} from './production-drain.mjs';
// The business entrypoint has no admin route or generic drain-control dispatcher.
const businessOperations=new Set(['admit','commit-start','commit-result','uncertain','settled']);
export const businessDrainGate=env=>async op=>{
 if(!businessOperations.has(op?.type))throw Object.assign(Error('maintenance-unavailable'),{status:503});
 return drainClient(env)(op);
};
const worker=createProductionWorker({drainGate:businessDrainGate});
export default {
 fetch(request,env){
  if(new URL(request.url).pathname.startsWith(drainPrefix))return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  return worker.fetch(request,env);
 },
 scheduled(event,env){return worker.scheduled(event,env);}
};
