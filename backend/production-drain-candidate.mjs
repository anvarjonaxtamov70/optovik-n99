// Review candidate: existing production entrypoint remains unchanged.
import {createProductionWorker} from './production-worker.mjs';
import {drainPrefix} from './production-drain.mjs';
import {businessDrainGate} from './production-drain-business-gate.mjs';
export {businessDrainGate};
const worker=createProductionWorker({drainGate:businessDrainGate});
export default {
 fetch(request,env){
  if(new URL(request.url).pathname.startsWith(drainPrefix))return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  return worker.fetch(request,env);
 },
 scheduled(event,env){return worker.scheduled(event,env);}
};
