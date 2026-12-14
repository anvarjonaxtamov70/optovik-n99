// Deploy only as a separate service-binding target with no public routes.
// The public business Worker must never receive this service binding or its admin secrets.
import {drainControl} from './production-drain.mjs';
export {N99DrainJournal} from './production-drain.mjs';
export default {
 fetch(request,env){
  if(env.N99_DRAIN_PRIVATE_CONTROL!=='enabled')return new Response(null,{status:404});
  return drainControl(request,env);
 }
};
