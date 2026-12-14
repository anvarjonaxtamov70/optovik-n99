// Enforced both here and at the journal's internal capability boundary.
import {drainClient,isDrainBusinessOperation} from './production-drain.mjs';
export const businessDrainGate=env=>async op=>{
 if(!isDrainBusinessOperation(op?.type))throw Object.assign(Error('maintenance-unavailable'),{status:503});
 return drainClient(env)(op);
};
